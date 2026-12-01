import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// KI-13: request timeout, bounded retries, normalised base URL. A local mock server stands in for AEM
const hits = new Map<string, number>();
const server = createServer((req, res) => {
    const url = req.url ?? '';
    const count = (hits.get(url) ?? 0) + 1;
    hits.set(url, count);
    if (url === '/hang') {
        return;
    }
    if (url === '/flaky') {
        res.statusCode = count === 1 ? 503 : 200;
        res.setHeader('Retry-After', '0');
    } else if (url === '/limited') {
        res.statusCode = count === 1 ? 429 : 200;
    } else if (url === '/down') {
        res.statusCode = 503;
    } else if (url.startsWith('/crx/server/')) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end('{"jcr:primaryType":"cq:PageContent"}');
        return;
    } else {
        res.statusCode = 404;
    }
    res.end();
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
const { CrxWalkingProcessor } =
    await load<typeof import('../src/processor/processor-crx.ts')>('processor/processor-crx');

function use(name: string, url: string) {
    return readUserData(
        ws.writeScript(
            name,
            `export const settings = ${JSON.stringify({ url, path: '/content/a', maxParallel: 2, storagePath: ws.dir })};`,
        ),
    );
}

await use('plain.mjs', baseUrl);
net.requestPolicy.baseDelayMs = 1;

test('T-NET-TIMEOUT: a server that never answers fails the request instead of blocking forever', async () => {
    net.requestPolicy.timeoutMs = 150;
    net.requestPolicy.retries = 1;
    const started = Date.now();
    assert.equal(await net.fetch(`${baseUrl}/hang`), undefined);
    assert.equal(hits.get('/hang'), 2, 'one retry after the timeout');
    assert.ok(Date.now() - started < 5000);
});

test('T-NET-RETRY: 5xx and 429 are retried (Retry-After honoured), other statuses are not', async () => {
    net.requestPolicy.timeoutMs = 5000;
    net.requestPolicy.retries = 2;
    assert.equal((await net.fetch(`${baseUrl}/flaky`))?.status, 200);
    assert.equal(hits.get('/flaky'), 2);
    assert.equal((await net.fetch(`${baseUrl}/limited`))?.status, 200);
    assert.equal(hits.get('/limited'), 2);
    assert.equal((await net.fetch(`${baseUrl}/down`))?.status, 503, 'the last response is returned');
    assert.equal(hits.get('/down'), 3, 'one attempt plus two retries');
    assert.equal((await net.fetch(`${baseUrl}/missing`))?.status, 404);
    assert.equal(hits.get('/missing'), 1);
});

test('T-NET-URL-NORMALISE: a trailing slash in settings.url does not produce double slashes', async () => {
    await use('slash.mjs', `${baseUrl}/`);
    assert.equal(net.getResourceUrl('/content/a/x'), `${baseUrl}/content/a/x`);
    await new (class extends CrxWalkingProcessor {})().download('/content/a/x');
    assert.equal(hits.get('/crx/server/crx.default/jcr%3aroot/content/a/x/jcr%3Acontent.-1.json'), 1);
});
