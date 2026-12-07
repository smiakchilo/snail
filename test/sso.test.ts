import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { cacheHost, createWorkspace, load } from './helpers.ts';

// A local server stands in for Adobe-hosted AEM: only the cookies in `accepted` are signed in, everything else gets 401
const accepted = new Set<string>();
const server = createServer((req, res) => {
    const token = /login-token=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (req.method === 'POST') {
        res.setHeader('Set-Cookie', ['login-token=form; Path=/']);
        res.statusCode = 200;
    } else if (!token || !accepted.has(token)) {
        res.statusCode = 401;
    } else {
        res.statusCode = req.url === '/crx/de/index.jsp' || req.url === '/content.1.json' ? 200 : 404;
    }
    res.end('{}');
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

const ws = createWorkspace();
const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const net = await load<typeof import('../src/net.ts')>('net');
const ssoModule = await load<typeof import('../src/sso.ts')>('sso');

interface Call {
    ignoreValues: string[];
    profileDir: string;
}
let calls: Call[] = [];
let issued = 0;
/**
 * The next tokens the fake browser sign-in hands out; the default is a fresh accepted token
 */
let script: Array<() => string> = [];

ssoModule.sso.isSsoHost = () => true;
const fakeAcquire: typeof ssoModule.sso.acquire = async (request) => {
    calls.push({ ignoreValues: [...(request.ignoreValues ?? [])], profileDir: request.profileDir });
    const next = script.shift();
    if (next) {
        return next();
    }
    const token = `sso${++issued}`;
    accepted.add(token);
    return token;
};
ssoModule.sso.acquire = fakeAcquire;

const savedSessionFile = join(ws.dir, 'auth', `${cacheHost(baseUrl)}.json`);
const fatal: string[] = [];
net.setFatalHandler((message) => {
    fatal.push(message);
    throw new Error(message);
});

beforeEach(() => {
    calls = [];
    issued = 0;
    script = [];
    fatal.length = 0;
    accepted.clear();
    rmSync(join(ws.dir, 'auth'), { recursive: true, force: true });
});

async function start(settings: Record<string, unknown> = {}): Promise<ReturnType<typeof net.init>> {
    const file = ws.writeScript(
        `sso-${Math.random().toString(36).slice(2)}.mjs`,
        `export const settings = ${JSON.stringify({ url: baseUrl, maxParallel: 2, storagePath: ws.dir, path: '/content/a', ...settings })};`,
    );
    await readUserData(file);
    return net.init();
}

test('SSO: without a saved session the browser sign-in runs once and the session is saved', async () => {
    const capabilities = await start();
    assert.equal(capabilities.authenticated, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.profileDir, join(ws.dir, 'browser-profile'));
    const saved = JSON.parse(readFileSync(savedSessionFile, 'utf8')) as { cookie: string; obtainedAt: number };
    assert.equal(saved.cookie, 'login-token=sso1');
    assert.equal(typeof saved.obtainedAt, 'number');
    assert.equal((await net.fetch(`${baseUrl}/crx/de/index.jsp`))?.status, 200);
});

test('SSO: a saved session the server accepts is reused without opening a browser', async () => {
    await start();
    calls = [];
    const capabilities = await start();
    assert.equal(capabilities.authenticated, true);
    assert.equal(calls.length, 0);
});

test('SSO: a saved session the server rejects is replaced, and the rejected value is not accepted again', async () => {
    await start();
    accepted.clear();
    calls = [];
    const capabilities = await start();
    assert.equal(capabilities.authenticated, true);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.ignoreValues, ['sso1']);
    assert.match(readFileSync(savedSessionFile, 'utf8'), /login-token=sso2/);
});

test('SSO: when the session expires mid-run, 35 concurrent requests trigger one sign-in and all succeed', async () => {
    await start();
    accepted.clear();
    calls = [];
    const responses = await Promise.all(Array.from({ length: 35 }, () => net.fetch(`${baseUrl}/crx/de/index.jsp`)));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]?.ignoreValues, ['sso1']);
    assert.ok(responses.every((r) => r?.status === 200));
    assert.match(readFileSync(savedSessionFile, 'utf8'), /login-token=sso2/);
});

test('SSO: a session that is rejected again after the renewal stops the run', async () => {
    await start();
    accepted.clear();
    calls = [];
    script = [() => 'stale1', () => 'stale2'];
    await assert.rejects(net.fetch(`${baseUrl}/crx/de/index.jsp`), /session expired/);
    assert.equal(fatal.length, 1);
    assert.deepEqual(
        calls.map((c) => c.ignoreValues),
        [['sso1'], ['sso1', 'stale1']],
    );
});

test('SSO: a failed sign-in is reported as not authenticated and nothing is saved', async () => {
    ssoModule.sso.acquire = () => Promise.reject(new Error('window closed'));
    try {
        const capabilities = await start();
        assert.equal(capabilities.authenticated, false);
        assert.equal(existsSync(savedSessionFile), false);
    } finally {
        ssoModule.sso.acquire = fakeAcquire;
    }
});

test('SSO: `auth` takes precedence over the browser sign-in', async () => {
    const capabilities = await start({ auth: 'admin:secret' });
    assert.equal(capabilities.authenticated, true);
    assert.equal(calls.length, 0);
});

test('a host that is not Adobe-hosted needs `auth`', async () => {
    const original = ssoModule.sso.isSsoHost;
    ssoModule.sso.isSsoHost = ssoModule.isSsoHost;
    try {
        const capabilities = await start();
        assert.equal(capabilities.authenticated, false);
        assert.equal(calls.length, 0);
    } finally {
        ssoModule.sso.isSsoHost = original;
    }
});

test('the obsolete `token` setting is ignored (the sign-in still runs)', async () => {
    const capabilities = await start({ token: 'old-cookie-value' });
    assert.equal(capabilities.authenticated, true);
    assert.equal(calls.length, 1);
});

test('isSsoHost recognises Adobe Cloud author hosts only', () => {
    assert.equal(ssoModule.isSsoHost('https://author-p149356-e1522218.adobeaemcloud.com/'), true);
    assert.equal(ssoModule.isSsoHost('https://AUTHOR.AdobeAEMCloud.com'), true);
    assert.equal(ssoModule.isSsoHost('https://adobeaemcloud.com.evil.example'), false);
    assert.equal(ssoModule.isSsoHost('http://localhost:4502'), false);
    assert.equal(ssoModule.isSsoHost('not a url'), false);
});

test('pickLoginToken takes the host cookie and skips rejected values', () => {
    const cookies = [
        { name: 'affinity', value: 'a', domain: 'author.adobeaemcloud.com' },
        { name: 'login-token', value: 'other', domain: 'other.adobeaemcloud.com' },
        { name: 'login-token', value: 'old', domain: 'author.adobeaemcloud.com' },
        { name: 'login-token', value: 'new', domain: '.adobeaemcloud.com' },
    ];
    assert.equal(ssoModule.pickLoginToken(cookies, 'author.adobeaemcloud.com'), 'old');
    assert.equal(ssoModule.pickLoginToken(cookies, 'author.adobeaemcloud.com', ['old']), 'new');
    assert.equal(ssoModule.pickLoginToken(cookies, 'author.adobeaemcloud.com', ['old', 'new']), undefined);
});

test('findBrowser honours SNAIL_BROWSER and the usual install locations', () => {
    const present =
        (...files: string[]) =>
        (file: string) =>
            files.includes(file);
    assert.equal(
        ssoModule.findBrowser('win32', { SNAIL_BROWSER: 'C:\\b\\brave.exe' }, present('C:\\b\\brave.exe')),
        'C:\\b\\brave.exe',
    );
    assert.equal(
        ssoModule.findBrowser('win32', { SNAIL_BROWSER: 'C:\\missing.exe' }, () => false),
        undefined,
    );
    const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    assert.equal(
        ssoModule.findBrowser('win32', { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, present(edge)),
        edge,
    );
    assert.equal(
        ssoModule.findBrowser('darwin', {}, present('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')),
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    );
    assert.equal(
        ssoModule.findBrowser('linux', { PATH: '/usr/local/bin:/usr/bin' }, present('/usr/bin/chromium')),
        '/usr/bin/chromium',
    );
});
