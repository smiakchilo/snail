import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// A throw-away local HTTP server stands in for AEM: no real environment is contacted
interface Seen {
    method: string;
    url: string;
    cookie: string | undefined;
    body: string;
}
const seen: Seen[] = [];
const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
        seen.push({
            method: req.method ?? '',
            url: req.url ?? '',
            cookie: req.headers.cookie,
            body: Buffer.concat(chunks).toString('utf8'),
        });
        if (req.method === 'POST') {
            res.setHeader('Set-Cookie', ['login-token=abc123; Path=/']);
            res.statusCode = 200;
        } else if (req.url === '/crx/de/index.jsp') {
            res.statusCode = 200;
        } else {
            res.statusCode = 404;
        }
        res.end();
    });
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

function script(name: string, settings: Record<string, unknown>): string {
    return ws.writeScript(
        name,
        `export const settings = ${JSON.stringify({ url: baseUrl, maxParallel: 2, storagePath: ws.dir, ...settings })};`,
    );
}

test('KI-16: a password containing ":" is sent intact; session cookie and CRXDE probe work', async () => {
    const loaded = await readUserData(script('auth.mjs', { path: ['/content/a', '/content/b'], auth: 'admin:pa:ss' }));
    assert.ok(loaded);
    const capabilities = await net.init();
    assert.deepEqual(capabilities, { authenticated: true, querybuilder: false, crxde: true });

    const login = seen.find((r) => r.method === 'POST');
    assert.ok(login);
    assert.match(login.url, /j_security_check$/);
    assert.match(login.body, /name="j_username"\r\n\r\nadmin\r\n/);
    assert.match(login.body, /name="j_password"\r\n\r\npa:ss\r\n/);

    const probe = seen.find((r) => r.url === '/crx/de/index.jsp');
    assert.match(probe?.cookie ?? '', /^login-token=abc123/);
});

test('T-NET-RESOURCE-URL-ABSOLUTE-PATH: absolute paths stay absolute and relative paths use the first root', () => {
    assert.equal(net.getResourceUrl('/content/b/x'), `${baseUrl}/content/b/x`);
    assert.equal(net.getResourceUrl('/content/a'), `${baseUrl}/content/a`);
    assert.equal(net.getResourceUrl('/content/dam/a.png'), `${baseUrl}/content/dam/a.png`);
    assert.equal(net.getResourceUrl('/content/a-archive/x'), `${baseUrl}/content/a-archive/x`);
    assert.equal(net.getResourceUrl('x'), `${baseUrl}/content/a/x`);
});

test('missing credentials fail softly instead of throwing', async () => {
    await readUserData(script('noauth.mjs', { path: '/content/a' }));
    const before = seen.length;
    const capabilities = await net.init();
    assert.equal(capabilities.authenticated, false);
    assert.equal(seen.length, before);
});
