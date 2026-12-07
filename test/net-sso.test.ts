import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { cacheHost, createWorkspace, load } from './helpers.ts';

const seen: Array<{ url: string; cookie: string | undefined }> = [];
const server = createServer((req, res) => {
    seen.push({ url: req.url ?? '', cookie: req.headers.cookie });
    res.end('{}');
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

test('SSO session authentication uses explicit settings without loading a user script', async () => {
    const ws = createWorkspace();
    mkdirSync(join(ws.dir, 'auth'), { recursive: true });
    // The saved session is named after the host and the port
    writeFileSync(
        join(ws.dir, 'auth', `${cacheHost(serverUrl)}.json`),
        JSON.stringify({ cookie: 'login-token=test', obtainedAt: Date.now() }),
    );
    const { active } = await load<typeof import('../src/user.ts')>('user');
    const { sso } = await load<typeof import('../src/sso.ts')>('sso');
    const { AuthSession } = await load<typeof import('../src/net-sso.ts')>('net-sso');
    const original = sso.isSsoHost;
    sso.isSsoHost = () => true;
    try {
        const settings = {
            url: serverUrl,
            path: '/content/test',
            storagePath: ws.dir,
            maxParallel: 2,
        };
        const session = new AuthSession(() => settings);
        assert.equal(active, null);
        assert.equal(await session.authenticate(), true);
        assert.deepEqual(session.sessionState(), { cookie: 'login-token=test', ssoSession: true });
        assert.deepEqual(seen, [{ url: '/content.1.json', cookie: 'login-token=test' }]);
    } finally {
        sso.isSsoHost = original;
    }
});

test('a saved session is checked with a short policy, so an unreachable server fails quickly', async () => {
    const { SESSION_CHECK_POLICY } = await load<typeof import('../src/net-sso.ts')>('net-sso');
    assert.deepEqual(SESSION_CHECK_POLICY, { timeoutMs: 15000, retries: 1, baseDelayMs: 500 });

    let requests = 0;
    const silent = createServer(() => void requests++);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const silentUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    // The storage of the process is the one of the first test
    const { instance } = await load<typeof import('../src/storage.ts')>('storage');
    const dir = instance().dir;
    mkdirSync(join(dir, 'auth'), { recursive: true });
    writeFileSync(
        join(dir, 'auth', `${cacheHost(silentUrl)}.json`),
        JSON.stringify({ cookie: 'login-token=test', obtainedAt: Date.now() }),
    );
    const { sso } = await load<typeof import('../src/sso.ts')>('sso');
    const { AuthSession } = await load<typeof import('../src/net-sso.ts')>('net-sso');
    const original = { ...SESSION_CHECK_POLICY };
    const { isSsoHost, acquire } = sso;
    sso.isSsoHost = () => true;
    sso.acquire = async () => {
        throw new Error('the browser must not be opened');
    };
    Object.assign(SESSION_CHECK_POLICY, { timeoutMs: 150, baseDelayMs: 1 });
    try {
        const session = new AuthSession(() => ({
            url: silentUrl,
            path: '/content/test',
            storagePath: dir,
            maxParallel: 2,
        }));
        const started = Date.now();
        assert.equal(await session.authenticate(), false);
        assert.equal(requests, 2, 'one attempt and one retry');
        assert.ok(Date.now() - started < 3000);
    } finally {
        Object.assign(SESSION_CHECK_POLICY, original);
        sso.isSsoHost = isSsoHost;
        sso.acquire = acquire;
        silent.closeAllConnections();
        silent.close();
    }
});
