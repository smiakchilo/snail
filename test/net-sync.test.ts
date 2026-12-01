import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// KI-13: fetchSync goes through settings.proxy with the same timeout/retry as fetch. The servers run in a child
// process, because fetchSync blocks this thread: a server in this process could never answer
const serverCode = `
const http = require('node:http');
const net = require('node:net');
const hits = {};
const origin = http.createServer((req, res) => {
    const url = req.url;
    hits[url] = (hits[url] || 0) + 1;
    if (url === '/hang') return;
    if (req.method === 'POST') {
        res.statusCode = 405;
        return res.end();
    }
    if (url === '/__hits') return res.end(JSON.stringify(hits));
    if (url === '/flaky') { res.statusCode = hits[url] === 1 ? 503 : 200; res.setHeader('Retry-After', '0'); return res.end('{"flaky":true}'); }
    if (url === '/json') { res.setHeader('Content-Type', 'application/json'); return res.end('{"a":[1,2]}'); }
    if (url === '/cookie') return res.end(String(req.headers.cookie));
    res.statusCode = 404;
    res.end('nope');
});
const proxy = http.createServer((req, res) => { res.statusCode = 502; res.end(); });
proxy.on('connect', (req, clientSocket) => {
    hits['CONNECT ' + req.url] = (hits['CONNECT ' + req.url] || 0) + 1;
    const upstream = net.connect(origin.address().port, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n');
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
});
origin.listen(0, '127.0.0.1', () => proxy.listen(0, '127.0.0.1', () =>
    console.log(JSON.stringify({ origin: origin.address().port, proxy: proxy.address().port }))));
`;

const server: ChildProcess = spawn(process.execPath, ['-e', serverCode], { stdio: ['ignore', 'pipe', 'inherit'] });
const ports = await new Promise<{ origin: number; proxy: number }>((resolve) => {
    server.stdout?.once('data', (chunk: Buffer) => resolve(JSON.parse(chunk.toString('utf8'))));
});
after(() => {
    server.kill();
});
const origin = `http://127.0.0.1:${ports.origin}`;
const proxy = `http://127.0.0.1:${ports.proxy}`;

const ws = createWorkspace();
const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const net = await load<typeof import('../src/net.ts')>('net');
net.requestPolicy.baseDelayMs = 1;

function use(name: string, settings: Record<string, unknown>) {
    return readUserData(
        ws.writeScript(
            name,
            `export const settings = ${JSON.stringify({ path: '/content/a', maxParallel: 2, storagePath: ws.dir, ...settings })};`,
        ),
    );
}

async function hitsOf(): Promise<Record<string, number>> {
    const response = await net.fetch(`${origin}/__hits`);
    return (await response?.json()) as Record<string, number>;
}

test('T-NET-SYNC-BASICS: the response is complete and carries the session cookie', async () => {
    // The login is answered by a server in this process (fetchSync is not involved in it). The multipart login
    // request of `getAuthCookie` stalls in a process that does not import `node:http` statically (KI-39); this test
    // file does, through `createServer` above
    const login = createServer((req, res) => {
        req.on('data', () => {});
        req.on('end', () => {
            res.setHeader('Set-Cookie', ['login-token=abc123; Path=/']);
            res.end();
        });
    });
    await new Promise<void>((resolve) => login.listen(0, '127.0.0.1', resolve));
    try {
        await use('basic.mjs', {
            url: `http://127.0.0.1:${(login.address() as AddressInfo).port}`,
            auth: 'admin:admin',
        });
        await net.init();
    } finally {
        login.closeAllConnections();
        login.close();
    }
    const response = net.fetchSync(`${origin}/json`);
    assert.ok(response);
    assert.equal(response.ok, true);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(response.json(), { a: [1, 2] });
    assert.equal(response.text(), '{"a":[1,2]}');
    assert.equal(net.fetchSync(`${origin}/cookie`)?.text(), 'login-token=abc123; Path=/');
    const missing = net.fetchSync(`${origin}/missing`);
    assert.equal(missing?.ok, false);
    assert.equal(missing?.status, 404);
    assert.equal(missing?.text(), 'nope');
});

test('T-NET-SYNC-PROXY: with settings.proxy the request is tunnelled through the proxy', async () => {
    await use('direct.mjs', { url: origin });
    assert.equal(net.fetchSync('http://target.invalid/json'), null, 'without a proxy the host cannot be reached');
    await use('proxied.mjs', { url: origin, proxy });
    assert.deepEqual(net.fetchSync('http://target.invalid/json')?.json(), { a: [1, 2] });
    assert.equal((await hitsOf())['CONNECT target.invalid:80'], 1);
});

test('T-NET-SYNC-TIMEOUT: a server that never answers gives null after the retries; 5xx is retried', async () => {
    await use('policy.mjs', { url: origin });
    net.requestPolicy.baseDelayMs = 1;
    net.requestPolicy.timeoutMs = 200;
    net.requestPolicy.retries = 1;
    assert.equal(net.fetchSync(`${origin}/hang`), null);
    assert.equal(net.fetchSync(`${origin}/flaky`)?.status, 200);
    const hits = await hitsOf();
    assert.equal(hits['/hang'], 2, 'one retry after the timeout');
    assert.equal(hits['/flaky'], 2);
});

test('an unreachable server gives null', async () => {
    assert.equal(net.fetchSync('http://127.0.0.1:1/x'), null);
});
