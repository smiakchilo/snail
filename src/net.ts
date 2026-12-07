import type { Response } from 'undici';
import * as log from './log/log.ts';
import { startAuthentication } from './net-auth-worker.ts';
import type { AuthResult } from './net-auth-worker.ts';
import { AuthSession, isRejected } from './net-sso.ts';
import { fetchBlocking, requestPolicy } from './net-transport.ts';
import { TaskQueue } from './task.ts';
import type { Capabilities, SyncResponse } from './types.ts';
import { activeSettings, maxParallelNet } from './user.ts';
import { errorMessage, trimUrl } from './utils.ts';

export { requestPolicy };

const session = new AuthSession(activeSettings);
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
        const { url, path, auth, proxy, storagePath } = settings;
        try {
            authentication = startAuthentication({
                url,
                path,
                maxParallel: maxParallelNet(settings),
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

/**
 * Whether a lazy sign-in has started and is not finished yet
 */
export function isAuthenticating(): boolean {
    return authentication !== undefined && !authenticatedSession;
}

function acceptAuthentication(result: AuthResult): void {
    if ('failure' in result) {
        return onFatal(`Authentication failed: ${result.failure}`);
    }
    if (!result.capabilities.authenticated) {
        return onFatal('Authentication failed. Exiting');
    }
    session.setSession(result);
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

export async function init(probe = true): Promise<Capabilities> {
    if (!(await session.authenticate())) {
        return { authenticated: false };
    }
    return probe ? probeCapabilities() : { authenticated: true };
}

async function probeCapabilities(): Promise<Capabilities> {
    const settings = activeSettings();
    const capabilities: Capabilities = { authenticated: true };
    const taskQueue = new TaskQueue(maxParallelNet(settings));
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
    const usedCookie = session.cookie;
    const response = await session.request(url, usedCookie);
    if (!response || !session.ssoSession || !isRejected(response)) {
        return response;
    }
    await response.body?.cancel();
    if (!(await session.renew(usedCookie))) {
        return onFatal(
            'The session expired and signing in again failed. Stopping the run: nothing can be scanned without access',
        );
    }
    const retry = await session.request(url, session.cookie);
    if (retry && isRejected(retry)) {
        return onFatal('The server still rejects the new session. Stopping the run');
    }
    return retry;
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
    const outcome = fetchBlocking(url, { cookie: session.cookie, proxy: activeSettings().proxy });
    if (outcome.failure !== undefined) {
        log.error(`Error connecting to ${url}: ${outcome.failure}`);
        return null;
    }
    return outcome.response;
}

/**
 * Builds the full URL of a resource on the AEM instance of the script (`settings.url`)
 *
 * @param path - A repository path (`/content/site/en/home`, optionally with an extension or selectors, for example
 * `.1.json`). Absolute paths are used as supplied; relative paths are appended to the first `settings.path` root
 * @returns The absolute URL
 */
export function getResourceUrl(path: string): string {
    const settings = activeSettings();
    const roots = (Array.isArray(settings.path) ? settings.path : [settings.path]).map((root) =>
        root.replace(/^cache:/, ''),
    );
    const baseUrl = trimUrl(settings.url);
    if (path.startsWith('/')) {
        return `${baseUrl}${path}`;
    }
    const root = roots[0]?.replace(/\/$/, '') ?? '';
    if (root) {
        return `${baseUrl}${root}/${path}`;
    }
    return `${baseUrl}/${path}`;
}
