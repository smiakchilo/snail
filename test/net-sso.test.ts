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
