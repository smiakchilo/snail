import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

const root = '/content/test';
// Every node of the mock repository with its primary type; `.1.json` and QueryBuilder answer from it
const nodes = new Map<string, string>();
const unreadable = new Set<string>();
const failingQueries = new Map<string, number>();
let maxQueryResults = Infinity;
let contentStatus = 200;
const requests: string[] = [];

function addPage(path: string, type = 'cq:Page'): void {
    nodes.set(path, type);
}

function childrenOf(path: string): string[] {
    return [...nodes.keys()].filter((p) => p.startsWith(path + '/') && !p.slice(path.length + 1).includes('/'));
}

const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    requests.push(url.pathname + (url.pathname === '/bin/querybuilder.json' ? ':' + url.searchParams.get('path') : ''));
    if (url.pathname === '/bin/querybuilder.json') {
        const path = url.searchParams.get('path') ?? '';
        const status = failingQueries.get(path);
        const found = [...nodes]
            .filter(([p, type]) => type === url.searchParams.get('type') && p.startsWith(path + '/'))
            .map(([p]) => p)
            .sort();
        if (status || found.length > maxQueryResults) {
            res.statusCode = status ?? 500;
            res.end();
            return;
        }
        const offset = Number(url.searchParams.get('p.offset'));
        const limit = Number(url.searchParams.get('p.limit'));
        res.end(
            JSON.stringify({
                hits: found.slice(offset, offset + limit).map((p) => ({ 'jcr:path': p })),
                more: offset + limit < found.length,
            }),
        );
    } else if (
        url.pathname.endsWith('.1.json') &&
        nodes.has(url.pathname.slice(0, -7)) &&
        !unreadable.has(url.pathname.slice(0, -7))
    ) {
        const path = url.pathname.slice(0, -7);
        res.end(
            JSON.stringify({
                'jcr:primaryType': nodes.get(path),
                'jcr:content': { 'jcr:primaryType': 'cq:PageContent' },
                ...Object.fromEntries(
                    childrenOf(path).map((c) => [c.slice(path.length + 1), { 'jcr:primaryType': nodes.get(c) }]),
                ),
            }),
        );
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
            `export const settings = ${JSON.stringify({ url, path: root, storagePath: ws.dir, maxParallel: 4 })};`,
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
    nodes.clear();
    unreadable.clear();
    failingQueries.clear();
    maxQueryResults = Infinity;
    contentStatus = 200;
    requests.length = 0;
    addPage(root);
});

const caps = (crxde: boolean, querybuilder: boolean) => async () => ({ authenticated: true, crxde, querybuilder });
const queriesOf = () => requests.filter((r) => r.startsWith('/bin/querybuilder.json'));

// A root with many child pages, so that the top of the tree is cut off and each child is queried; each has a grandchild
function wideTree(width = 250): string[] {
    const expected = [root];
    for (let i = 0; i < width; i++) {
        const child = `${root}/c${String(i).padStart(3, '0')}`;
        addPage(child);
        addPage(child + '/x');
        expected.push(child, child + '/x');
    }
    return expected;
}

test('a small tree is listed from its structure alone, without a query', async () => {
    addPage(`${root}/a`);
    addPage(`${root}/a/a1`);
    addPage(`${root}/b`);
    assert.deepEqual(await new QueryBuilderLister().prepareList(root), [
        root,
        `${root}/a`,
        `${root}/a/a1`,
        `${root}/b`,
    ]);
    assert.deepEqual(queriesOf(), []);
});

test('a wide top level is cut off and every subtree is listed by its own query', async () => {
    const expected = wideTree();
    assert.deepEqual(
        await new QueryBuilderLister().prepareList(root),
        expected.sort((a, b) => a.localeCompare(b)),
    );
    assert.equal(queriesOf().length, 250);
    assert.ok(!queriesOf().includes(`/bin/querybuilder.json:${root}`));
});

test('pages below a node that is not a page are found, and a subtree is paged through', async () => {
    addPage(`${root}/folder`, 'nt:folder');
    const expected = [root];
    for (let i = 0; i < 2500; i++) {
        const page = `${root}/folder/p${String(i).padStart(4, '0')}`;
        addPage(page);
        expected.push(page);
    }
    assert.deepEqual(await new QueryBuilderLister().prepareList(root), expected);
    assert.equal(queriesOf().length, 3);
});

test('a node that cannot be read is queried as a whole', async () => {
    addPage(`${root}/hidden`);
    addPage(`${root}/hidden/inside`);
    unreadable.add(`${root}/hidden`);
    assert.deepEqual(await new QueryBuilderLister().prepareList(root), [
        root,
        `${root}/hidden`,
        `${root}/hidden/inside`,
    ]);
    assert.deepEqual(queriesOf(), [`/bin/querybuilder.json:${root}/hidden`]);
});

test('a query that fails on a limit is split into the children of its subtree', async () => {
    const expected = wideTree();
    // c007 gets 2 more pages, so its subtree query returns more than the mock allows
    maxQueryResults = 1;
    addPage(`${root}/c007/y`);
    addPage(`${root}/c007/z`);
    expected.push(`${root}/c007/y`, `${root}/c007/z`);
    const list = await new QueryBuilderLister().prepareList(root);
    assert.deepEqual(
        list,
        expected.sort((a, b) => a.localeCompare(b)),
    );
    assert.ok(queriesOf().includes(`/bin/querybuilder.json:${root}/c007/y`));
});

test('a rejected query is not split', async () => {
    wideTree();
    failingQueries.set(`${root}/c001`, 403);
    await assert.rejects(new QueryBuilderLister().prepareList(root), /Response status 403/);
});

test('the chain uses QueryBuilder when it is offered and the tree walk otherwise', async () => {
    const expected = wideTree(250);
    assert.deepEqual(
        await new ChainLister(caps(true, true)).prepareList(root),
        expected.sort((a, b) => a.localeCompare(b)),
    );
    assert.equal(queriesOf().length, 250);
    requests.length = 0;
    assert.deepEqual(await new ChainLister(caps(true, false)).prepareList(root), expected);
    assert.deepEqual(queriesOf(), []);
});

test('the chain falls back to the tree walk when QueryBuilder fails', async () => {
    const expected = wideTree(250);
    failingQueries.set(`${root}/c001`, 403);
    assert.deepEqual(await new ChainLister(caps(true, true)).prepareList(root), expected);
});

test('the chain propagates the failure of the tree walk', async () => {
    unreadable.add(root);
    failingQueries.set(root, 500);
    await assert.rejects(new ChainLister(caps(true, true)).prepareList(root));
    await assert.rejects(new ChainLister(caps(true, false)).prepareList(root));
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
