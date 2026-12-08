import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { cacheHost, createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

const ws = createWorkspace();
const root = '/content/test';
const item = root + '/child';
const oldContent = { 'jcr:primaryType': 'cq:PageContent', title: 'old' };
const newContent = { ...oldContent, title: 'new' };
let status = 200;
let body: unknown = newContent;
let brokenConnection = false;
let timeout = false;
let partialWalk = false;
let requests = 0;
const server = createServer((req, res) => {
    requests++;
    if (timeout) {
        return;
    }
    if (brokenConnection) {
        req.socket.destroy();
        return;
    }
    if (partialWalk && req.url === root + '.1.json') {
        res.end(JSON.stringify({ 'jcr:primaryType': 'cq:Page', child: { 'jcr:primaryType': 'cq:Page' } }));
        return;
    }
    if (req.url?.includes('/denied')) {
        res.statusCode = 401;
        res.end();
        return;
    }
    res.statusCode = status;
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const user = await readUserData(
    ws.writeScript(
        'cache.mjs',
        `export const settings = ${JSON.stringify({
            url,
            path: root,
            storagePath: ws.dir,
            maxParallel: 2,
            cacheResourceList: '1d',
            cacheResourceContent: '1d',
        })};`,
    ),
);
assert.ok(user);
const net = await load<typeof import('../src/net.ts')>('net');
net.requestPolicy.retries = 0;
net.requestPolicy.timeoutMs = 500;
const { instance } = await load<typeof import('../src/storage.ts')>('storage');
const { WalkingLister } = await load<typeof import('../src/lister/lister-walk.ts')>('lister/lister-walk');
const { QueryBuilderLister } = await load<typeof import('../src/lister/lister-qb.ts')>('lister/lister-qb');
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');
const { CrxWalkingProcessor } =
    await load<typeof import('../src/processor/processor-crx.ts')>('processor/processor-crx');
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
const storage = instance();
const listKey = `cache/${cacheHost(url)}/.lists/content-test.json`;
const contentKey = (path: string) => `cache/${cacheHost(url)}` + path + '/content.json';
const scanningRoot = `cache/${cacheHost(url)}` + root;
const staleTime = new Date(Date.now() - 3 * 86400000);

function seed(key: string, value: unknown): void {
    storage.set(key, value);
    utimesSync(storage.getName(key), staleTime, staleTime);
}

function snapshot(key: string) {
    const file = storage.getName(key);
    return { text: readFileSync(file, 'utf8'), mtime: statSync(file).mtimeMs };
}

const failures = [
    { name: '401', status: 401, body: {} },
    { name: '403', status: 403, body: {} },
    { name: '404', status: 404, body: {} },
    { name: '503', status: 503, body: {} },
    { name: 'login HTML with status 200', status: 200, body: '<html lang="en">Sign in</html>' },
    { name: 'unexpected JSON', status: 200, body: {} },
    { name: 'invalid JCR type', status: 200, body: { 'jcr:primaryType': 42 } },
    { name: 'truncated JSON', status: 200, body: '{"jcr:primaryType":' },
    { name: 'JSON error', status: 200, body: { _error: 'access denied' } },
    { name: 'JCR-shaped error', status: 200, body: { ...newContent, _error: 'access denied' } },
    { name: 'connection failure', status: 200, body: {}, brokenConnection: true },
    { name: 'timeout', status: 200, body: {}, timeout: true },
];

for (const Lister of [WalkingLister, QueryBuilderLister]) {
    test(`${Lister.name} preserves stale list bytes and date and retries after recovery`, async () => {
        seed(listKey, [root, item]);
        const before = snapshot(listKey);
        for (const failure of failures) {
            status = failure.status;
            body = failure.body;
            brokenConnection = 'brokenConnection' in failure;
            timeout = 'timeout' in failure;
            await assert.rejects(new Lister().getListing(true), failure.name);
            assert.deepEqual(snapshot(listKey), before, failure.name);
        }
        brokenConnection = false;
        timeout = false;
        status = 200;
        body =
            Lister === QueryBuilderLister
                ? { hits: [{ 'jcr:path': item }], more: false }
                : { 'jcr:primaryType': 'cq:Page' };
        assert.deepEqual(await new Lister().getListing(true), {
            [root]: Lister === QueryBuilderLister ? [root, item] : [root],
        });
        assert.ok(snapshot(listKey).mtime > before.mtime);
    });
}

test('a failed walking child is skipped; the rest of the tree is listed and cached', async () => {
    seed(listKey, [root, item, item + '/grandchild']);
    const before = snapshot(listKey);
    partialWalk = true;
    status = 401;
    body = {};
    assert.deepEqual(await new WalkingLister().getListing(true), { [root]: [root, item] });
    partialWalk = false;
    assert.deepEqual(JSON.parse(snapshot(listKey).text), [root, item]);
    assert.ok(snapshot(listKey).mtime > before.mtime);
});

test('malformed QueryBuilder answers cannot become a partial or root-only cached list', async () => {
    seed(listKey, [root, item]);
    const before = snapshot(listKey);
    status = 200;
    for (body of [
        { hits: [{ 'jcr:path': item }, {}], more: false },
        { hits: [], success: false },
        { hits: [], error: 'denied' },
    ]) {
        await assert.rejects(new QueryBuilderLister().getListing(true));
        assert.deepEqual(snapshot(listKey), before);
    }
});

for (const Processor of [WalkingProcessor, CrxWalkingProcessor]) {
    test(`T-CACHE-CONTENT-FAILURE: ${Processor.name} preserves failed items and dates, caches successes independently`, async () => {
        seed(contentKey(item), oldContent);
        storage.updateTimestamp(scanningRoot, staleTime.getTime());
        const before = snapshot(contentKey(item));
        const stamp = snapshot(scanningRoot + '/.updated');
        const processor = new Processor();
        async function run(paths: string[]) {
            const loaded: unknown[] = [];
            const errors: unknown[] = [];
            await processor.processItems(
                { root, list: paths },
                () => {},
                (_path, content) => void loaded.push(content),
                (_path, error) => void errors.push(error),
            );
            return { loaded, errors };
        }
        for (const failure of failures) {
            status = failure.status;
            body = failure.body;
            brokenConnection = 'brokenConnection' in failure;
            timeout = 'timeout' in failure;
            const result = await run([item, root + '/missing']);
            assert.equal(result.errors.length, 2, failure.name);
            assert.deepEqual(result.loaded, [], failure.name);
            assert.deepEqual(snapshot(contentKey(item)), before, failure.name);
            assert.deepEqual(snapshot(scanningRoot + '/.updated'), stamp, failure.name);
            const remembered = existsSync(storage.getName(contentKey(root + '/missing')));
            assert.equal(remembered, failure.name === '404', failure.name);
            if (remembered) {
                storage.remove(contentKey(root + '/missing'));
            }
        }
        brokenConnection = false;
        timeout = false;
        status = 200;
        body = newContent;
        seed(contentKey(root + '/denied'), oldContent);
        const denied = snapshot(contentKey(root + '/denied'));
        const mixed = await run([item, root + '/denied']);
        assert.deepEqual(mixed.loaded, [newContent], 'recovery downloads immediately despite another failed item');
        assert.equal(mixed.errors.length, 1);
        assert.deepEqual(snapshot(contentKey(root + '/denied')), denied);
        const recovered = snapshot(contentKey(item));
        assert.ok(recovered.mtime > before.mtime);
        status = 401;
        const count = requests;
        assert.deepEqual((await run([item])).loaded, [newContent], 'fresh successful item is reused');
        assert.equal(requests, count);
        assert.deepEqual(snapshot(contentKey(item)), recovered, 'cache hits do not refresh expiry');

        storage.set(contentKey(root + '/legacy'), { _error: 'old failure' });
        status = 200;
        assert.deepEqual((await run([root + '/legacy'])).loaded, [newContent], 'legacy negative entries retry');
    });
}

test('a fresh legacy root stamp cannot make an expired item fresh', async () => {
    seed(contentKey(item), oldContent);
    storage.updateTimestamp(scanningRoot);
    const stamp = snapshot(scanningRoot + '/.updated');
    status = 200;
    body = newContent;
    const loaded: unknown[] = [];
    await new WalkingProcessor().processItems(
        { root, list: [item] },
        () => {},
        (_path, content) => void loaded.push(content),
        (_path, error) => assert.fail(String(error)),
    );
    assert.deepEqual(loaded, [newContent]);
    assert.deepEqual(snapshot(scanningRoot + '/.updated'), stamp);
});

test('offline cache scans ignore age and never retry legacy errors over the network', async () => {
    seed(contentKey(item), oldContent);
    seed(contentKey(root + '/legacy'), { _error: 'old failure' });
    const before = snapshot(contentKey(item));
    const count = requests;
    const loaded: unknown[] = [];
    const errors: unknown[] = [];
    await new CacheProcessor().processItems(
        { root, list: [] },
        () => {},
        (_path, content) => void loaded.push(content),
        (_path, error) => void errors.push(error),
    );
    assert.ok(loaded.some((content) => JSON.stringify(content) === JSON.stringify(oldContent)));
    assert.deepEqual(errors, ['old failure']);
    assert.equal(requests, count);
    assert.deepEqual(snapshot(contentKey(item)), before);
});
