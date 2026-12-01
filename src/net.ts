import { fetch as undiciFetch, FormData } from 'undici';
import type { Response } from 'undici';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as log from './log/log.ts';
import { startAuthentication } from './net-auth-worker.ts';
import type { AuthResult } from './net-auth-worker.ts';
import { fetchBlocking, fetchWithPolicy, proxyAgent, requestPolicy } from './net-transport.ts';
import { sso } from './sso.ts';
import * as storage from './storage.ts';
import { TaskQueue } from './task.ts';
import type { Capabilities, Settings, SyncResponse } from './types.ts';
import { activeSettings } from './user.ts';
import { errorMessage, isObject, isString, trimUrl } from './utils.ts';

export { requestPolicy };

const AUTH_TIMEOUT_MS = 10000;
const COOKIE_PREFIX = 'login-token=';
const SIGN_IN_ATTEMPTS = 2;
let cookie: string | null = null;
/**
 * True when the cookie came from the browser sign-in, so a rejected session can be renewed the same way
 */
let ssoSession = false;
let renewal: Promise<boolean> | undefined;
let lazyAuth = false;
let authentication: ReturnType<typeof startAuthentication> | undefined;
let authenticatedSession = false;
let authenticatedCapabilities: Capabilities | undefined;
let capabilitiesPromise: Promise<Capabilities> | undefined;
let onFatal: (message: string) => never = (message) => {
    log.error(message);
    process.exit(1);
};

// process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

/**
 * Replaces the handler of unrecoverable authentication failures during a run (the default exits the process)
 */
export function setFatalHandler(handler: (message: string) => never): void {
    onFatal = handler;
}

/**
 * Enables on-demand authentication for the runner
 */
export function enableLazyAuthentication(): void {
    lazyAuth = true;
}

/**
 * Copies only serializable network settings to the worker, not user-supplied functions or models
 */
function authenticationOperation(): ReturnType<typeof startAuthentication> {
    if (!authentication) {
        const settings = activeSettings();
        const { url, path, auth, proxy, storagePath, maxParallel } = settings;
        try {
            authentication = startAuthentication({
                url,
                path,
                maxParallel,
                ...(auth === undefined ? {} : { auth }),
                ...(proxy === undefined ? {} : { proxy }),
                ...(storagePath === undefined ? {} : { storagePath }),
                ...(Object.hasOwn(settings, 'token') ? { token: true } : {}),
            });
        } catch (error) {
            return onFatal(`Authentication worker could not start: ${errorMessage(error)}`);
        }
    }
    return authentication;
}

function acceptAuthentication(result: AuthResult): void {
    if ('failure' in result) {
        return onFatal(`Authentication failed: ${result.failure}`);
    }
    if (!result.capabilities.authenticated) {
        return onFatal('Authentication failed. Exiting');
    }
    cookie = result.cookie;
    ssoSession = result.ssoSession;
    authenticatedSession = true;
}

async function ensureAuthentication(): Promise<void> {
    if (!authenticatedSession) {
        const result = await authenticationOperation().wait();
        if (!authenticatedSession) {
            acceptAuthentication(result);
        }
    }
}

function ensureAuthenticationSync(): void {
    if (!authenticatedSession) {
        acceptAuthentication(authenticationOperation().waitSync());
    }
}

export async function ensureCapabilities(): Promise<Capabilities> {
    await ensureAuthentication();
    capabilitiesPromise ??= probeCapabilities();
    authenticatedCapabilities ??= await capabilitiesPromise;
    return authenticatedCapabilities;
}

/**
 * Returns the session established by the authentication worker
 */
export function sessionState(): { cookie: string | null; ssoSession: boolean } {
    return { cookie, ssoSession };
}

export async function init(probe = true): Promise<Capabilities> {
    const settings = activeSettings();

    const capabilities: Capabilities = {
        authenticated: false,
    };

    cookie = null;
    ssoSession = false;
    renewal = undefined;

    if (Object.hasOwn(settings, 'token')) {
        log.warn('The "token" setting is no longer supported and is ignored. Remove it from the script settings');
    }

    // Authentication
    if (settings.auth) {
        const tokenCookie = await getAuthCookie(settings);
        if (!tokenCookie) {
            log.error('Unable to authenticate: no cookie received');
            return capabilities;
        }
        cookie = tokenCookie;
    } else if (sso.isSsoHost(settings.url)) {
        if (!(await signInWithBrowser(settings))) {
            return capabilities;
        }
    } else {
        log.error(
            'Failed to authenticate: "auth" is not set in the settings, and single sign-on is available only for Adobe-hosted AEM',
        );
        return capabilities;
    }
    capabilities.authenticated = true;
    return probe ? probeCapabilities() : capabilities;
}

async function probeCapabilities(): Promise<Capabilities> {
    const settings = activeSettings();
    const capabilities: Capabilities = { authenticated: true };
    const taskQueue = new TaskQueue(settings.maxParallel);
    // Is querybuilder endpoint available?
    taskQueue.submit(async () => {
        const response = await fetch(`${trimUrl(settings.url)}/bin/querybuilder.json`);
        capabilities.querybuilder = !!(response && response.ok);
    });

    // Is CRXDE available?
    taskQueue.submit(async () => {
        const response = await fetch(`${trimUrl(settings.url)}/crx/de/index.jsp`);
        capabilities.crxde = !!(response && response.ok);
    });

    await taskQueue.completed();
    return capabilities;
}

/**
 * Downloads a URL asynchronously with a GET request that carries the session cookie of the run (and goes through
 * `settings.proxy`, if set). It never throws for network failures: they are logged and `undefined` is returned.
 * A signed-in (SSO) session that the server rejects is renewed once, shared by all concurrent requests; if that
 * fails the run stops
 *
 * Read-only by design: scripts must not use it to change content in AEM
 *
 * @param url - The absolute URL, usually built with `getResourceUrl()`
 * @returns The response (check `ok`/`status` and read the body with `json()` or `text()`), or `undefined` when the
 * server could not be reached
 */
export async function fetch(url: string): Promise<Response | undefined> {
    if (lazyAuth) {
        await ensureAuthentication();
    }
    const usedCookie = cookie;
    const response = await rawFetch(url, usedCookie);
    if (!response || !ssoSession || !isRejected(response)) {
        return response;
    }
    await response.body?.cancel();
    if (!(await renewSession(usedCookie))) {
        return onFatal(
            'The session expired and signing in again failed. Stopping the run: nothing can be scanned without access',
        );
    }
    const retry = await rawFetch(url, cookie);
    if (retry && isRejected(retry)) {
        return onFatal('The server still rejects the new session. Stopping the run');
    }
    return retry;
}

async function rawFetch(url: string, sessionCookie: string | null): Promise<Response | undefined> {
    const outcome = await fetchWithPolicy(url, {
        cookie: sessionCookie,
        proxy: activeSettings().proxy,
        onRetry: (delay, reason) => log.debug(`Retrying ${url} in ${delay} ms (${reason})`),
    });
    if (outcome.failure !== undefined) {
        log.error(`Error connecting to ${url}: ${outcome.failure}`);
        return undefined;
    }
    return outcome.response;
}

/**
 * Adobe answers API requests without a valid session with 401 (a page request is redirected to the login page)
 */
function isRejected(response: Response): boolean {
    return response.status === 401 || (response.redirected && /\/login\.html/.test(response.url));
}

/**
 * Downloads a URL synchronously (the calling thread waits), with a GET request that carries the session cookie and
 * goes through `settings.proxy`, with the same timeout and retries as `fetch`. It is meant for scripts that need a
 * value inside a non-async function, and should be used sparingly because nothing else in the process, including
 * the downloads in progress, advances while it waits. It cannot renew an expired SSO session: a rejected session
 * comes back as a 401 response. Network failures are logged, not thrown
 *
 * @param url - The absolute URL, usually built with `getResourceUrl()`
 * @returns A response whose `json()` and `text()` return their results directly (no `await` is needed), or `null`
 * when the server could not be reached
 */
export function fetchSync(url: string): SyncResponse | null {
    if (lazyAuth) {
        ensureAuthenticationSync();
    }
    const outcome = fetchBlocking(url, { cookie, proxy: activeSettings().proxy });
    if (outcome.failure !== undefined) {
        log.error(`Error connecting to ${url}: ${outcome.failure}`);
        return null;
    }
    return outcome.response;
}

/**
 * Builds the full URL of a resource on the AEM instance of the script (`settings.url`)
 *
 * @param path - A repository path (`/content/hpe/en/home`, optionally with an extension or selectors, for example
 * `.1.json`). A path that is not under one of the `settings.path` roots is treated as relative to the first root
 * @returns The absolute URL
 */
export function getResourceUrl(path: string): string {
    const settings = activeSettings();
    const roots = (Array.isArray(settings.path) ? settings.path : [settings.path]).map((root) =>
        root.replace(/^cache:/, ''),
    );
    const containingRoot = roots.find((root) => path.startsWith(root));
    if (containingRoot !== undefined) {
        return `${trimUrl(settings.url)}${path}`;
    }
    return `${trimUrl(settings.url)}${roots[0] ?? ''}${path.startsWith('/') ? '' : '/'}${path}`;
}

/* ----------------------
   Browser single sign-on
   ---------------------- */

interface SavedSession {
    cookie: string;
    obtainedAt: number;
}

function cookieValue(sessionCookie: string | null): string | undefined {
    return sessionCookie?.startsWith(COOKIE_PREFIX) ? sessionCookie.substring(COOKIE_PREFIX.length) : undefined;
}

function sessionKey(settings: Settings): string {
    return `auth/${new URL(settings.url).hostname}.json`;
}

function readSavedSession(settings: Settings): SavedSession | undefined {
    const saved = storage.instance().get(sessionKey(settings));
    if (
        isObject(saved) &&
        isString(saved['cookie']) &&
        saved['cookie'].startsWith(COOKIE_PREFIX) &&
        typeof saved['obtainedAt'] === 'number'
    ) {
        return { cookie: saved['cookie'], obtainedAt: saved['obtainedAt'] };
    }
    return undefined;
}

function saveSession(settings: Settings, sessionCookie: string): void {
    const key = sessionKey(settings);
    const session: SavedSession = { cookie: sessionCookie, obtainedAt: Date.now() };
    storage.instance().set(key, session);
    try {
        fs.chmodSync(storage.instance().getName(key), 0o600);
    } catch {
        // Not supported on this file system
    }
}

/**
 * Uses the saved session while the server accepts it, otherwise asks the user to sign in in a browser window
 */
async function signInWithBrowser(settings: Settings): Promise<boolean> {
    const rejected: string[] = [];
    const saved = readSavedSession(settings);
    if (saved) {
        cookie = saved.cookie;
        const state = await probeSession(settings);
        if (state === 'valid') {
            ssoSession = true;
            log.debug(`Reusing the saved session from ${new Date(saved.obtainedAt).toLocaleString()}`);
            return true;
        }
        if (state === 'unreachable') {
            return false;
        }
        rejected.push(cookieValue(saved.cookie) ?? '');
        log.debug('The saved session is no longer accepted by the server');
    }
    return acquireSession(settings, rejected);
}

async function acquireSession(settings: Settings, rejected: string[]): Promise<boolean> {
    const ignoreValues = rejected.filter(Boolean);
    for (let attempt = 0; attempt < SIGN_IN_ATTEMPTS; attempt++) {
        let value: string;
        try {
            value = await sso.acquire({
                url: settings.url,
                proxy: settings.proxy,
                profileDir: path.join(storage.instance().dir, 'browser-profile'),
                ignoreValues,
            });
        } catch (e) {
            log.error(`Failed to sign in: ${errorMessage(e)}`);
            return false;
        }
        cookie = COOKIE_PREFIX + value;
        const state = await probeSession(settings);
        if (state === 'valid') {
            ssoSession = true;
            saveSession(settings, cookie);
            return true;
        }
        if (state === 'unreachable') {
            return false;
        }
        ignoreValues.push(value);
    }
    log.error('Failed to sign in: the server does not accept the session obtained in the browser');
    return false;
}

/**
 * Re-runs the sign-in unless another request has already replaced the rejected cookie. Shared by concurrent callers
 */
function renewSession(rejectedCookie: string | null): Promise<boolean> {
    if (cookie !== rejectedCookie) {
        return Promise.resolve(true);
    }
    renewal ??= (async () => {
        log.warn('The session was rejected by the server. Sign in again in the browser window');
        return acquireSession(activeSettings(), [cookieValue(rejectedCookie) ?? '']);
    })().finally(() => {
        renewal = undefined;
    });
    return renewal;
}

/**
 * Whether the current cookie is accepted. Only a 401 (or a redirect to the login page) means "rejected"
 */
async function probeSession(settings: Settings): Promise<'valid' | 'rejected' | 'unreachable'> {
    const response = await rawFetch(`${trimUrl(settings.url)}/content.1.json`, cookie);
    if (!response) {
        return 'unreachable';
    }
    const rejected = isRejected(response);
    await response.body?.cancel();
    return rejected ? 'rejected' : 'valid';
}

async function getAuthCookie(settings: Settings): Promise<string | null> {
    if (!settings.auth) {
        return null;
    }
    const url = trimUrl(settings.url) + '/libs/granite/core/content/login.html/j_security_check';
    const separatorIndex = settings.auth.indexOf(':');
    const formData = new FormData();
    formData.append('j_username', separatorIndex === -1 ? settings.auth : settings.auth.substring(0, separatorIndex));
    formData.append('j_password', separatorIndex === -1 ? '' : settings.auth.substring(separatorIndex + 1));
    formData.append('j_validate', 'true');
    // undici's fetch with undici's own FormData: its fetch does not recognise the global FormData (it would send the
    // text "[object FormData]"), and request() stalls with either class in a process that has not imported
    // `node:http` statically (KI-39). A redirect is not followed, so only the 200 response counts, as before
    const requestArgs: NonNullable<Parameters<typeof undiciFetch>[1]> = {
        method: 'POST',
        body: formData,
        redirect: 'manual',
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    };
    if (settings.proxy) {
        requestArgs.dispatcher = proxyAgent(settings.proxy);
    }
    try {
        const response = await undiciFetch(url, requestArgs);
        await response.body?.cancel();
        if (response.status !== 200) {
            // noinspection ExceptionCaughtLocallyJS
            throw new Error(`Status ${response.status}`);
        }
        return response.headers.getSetCookie().find((c) => c.startsWith('login-token=')) ?? null;
    } catch (e) {
        log.error(`Failed to authenticate: ${errorMessage(e)}`);
        return null;
    }
}
