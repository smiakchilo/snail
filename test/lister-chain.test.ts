import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

const root = '/content/test';
const hits = Array.from({ length: 2500 }, (_, i) => `${root}/page-${String(i).padStart(4, '0')}`);
let crxStatus = 200;
let qbStatus = 200;
let qbFailOffset: number | undefined;
let qbBody: unknown;
let contentStatus = 200;
const requests: string[] = [];

const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    requests.push(url.pathname);
    if (url.pathname === '/crx/de/query.jsp') {
        res.statusCode = crxStatus;
        res.end(JSON.stringify({ results: [{ path: `${root}/from-crx` }] }));
    } else if (url.pathname === '/bin/querybuilder.json') {
        const offset = Number(url.searchParams.get('p.offset'));
        if (qbStatus !== 200 || offset === qbFailOffset) {
            res.statusCode = qbStatus === 200 ? 500 : qbStatus;
            res.end();
            return;
        }
        const limit = Number(url.searchParams.get('p.limit'));
        const page = hits.slice(offset, offset + limit);
        res.end(
            JSON.stringify(
                qbBody ?? { hits: page.map((p) => ({ 'jcr:path': p })), more: offset + limit < hits.length },
            ),
        );
    } else if (url.pathname === `${root}.1.json`) {
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:Page', 'from-walk': { 'jcr:primaryType': 'cq:Page' } }));
    } else if (url.pathname.startsWith('/crx/server/crx.default/')) {
        res.statusCode = contentStatus;
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:PageContent', source: 'crx' }));
    } else if (url.pathname.endsWith('/_jcr_content.-1.json')) {
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:PageContent', source: 'sling' }));
    } else {
        res.statusCode = 404;
        res.end();
    }
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

const ws = createWorkspace();
const { readUserData } = await load<typeof import('../src/user.ts')>('user');
assert.ok(
    await readUserData(
        ws.writeScript(
            'chain.mjs',
            `export const settings = ${JSON.stringify({ url, path: root, storagePath: ws.dir, maxParallel: 2 })};`,
        ),
    ),
);
const net = await load<typeof import('../src/net.ts')>('net');
net.requestPolicy.retries = 0;
net.requestPolicy.timeoutMs = 2000;
const { QueryBuilderLister } = await load<typeof import('../src/lister/lister-qb.ts')>('lister/lister-qb');
const { ChainLister } = await load<typeof import('../src/lister/lister-chain.ts')>('lister/lister-chain');
const { ChainProcessor } =
    await load<typeof import('../src/processor/processor-chain.ts')>('processor/processor-chain');
const { ItemNotFoundError } = await load<typeof import('../src/processor/processor.ts')>('processor/processor');

beforeEach(() => {
    crxStatus = 200;
    qbStatus = 200;
    qbFailOffset = undefined;
    qbBody = undefined;
    contentStatus = 200;
    requests.length = 0;
});

const caps = (crxde: boolean, querybuilder: boolean) => async () => ({ authenticated: true, crxde, querybuilder });

test('QueryBuilder listing pages through every hit', async () => {
    const list = await new QueryBuilderLister().prepareList(root);
    assert.deepEqual(list, hits);
    assert.equal(requests.length, 3);
});

test('QueryBuilder listing of an empty result lists the root; a failed page rejects the whole listing', async () => {
    qbBody = { hits: [], more: false };
    assert.deepEqual(await new QueryBuilderLister().prepareList(root), [root]);
    qbBody = undefined;
    qbFailOffset = 1000;
    await assert.rejects(new QueryBuilderLister().prepareList(root));
    qbFailOffset = undefined;
    qbBody = { hits: [], more: true };
    await assert.rejects(new QueryBuilderLister().prepareList(root), /empty page/);
    qbBody = { hits: [{ 'jcr:path': 'relative' }], more: false };
    await assert.rejects(new QueryBuilderLister().prepareList(root), /Invalid QueryBuilder hit/);
    qbBody = { success: false, hits: [] };
    await assert.rejects(new QueryBuilderLister().prepareList(root));
});

test('the chain lists with CRX first when the instance offers it', async () => {
    assert.deepEqual(await new ChainLister(caps(true, true)).prepareList(root), [`${root}/from-crx`]);
    assert.deepEqual(requests, ['/crx/de/query.jsp']);
});

test('the chain falls back from a failing CRX query to QueryBuilder', async () => {
    crxStatus = 403;
    assert.deepEqual(await new ChainLister(caps(true, true)).prepareList(root), hits);
});

test('the chain uses QueryBuilder when CRXDE is absent, and discards a QueryBuilder listing that fails midway', async () => {
    assert.deepEqual(await new ChainLister(caps(false, true)).prepareList(root), hits);
    assert.ok(!requests.includes('/crx/de/query.jsp'));
    qbFailOffset = 1000;
    assert.deepEqual(await new ChainLister(caps(false, true)).prepareList(root), [root, `${root}/from-walk`]);
});

test('the chain ends at the tree walk when CRX and QueryBuilder both fail, or neither is offered', async () => {
    crxStatus = 403;
    qbStatus = 403;
    assert.deepEqual(await new ChainLister(caps(true, true)).prepareList(root), [root, `${root}/from-walk`]);
    requests.length = 0;
    assert.deepEqual(await new ChainLister(caps(false, false)).prepareList(root), [root, `${root}/from-walk`]);
    assert.ok(requests.every((r) => r.endsWith('.1.json')));
});

test('the chain propagates the failure of its last strategy', async () => {
    const failing = createServer((_req, res) => {
        res.statusCode = 500;
        res.end();
    });
    await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', resolve));
    const settings = (await load<typeof import('../src/user.ts')>('user')).activeSettings();
    const original = settings.url;
    settings.url = `http://127.0.0.1:${(failing.address() as AddressInfo).port}`;
    try {
        await assert.rejects(new ChainLister(caps(true, true)).prepareList(root));
    } finally {
        settings.url = original;
        failing.closeAllConnections();
        failing.close();
    }
});

test('downloads use CRX when available and the Sling export otherwise', async () => {
    assert.deepEqual(await new ChainProcessor(caps(true, false)).download(`${root}/a`), {
        'jcr:primaryType': 'cq:PageContent',
        source: 'crx',
    });
    assert.deepEqual(await new ChainProcessor(caps(false, true)).download(`${root}/a`), {
        'jcr:primaryType': 'cq:PageContent',
        source: 'sling',
    });
});

test('a failing CRX download falls back to Sling, a 404 does not, and CRX is abandoned after repeated failures', async () => {
    const processor = new ChainProcessor(caps(true, false));
    contentStatus = 404;
    await assert.rejects(processor.download(`${root}/missing`), ItemNotFoundError);
    assert.ok(!requests.some((r) => r.endsWith('_jcr_content.-1.json')));

    contentStatus = 403;
    for (const name of ['a', 'b', 'c']) {
        assert.equal(((await processor.download(`${root}/${name}`)) as { source: string }).source, 'sling');
    }
    requests.length = 0;
    assert.equal(((await processor.download(`${root}/d`)) as { source: string }).source, 'sling');
    assert.deepEqual(requests, [`${root}/d/_jcr_content.-1.json`]);
});
