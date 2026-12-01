import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWorkspace, srcUrl } from './helpers.ts';

const seen: Array<{ method: string; url: string; cookie: string | undefined }> = [];
let rejectLogin = false;
let crxAvailable = false;
let delayLogin = false;
let expireScriptSession = false;
const server = createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', cookie: req.headers.cookie });
    if (expireScriptSession && req.url === '/content/test/script' && req.headers.cookie === 'login-token=test') {
        res.statusCode = 401;
        res.end();
        return;
    }
    if (req.method === 'POST') {
        if (delayLogin) {
            setTimeout(() => {
                res.setHeader('Set-Cookie', 'login-token=test; Path=/');
                res.end();
            }, 100);
            return;
        }
        if (rejectLogin) {
            res.statusCode = 403;
        } else {
            res.setHeader('Set-Cookie', 'login-token=test; Path=/');
        }
    } else if (req.url === '/crx/de/index.jsp') {
        res.statusCode = crxAvailable ? 200 : 404;
    } else if (req.url === '/bin/querybuilder.json') {
        res.statusCode = 404;
    } else if (req.url?.startsWith('/crx/de/query.jsp')) {
        res.end(JSON.stringify({ results: [{ path: '/content/test/home' }] }));
        return;
    } else if (req.url?.startsWith('/crx/server/crx.default/')) {
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:PageContent' }));
        return;
    } else if (req.url === '/content/test.1.json?nojcrcontent=true') {
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:Page' }));
        return;
    } else if (req.url?.includes('_jcr_content.-1.json')) {
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:PageContent' }));
        return;
    } else {
        res.end('ok');
        return;
    }
    res.end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const proxy = createServer();
proxy.on('connect', (_req, client, head) => {
    const upstream = connect((server.address() as AddressInfo).port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) {
            upstream.write(head);
        }
        client.pipe(upstream);
        upstream.pipe(client);
    });
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
});
await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
    proxy.closeAllConnections();
    proxy.close();
});

async function run(
    options: {
        path?: string | string[];
        cacheOnly?: boolean;
        list?: string[];
        content?: string[];
        staleContent?: string[];
        visitor?: string;
        savedSso?: boolean;
    } = {},
) {
    seen.length = 0;
    const ws = createWorkspace();
    const host = options.savedSso ? 'author.adobeaemcloud.com' : '127.0.0.1';
    if (options.list) {
        const dir = join(ws.dir, 'cache', host, '.lists');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'content-test.json'), JSON.stringify(options.list));
    }
    for (const item of options.content ?? []) {
        ws.putContent(host, item, { 'jcr:primaryType': 'cq:PageContent' });
    }
    for (const item of options.staleContent ?? []) {
        ws.putContent(host, item, { 'jcr:primaryType': 'cq:PageContent' });
        const old = new Date(Date.now() - 2 * 86400000);
        utimesSync(join(ws.dir, 'cache', host, item, 'content.json'), old, old);
    }
    if (options.savedSso) {
        mkdirSync(join(ws.dir, 'auth'), { recursive: true });
        writeFileSync(
            join(ws.dir, 'auth', `${host}.json`),
            JSON.stringify({ cookie: 'login-token=test', obtainedAt: Date.now() }),
        );
    }
    const script = ws.writeScript(
        'lazy.mjs',
        `import { fetch, fetchSync, getResourceUrl } from ${JSON.stringify(srcUrl('api'))};
export const settings = ${JSON.stringify({
            url: options.savedSso ? `http://${host}:${(server.address() as AddressInfo).port}` : url,
            path: options.path ?? '/content/test',
            ...(options.cacheOnly === undefined ? {} : { cacheOnly: options.cacheOnly }),
            ...(options.savedSso ? { proxy: proxyUrl } : { auth: 'user:pass' }),
            cacheResourceList: '1d',
            cacheResourceContent: '1d',
            storagePath: ws.dir,
            maxParallel: 8,
            format: 'csv',
        })};
${options.visitor ?? 'export function page() {}'}
`,
    );
    const child = spawn(process.execPath, [
        fileURLToPath(new URL('../src/app.ts', import.meta.url)),
        script,
        '--no-open',
    ]);
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
    return { code, output, requests: [...seen] };
}

test('T-APP-LAZY-AUTH-CACHED: fresh list and content caches require no authentication', async () => {
    rejectLogin = true;
    try {
        const result = await run({ list: ['/content/test/home'], content: ['content/test/home'] });
        assert.equal(result.code, 0, result.output);
        assert.match(result.output, /1 item\(-s\) traversed/);
        assert.deepEqual(result.requests, []);
    } finally {
        rejectLogin = false;
    }
});

test('T-APP-CACHE-ONLY: cacheOnly scans cached content for configured roots without network requests', async () => {
    const result = await run({
        path: ['/content/test', '/content/other'],
        cacheOnly: true,
        content: ['content/test/home', 'content/other/about'],
    });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /2 item\(-s\) traversed/);
    assert.deepEqual(result.requests, []);
});

test('T-APP-LAZY-AUTH-REQUEST: a list cache miss authenticates before listing', async () => {
    const result = await run();
    assert.equal(result.code, 0, result.output);
    assert.equal(result.requests[0]?.method, 'POST');
    assert.equal(result.requests.filter((r) => r.method === 'POST').length, 1);
    assert.ok(result.requests.some((r) => r.url === '/content/test.1.json?nojcrcontent=true'));
    assert.ok(result.requests.filter((r) => r.method === 'GET').every((r) => r.cookie?.startsWith('login-token=test')));
});

test('T-APP-LAZY-AUTH-CONCURRENT: cached list with uncached items shares one sign-in', async () => {
    const result = await run({ list: ['/content/test/a', '/content/test/b', '/content/test/c'] });
    assert.equal(result.code, 0, result.output);
    assert.equal(result.requests.filter((r) => r.method === 'POST').length, 1);
    assert.equal(result.requests.filter((r) => r.url.includes('_jcr_content.-1.json')).length, 3);
});

for (const [name, visitor] of [
    ['async', `export async function page() { await fetch(getResourceUrl('/content/test/script')); }`],
    ['sync', `export function page() { fetchSync(getResourceUrl('/content/test/script')); }`],
] as const) {
    test(`T-APP-LAZY-AUTH-SCRIPT-${name}: cache: script requests authenticate first`, async () => {
        const result = await run({ path: 'cache:/content/test', content: ['content/test/home'], visitor });
        assert.equal(result.code, 0, result.output);
        assert.equal(result.requests[0]?.method, 'POST');
        assert.equal(result.requests.filter((r) => r.method === 'POST').length, 1);
        assert.deepEqual(
            result.requests.map((r) => r.url),
            ['/libs/granite/core/content/login.html/j_security_check', '/content/test/script'],
        );
        assert.ok(
            result.requests.find((r) => r.url === '/content/test/script')?.cookie?.startsWith('login-token=test'),
        );
    });
}

test('T-APP-LAZY-AUTH-MIXED: sync and async requests share an in-flight sign-in', async () => {
    delayLogin = true;
    try {
        const result = await run({
            path: 'cache:/content/test',
            content: ['content/test/home'],
            visitor: `export async function page() {
            const pending = fetch(${JSON.stringify(url + '/async')});
            fetchSync(${JSON.stringify(url + '/sync')});
            await pending;
        }`,
        });
        assert.equal(result.code, 0, result.output);
        assert.equal(result.requests.filter((r) => r.method === 'POST').length, 1);
        for (const path of ['/async', '/sync']) {
            assert.ok(result.requests.find((r) => r.url === path)?.cookie?.startsWith('login-token=test'));
        }
    } finally {
        delayLogin = false;
    }
});

test('T-APP-LAZY-AUTH-EXPIRED: a stale item triggers sign-in without re-fetching fresh content', async () => {
    const result = await run({
        list: ['/content/test/fresh', '/content/test/stale'],
        content: ['content/test/fresh'],
        staleContent: ['content/test/stale'],
    });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /2 item\(-s\) traversed/);
    assert.equal(result.requests.filter((r) => r.method === 'POST').length, 1);
    const downloads = result.requests.filter((r) => r.url.includes('_jcr_content.-1.json'));
    assert.deepEqual(
        downloads.map((r) => r.url),
        ['/content/test/stale/_jcr_content.-1.json?nojcrcontent=true'],
    );
});

test('T-APP-LAZY-AUTH-CRX: a cache miss retains CRX sourcing when CRXDE is available', async () => {
    crxAvailable = true;
    try {
        const result = await run();
        assert.equal(result.code, 0, result.output);
        assert.ok(result.requests.some((r) => r.url.startsWith('/crx/de/query.jsp')));
        assert.ok(result.requests.some((r) => r.url.startsWith('/crx/server/crx.default/')));
    } finally {
        crxAvailable = false;
    }
});

for (const [name, visitor] of [
    ['async', `export async function page() { await fetch(getResourceUrl('/content/test/script')); }`],
    ['sync', `export function page() { fetchSync(getResourceUrl('/content/test/script')); }`],
] as const) {
    test(`T-APP-LAZY-AUTH-SSO-${name}: the worker reuses a saved SSO session`, async () => {
        const result = await run({
            path: 'cache:/content/test',
            content: ['content/test/home'],
            visitor,
            savedSso: true,
        });
        assert.equal(result.code, 0, result.output);
        assert.deepEqual(
            result.requests.map((r) => r.url),
            ['/content.1.json', '/content/test/script'],
        );
        assert.ok(result.requests.every((r) => r.cookie === 'login-token=test'));
    });
}

test('T-APP-LAZY-AUTH-SSO-RENEW: the worker session can be renewed by async requests', async () => {
    expireScriptSession = true;
    try {
        const result = await run({
            path: 'cache:/content/test',
            content: ['content/test/home'],
            savedSso: true,
            visitor: `import { sso } from ${JSON.stringify(srcUrl('sso'))};
sso.acquire = async () => 'renewed';
export async function page() { await fetch(getResourceUrl('/content/test/script')); }`,
        });
        assert.equal(result.code, 0, result.output);
        assert.deepEqual(result.requests, [
            { method: 'GET', url: '/content.1.json', cookie: 'login-token=test' },
            { method: 'GET', url: '/content/test/script', cookie: 'login-token=test' },
            { method: 'GET', url: '/content.1.json', cookie: 'login-token=renewed' },
            { method: 'GET', url: '/content/test/script', cookie: 'login-token=renewed' },
        ]);
    } finally {
        expireScriptSession = false;
    }
});

test('T-APP-LAZY-AUTH-FAILURE: failed login stops before a cache-miss request', async () => {
    rejectLogin = true;
    try {
        const result = await run();
        assert.notEqual(result.code, 0, result.output);
        assert.deepEqual(
            result.requests.map((r) => r.method),
            ['POST'],
        );
    } finally {
        rejectLogin = false;
    }
});

test('T-APP-LAZY-AUTH-CONTENT-FAILURE: failed login on an item miss stops the scan', async () => {
    rejectLogin = true;
    try {
        const result = await run({ list: ['/content/test/home'] });
        assert.notEqual(result.code, 0, result.output);
        assert.deepEqual(
            result.requests.map((r) => r.method),
            ['POST'],
        );
    } finally {
        rejectLogin = false;
    }
});
