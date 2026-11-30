import { fetch as undiciFetch, request as undiciRequest, ProxyAgent } from 'undici';
import type { Dispatcher, Response } from 'undici';
import syncFetch from 'sync-fetch';
import * as log from './log/log.ts';
import { TaskQueue } from './task.ts';
import type { Capabilities, Settings } from './types.ts';
import { activeSettings } from './user.ts';
import { errorMessage } from './utils.ts';

const AUTH_TIMEOUT_MS = 10000;

let cookie: string | null = null;

// process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

export async function init(): Promise<Capabilities> {
    const settings = activeSettings();

    const capabilities: Capabilities = {
        authenticated: false,
    };

    // Authentication
    if (!settings.token) {
        const tokenCookie = await getAuthCookie(settings);
        if (!tokenCookie) {
            log.error('Unable to authenticate: no cookie received');
            return capabilities;
        }
        cookie = tokenCookie;
    } else {
        cookie = 'login-token=' + settings.token;
    }
    capabilities.authenticated = true;

    const taskQueue = new TaskQueue(settings.maxParallel);
    // Is querybuilder endpoint available?
    taskQueue.submit(async () => {
        const response = await fetch(`${settings.url}/bin/querybuilder.json`);
        capabilities.querybuilder = !!(response && response.ok);
    });

    // Is CRXDE available?
    taskQueue.submit(async () => {
        const response = await fetch(`${settings.url}/crx/de/index.jsp`);
        capabilities.crxde = !!(response && response.ok);
    });

    await taskQueue.completed();
    return capabilities;
}

/** GET with the session cookie. Resolves to `undefined` (and logs) if the server cannot be reached */
export function fetch(url: string): Promise<Response | undefined> {
    const settings = activeSettings();
    const requestArgs: NonNullable<Parameters<typeof undiciFetch>[1]> = {
        method: 'GET',
        headers: requestHeaders(),
    };
    if (settings.proxy) {
        requestArgs.dispatcher = new ProxyAgent({ uri: settings.proxy });
    }
    return undiciFetch(url, requestArgs)
        .catch((e: unknown): undefined => {
            log.error(`Error connecting to ${url}: ${errorMessage(e)}`);
            return undefined;
        });
}

/** Blocking GET with the session cookie. Does not honour `settings.proxy` (KI-13) */
export function fetchSync(url: string): ReturnType<typeof syncFetch> | null {
    try {
        return syncFetch(url, { method: 'GET', headers: requestHeaders() });
    } catch (e) {
        log.error(`Error connecting to ${url}: ${errorMessage(e)}`);
        return null;
    }
}

export function getResourceUrl(path: string): string {
    const settings = activeSettings();
    const roots = Array.isArray(settings.path) ? settings.path : [settings.path];
    const containingRoot = roots.find((root) => path.startsWith(root));
    if (containingRoot !== undefined) {
        return `${settings.url}${path}`;
    }
    return `${settings.url}${roots[0] ?? ''}${path.startsWith('/') ? '' : '/'}${path}`;
}

function requestHeaders(): Record<string, string> {
    return cookie ? { 'Cookie': cookie } : {};
}

async function getAuthCookie(settings: Settings): Promise<string | null> {
    if (!settings.auth) {
        log.error('Failed to authenticate: neither "token" nor "auth" is set in the settings');
        return null;
    }
    const url = settings.url + '/libs/granite/core/content/login.html/j_security_check';
    const separatorIndex = settings.auth.indexOf(':');
    const formData = new FormData();
    formData.append('j_username', separatorIndex === -1 ? settings.auth : settings.auth.substring(0, separatorIndex));
    formData.append('j_password', separatorIndex === -1 ? '' : settings.auth.substring(separatorIndex + 1));
    formData.append('j_validate', 'true');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
    const requestArgs: NonNullable<Parameters<typeof undiciRequest>[1]> = {
        method: 'POST',
        // The global FormData is the one undici's request() handles at runtime (undici's own FormData class stalls);
        // its declaration comes from a different copy of undici-types, hence the cast
        body: formData as unknown as Dispatcher.RequestOptions['body'],
        signal: controller.signal,
    };
    if (settings.proxy) {
        requestArgs.dispatcher = new ProxyAgent({ uri: settings.proxy });
    }
    try {
        const response = await undiciRequest(url, requestArgs);
        if (response.statusCode !== 200) {
            // noinspection ExceptionCaughtLocallyJS
            throw new Error(`Status ${response.statusCode}`);
        }
        const setCookie = response.headers['set-cookie'];
        const cookies = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
        return cookies.find((c) => c.startsWith('login-token=')) ?? null;
    } catch (e) {
        log.error(`Failed to authenticate: ${errorMessage(e)}`);
        return null;
    } finally {
        clearTimeout(timeout);
    }
}
