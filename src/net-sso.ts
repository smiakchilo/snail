import { fetch as undiciFetch, FormData } from 'undici';
import type { Response } from 'undici';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as log from './log/log.ts';
import { fetchWithPolicy, proxyAgent } from './net-transport.ts';
import type { RequestPolicy } from './net-transport.ts';
import { sso } from './sso.ts';
import * as storage from './storage.ts';
import type { Settings } from './types.ts';
import { errorMessage, isObject, isString, trimUrl } from './utils.ts';

const AUTH_TIMEOUT_MS = 10000;
const COOKIE_PREFIX = 'login-token=';
const SIGN_IN_ATTEMPTS = 2;
// Checking a session needs one quick answer: an unreachable server is reported after about 30 s, not minutes
export const SESSION_CHECK_POLICY: RequestPolicy = { timeoutMs: 15000, retries: 1, baseDelayMs: 500 };

export interface SessionState {
    cookie: string | null;
    ssoSession: boolean;
}

interface SavedSession {
    cookie: string;
    obtainedAt: number;
}

/**
 * Manages one run's authentication and shared SSO renewal
 */
export class AuthSession {
    private readonly settings: () => Settings;
    private state: SessionState = { cookie: null, ssoSession: false };
    private renewal: Promise<boolean> | undefined;

    constructor(settings: () => Settings) {
        this.settings = settings;
    }

    get cookie(): string | null {
        return this.state.cookie;
    }

    get ssoSession(): boolean {
        return this.state.ssoSession;
    }

    sessionState(): SessionState {
        return { ...this.state };
    }

    setSession({ cookie, ssoSession }: SessionState): void {
        this.state = { cookie, ssoSession };
    }

    async authenticate(): Promise<boolean> {
        const settings = this.settings();
        this.state = { cookie: null, ssoSession: false };
        this.renewal = undefined;
        if (Object.hasOwn(settings, 'token')) {
            log.warn('The "token" setting is no longer supported and is ignored. Remove it from the script settings');
        }
        if (settings.auth) {
            const cookie = await getAuthCookie(settings);
            if (!cookie) {
                log.error('Unable to authenticate: no cookie received');
                return false;
            }
            this.state.cookie = cookie;
            return true;
        }
        if (sso.isSsoHost(settings.url)) {
            return this.signInWithBrowser(settings);
        }
        log.error(
            'Failed to authenticate: "auth" is not set in the settings, and single sign-on is available only for Adobe-hosted AEM',
        );
        return false;
    }

    async request(url: string, sessionCookie: string | null, policy?: RequestPolicy): Promise<Response | undefined> {
        const outcome = await fetchWithPolicy(url, {
            cookie: sessionCookie,
            proxy: this.settings().proxy,
            ...(policy ? { policy } : {}),
            onRetry: (delay, reason) => log.debug(`Retrying ${url} in ${delay} ms (${reason})`),
        });
        if (outcome.failure !== undefined) {
            log.error(`Error connecting to ${url}: ${outcome.failure}`);
            return undefined;
        }
        return outcome.response;
    }

    renew(rejectedCookie: string | null): Promise<boolean> {
        if (this.state.cookie !== rejectedCookie) {
            return Promise.resolve(true);
        }
        this.renewal ??= (async () => {
            log.warn('The session was rejected by the server. Sign in again in the browser window');
            return this.acquireSession(this.settings(), [cookieValue(rejectedCookie) ?? '']);
        })().finally(() => {
            this.renewal = undefined;
        });
        return this.renewal;
    }

    private async signInWithBrowser(settings: Settings): Promise<boolean> {
        const rejected: string[] = [];
        const saved = readSavedSession(settings);
        if (saved) {
            this.state.cookie = saved.cookie;
            const state = await this.probeSession(settings);
            if (state === 'valid') {
                this.state.ssoSession = true;
                log.debug(`Reusing the saved session from ${new Date(saved.obtainedAt).toLocaleString()}`);
                return true;
            }
            if (state === 'unreachable') {
                return false;
            }
            rejected.push(cookieValue(saved.cookie) ?? '');
            log.debug('The saved session is no longer accepted by the server');
        }
        return this.acquireSession(settings, rejected);
    }

    private async acquireSession(settings: Settings, rejected: string[]): Promise<boolean> {
        const ignoreValues = rejected.filter(Boolean);
        for (let attempt = 0; attempt < SIGN_IN_ATTEMPTS; attempt++) {
            let value: string;
            try {
                value = await sso.acquire({
                    url: settings.url,
                    proxy: settings.proxy,
                    profileDir: path.join(storage.instance(settings).dir, 'browser-profile'),
                    ignoreValues,
                });
            } catch (e) {
                log.error(`Failed to sign in: ${errorMessage(e)}`);
                return false;
            }
            this.state.cookie = COOKIE_PREFIX + value;
            const state = await this.probeSession(settings);
            if (state === 'valid') {
                this.state.ssoSession = true;
                saveSession(settings, this.state.cookie);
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

    private async probeSession(settings: Settings): Promise<'valid' | 'rejected' | 'unreachable'> {
        const response = await this.request(
            `${trimUrl(settings.url)}/content.1.json`,
            this.state.cookie,
            SESSION_CHECK_POLICY,
        );
        if (!response) {
            return 'unreachable';
        }
        const rejected = isRejected(response);
        await response.body?.cancel();
        return rejected ? 'rejected' : 'valid';
    }
}

export function isRejected(response: Response): boolean {
    return response.status === 401 || (response.redirected && /\/login\.html/.test(response.url));
}

function cookieValue(cookie: string | null): string | undefined {
    return cookie?.startsWith(COOKIE_PREFIX) ? cookie.substring(COOKIE_PREFIX.length) : undefined;
}

function sessionKey(settings: Settings): string {
    return `auth/${storage.serverName(settings.url)}.json`;
}

function readSavedSession(settings: Settings): SavedSession | undefined {
    const saved = storage.instance(settings).get(sessionKey(settings));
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

function saveSession(settings: Settings, cookie: string): void {
    const store = storage.instance(settings);
    const key = sessionKey(settings);
    const session: SavedSession = { cookie, obtainedAt: Date.now() };
    store.set(key, session);
    try {
        fs.chmodSync(store.getName(key), 0o600);
    } catch {
        // Not supported on this file system
    }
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
    // Undici's fetch needs its own FormData; request() can stall without a static node:http import (KI-39)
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
