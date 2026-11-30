import { fetch as undiciFetch, request as undiciRequest, ProxyAgent } from 'undici';
import syncFetch from 'sync-fetch';
import * as log from './log/log.js';
import { TaskQueue } from './task.js';
import { active as user } from './user.js';

const AUTH_TIMEOUT_MS = 10000;

let cookie = null;

// process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

export async function init() {

    const capabilities = {
        authenticated: false,
    };

    // Authentication
    if (!user.settings.token) {
        const tokenCookie = await getAuthCookie(user.settings);
        if (!tokenCookie) {
            log.error('Unable to authenticate: no cookie received');
            return capabilities;
        }
        cookie = tokenCookie;
    } else {
        cookie = 'login-token=' + user.settings.token;
    }
    capabilities.authenticated = true;

    const taskQueue = new TaskQueue(user.settings.maxParallel);
    // Is querybuilder endpoint available?
    taskQueue.submit(async () => {
        const response = await fetch(`${user.settings.url}/bin/querybuilder.json`);
        capabilities.querybuilder = !!(response && response.ok);
    });

    // Is CRXDE available?
    taskQueue.submit(async () => {
        const response = await fetch(`${user.settings.url}/crx/de/index.jsp`);
        capabilities.crxde = !!(response && response.ok);
    });

    await taskQueue.completed();
    return capabilities;
}

export function fetch(url) {
    const requestArgs = {
        method: 'GET',
        headers: {
            'Cookie': cookie,
        },
    };
    if (user.settings.proxy) {
        requestArgs.dispatcher = new ProxyAgent({ uri: user.settings.proxy });
    }
    return undiciFetch(url, requestArgs)
        .catch((e) => {
            log.error(`Error connecting to ${url}: ${e.message || e}`);
        });
}

export function fetchSync(url) {
    const requestArgs = {
        method: 'GET',
        headers: {
            'Cookie': cookie,
        },
    };
    if (user.settings.proxy) {
        requestArgs.dispatcher = new ProxyAgent({ uri: user.settings.proxy });
    }
    try {
        return syncFetch(url, requestArgs);
    } catch (e) {
        log.error(`Error connecting to ${url}: ${e.message || e}`);
        return null;
    }
}

export function getResourceUrl(path) {
    return path.startsWith(user.settings.path) ?
        `${user.settings.url}${path}` :
        `${user.settings.url}${user.settings.path}${path.startsWith('/') ? '' : '/'}${path}`
}

async function getAuthCookie(options) {
    const url = options.url + '/libs/granite/core/content/login.html/j_security_check';
    const formData = new FormData();
    formData.append('j_username', options.auth.split(':')[0]);
    formData.append('j_password', options.auth.split(':')[1]);
    formData.append('j_validate', 'true');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AUTH_TIMEOUT_MS);
    const requestArgs = {
        method: 'POST',
        body: formData,
        signal: controller.signal,
    }
    if (user.settings.proxy) {
        requestArgs.dispatcher = new ProxyAgent({ uri: user.settings.proxy });
    }
    try {
        const response = await undiciRequest(url, requestArgs);
        clearTimeout(timeout);
        if (response.statusCode !== 200) {
            // noinspection ExceptionCaughtLocallyJS
            throw new Error(`Status ${response.statusCode}`);
        }
        let cookies = response.headers['set-cookie'];
        return Array.isArray(cookies) ?
            cookies.find((cookie) => cookie.startsWith('login-token=')) :
            (cookies.startsWith('login-token=') ? cookies : null);
    } catch (e) {
        log.error(`Failed to authenticate: ${e.message || e}`);
        return null;
    }
}

