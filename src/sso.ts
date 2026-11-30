import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as log from './log/log.ts';
import { errorMessage, isObject, isString } from './utils.ts';

/*
 * Single sign-on for Adobe-hosted AEM (Cloud Service). The AEM login redirects through Adobe IMS with a fixed
 * `redirect_uri` on the AEM host, so a CLI cannot receive the callback itself. Instead, a real browser is launched,
 * the user signs in there, and the resulting `login-token` session cookie (HttpOnly, so invisible to page scripts)
 * is read through the browser's DevTools protocol. This module is the only place that knows about it
 */

const COOKIE_NAME = 'login-token';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 1000;
const STARTUP_TIMEOUT_MS = 20 * 1000;

export interface SessionRequest {
    /**
     * AEM base URL
     */
    url: string;
    /**
     * Optional proxy for the sign-in browser; if not set, the system proxy is used (or none)
     */
    proxy?: string | undefined;
    /**
     * Browser profile directory; keeping it between runs lets Adobe remember the account
     */
    profileDir: string;
    /**
     * `login-token` values that must not be returned again (they were rejected by the server)
     */
    ignoreValues?: string[] | undefined;
    /**
     * Timeout for the sign-in to complete, in milliseconds. Defaults to 5 minutes
     */
    timeoutMs?: number | undefined;
}

export interface CdpCookie {
    name: string;
    value: string;
    domain: string;
}

/**
 * Replaceable by tests: the real implementations open a browser
 */
export const sso: {
    isSsoHost(url: string): boolean;
    acquire(request: SessionRequest): Promise<string>;
} = {
    isSsoHost,
    acquire: acquireLoginToken,
};

export function isSsoHost(url: string): boolean {
    try {
        return new URL(url).hostname.toLowerCase().endsWith('.adobeaemcloud.com');
    } catch {
        return false;
    }
}

/**
 * Picks the `login-token` cookie that applies to the host, skipping rejected values
 */
export function pickLoginToken(cookies: CdpCookie[], host: string, ignoreValues: string[] = []): string | undefined {
    return cookies.find(
        (cookie) =>
            cookie.name === COOKIE_NAME &&
            cookieAppliesTo(cookie.domain, host) &&
            cookie.value &&
            !ignoreValues.includes(cookie.value),
    )?.value;
}

function cookieAppliesTo(domain: string, host: string): boolean {
    const bare = domain.replace(/^\./, '').toLowerCase();
    const lowerHost = host.toLowerCase();
    return lowerHost === bare || lowerHost.endsWith('.' + bare);
}

/**
 * First existing browser: `SNAIL_BROWSER`, then Chrome/Edge in their usual locations
 */
export function findBrowser(
    platform: NodeJS.Platform = process.platform,
    env: NodeJS.ProcessEnv = process.env,
    exists: (file: string) => boolean = fs.existsSync,
): string | undefined {
    const override = env['SNAIL_BROWSER'];
    if (override) {
        return exists(override) ? override : undefined;
    }
    const candidates: string[] = [];
    if (platform === 'win32') {
        for (const base of [env['ProgramFiles'], env['ProgramFiles(x86)'], env['LOCALAPPDATA']]) {
            if (base) {
                candidates.push(
                    path.win32.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
                    path.win32.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
                );
            }
        }
    } else if (platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        );
    } else {
        const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
        for (const dir of (env['PATH'] ?? '').split(':').filter(Boolean)) {
            candidates.push(...names.map((name) => path.posix.join(dir, name)));
        }
    }
    return candidates.find(exists);
}

/**
 * Opens a browser on the AEM host, waits for the user to sign in and resolves to the `login-token` value
 */
export async function acquireLoginToken(request: SessionRequest): Promise<string> {
    const browser = findBrowser();
    if (!browser) {
        throw new Error(
            'No Chrome or Edge found for the sign-in window. Install one or set SNAIL_BROWSER to its executable',
        );
    }
    const host = new URL(request.url).hostname;
    fs.mkdirSync(request.profileDir, { recursive: true });
    const portFile = path.join(request.profileDir, 'DevToolsActivePort');
    fs.rmSync(portFile, { force: true });

    const args = [
        '--remote-debugging-port=0',
        `--user-data-dir=${request.profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
    ];
    if (request.proxy) {
        args.push(`--proxy-server=${request.proxy}`);
    }
    args.push(new URL('/', request.url).href);

    const child = spawn(browser, args, { stdio: 'ignore' });
    const exited = new Promise<never>((_, reject) => {
        child.once('error', (e) => reject(new Error(`Could not start the browser: ${errorMessage(e)}`)));
        child.once('exit', () =>
            reject(
                new Error(
                    'The sign-in window was closed before the sign-in finished (if another Snail sign-in window is open, close it)',
                ),
            ),
        );
    });
    exited.catch(() => undefined);

    let cdp: Cdp | undefined;
    try {
        const endpoint = await Promise.race([waitForEndpoint(portFile, STARTUP_TIMEOUT_MS), exited]);
        cdp = await Promise.race([Cdp.connect(endpoint), exited]);
        const connection = cdp;
        log.screen('Waiting for you to sign in in the browser window...');
        const deadline = Date.now() + (request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        while (Date.now() < deadline) {
            const result = await Promise.race([connection.send('Storage.getCookies'), exited]);
            const value = pickLoginToken(parseCookies(result), host, request.ignoreValues);
            if (value) {
                return value;
            }
            await Promise.race([new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS)), exited]);
        }
        throw new Error('Timed out waiting for the sign-in');
    } finally {
        await closeBrowser(child, cdp);
    }
}

function parseCookies(result: unknown): CdpCookie[] {
    if (!isObject(result) || !Array.isArray(result['cookies'])) {
        return [];
    }
    return result['cookies'].filter(
        (c: unknown): c is CdpCookie =>
            isObject(c) && isString(c['name']) && isString(c['value']) && isString(c['domain']),
    );
}

async function waitForEndpoint(portFile: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (fs.existsSync(portFile)) {
            const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
            if (port && wsPath) {
                return `ws://127.0.0.1:${port}${wsPath}`;
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('The browser did not start its debugging endpoint in time');
}

async function closeBrowser(child: ChildProcess, cdp: Cdp | undefined): Promise<void> {
    if (child.exitCode === null && cdp) {
        await Promise.race([cdp.send('Browser.close').catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
    }
    cdp?.close();
    if (child.exitCode === null) {
        await new Promise((resolve) => {
            const timer = setTimeout(() => {
                child.kill();
                resolve(undefined);
            }, 3000);
            child.once('exit', () => {
                clearTimeout(timer);
                resolve(undefined);
            });
        });
    }
}

/**
 * Minimal Chrome DevTools protocol client over the global WebSocket
 */
class Cdp {
    private nextId = 0;
    private readonly pending = new Map<number, (message: unknown) => void>();
    private readonly socket: WebSocket;

    private constructor(socket: WebSocket) {
        this.socket = socket;
        socket.onmessage = (event: MessageEvent) => {
            const message: unknown = JSON.parse(String(event.data));
            if (isObject(message) && typeof message['id'] === 'number') {
                this.pending.get(message['id'])?.(message);
                this.pending.delete(message['id']);
            }
        };
        socket.onclose = () => {
            for (const settle of this.pending.values()) {
                settle({ error: { message: 'connection closed' } });
            }
            this.pending.clear();
        };
    }

    static connect(endpoint: string): Promise<Cdp> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(endpoint);
            socket.onopen = () => resolve(new Cdp(socket));
            socket.onerror = () => reject(new Error('Could not connect to the browser debugging endpoint'));
        });
    }

    async send(method: string): Promise<unknown> {
        const id = ++this.nextId;
        const reply = new Promise<unknown>((resolve) => this.pending.set(id, resolve));
        this.socket.send(JSON.stringify({ id, method }));
        const message = await reply;
        if (isObject(message) && isObject(message['error'])) {
            throw new Error(`Browser command ${method} failed: ${String(message['error']['message'])}`);
        }
        return isObject(message) ? message['result'] : undefined;
    }

    close(): void {
        this.socket.close();
    }
}
