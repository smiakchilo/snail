import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import type { Span } from '../src/types.ts';
import { cacheHost, createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

const requests: string[] = [];
const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    res.end(JSON.stringify({ 'jcr:primaryType': 'cq:PageContent' }));
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

const ws = createWorkspace();
const root = '/content/site';
const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const user = await readUserData(
    ws.writeScript(
        'exclude.mjs',
        `export const settings = ${JSON.stringify({
            url,
            path: root,
            storagePath: ws.dir,
            maxParallel: 2,
            cacheResourceList: true,
        })};`,
    ),
);
assert.ok(user);
const { Lister } = await load<typeof import('../src/lister/lister.ts')>('lister/lister');
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
const storage = (await load<typeof import('../src/storage.ts')>('storage')).instance();

const items = [
    root + '/foo',
    root + '/foo/child',
    root + '/other/foo',
    root + '/other/foo/child',
    root + '/bar1',
    root + '/bar2',
    root + '/keep',
];

class FixtureLister extends Lister {
    override async prepareList(): Promise<string[]> {
        return items;
    }
}

async function run(processor: InstanceType<typeof WalkingProcessor | typeof CacheProcessor>, list: string[]) {
    const started: string[] = [];
    const loaded: string[] = [];
    const errors: unknown[] = [];
    await processor.processItems(
        { root, list },
        (item) => void started.push(item),
        (item) => void loaded.push(item),
        (_item, error) => void errors.push(error),
    );
    assert.deepEqual(errors, []);
    return { started: started.sort(), loaded: loaded.sort() };
}

test('exclusion matches items, not their children, and leaves the cached list reusable', async () => {
    user.settings.excludePath = '**/foo';
    const listing = await new FixtureLister().getListing(true);
    assert.deepEqual(listing[root], items);
    requests.length = 0;
    const result = await run(new WalkingProcessor(), listing[root] ?? []);
    const expected = items.filter((item) => !item.endsWith('/foo')).sort();
    assert.deepEqual(result.started, expected);
    assert.deepEqual(result.loaded, expected);
    assert.equal(requests.length, expected.length);
    assert.ok(requests.every((request) => !request.includes('/foo/_jcr_content')));

    user.settings.excludePath = root + '/keep';
    const cached = await new FixtureLister().getListing(false);
    assert.deepEqual(cached[root], items);
    requests.length = 0;
    assert.deepEqual(
        (await run(new WalkingProcessor(), cached[root] ?? [])).loaded,
        items.filter((p) => p !== root + '/keep').sort(),
    );
    assert.ok(requests.some((request) => request.includes('/foo/_jcr_content')));
});

test('array patterns exclude subtree roots and descendants and support glob syntax', async () => {
    user.settings.excludePath = ['**/foo/**', root + '/bar?', root + '/missing'];
    requests.length = 0;
    const result = await run(new WalkingProcessor(), items);
    assert.deepEqual(result.loaded, [root + '/keep']);
    assert.deepEqual(result.started, [root + '/keep']);
    assert.deepEqual(requests, [root + '/keep/_jcr_content.-1.json']);
});

test('single-segment, character-class and brace globs match complete paths', async () => {
    user.settings.excludePath = [root + '/*/foo', root + '/bar[12]', root + '/{foo,keep}'];
    const result = await run(new WalkingProcessor(), items);
    assert.deepEqual(result.loaded, [root + '/foo/child', root + '/other/foo/child']);
});

test('without exclusions all items are processed', async () => {
    delete user.settings.excludePath;
    assert.deepEqual((await run(new WalkingProcessor(), items)).loaded, [...items].sort());
});

test('cache-only scans do not read excluded content but retain non-excluded descendants', async (t) => {
    for (const item of items) {
        ws.putContent(cacheHost(url), item, { 'jcr:primaryType': 'cq:PageContent' });
    }
    const reads: string[] = [];
    const getAsync = storage.getAsync.bind(storage);
    t.mock.method(storage, 'getAsync', async (key: string, span?: Span | false) => {
        reads.push(key);
        return getAsync(key, span);
    });
    user.settings.excludePath = '**/foo';
    const result = await run(new CacheProcessor(), []);
    const expected = items.filter((item) => !item.endsWith('/foo')).sort();
    assert.deepEqual(result.loaded, expected);
    assert.equal(reads.length, expected.length);
    assert.ok(reads.every((key) => !key.endsWith('/foo/content.json')));
    reads.length = 0;
    user.settings.excludePath = '**/foo/**';
    const subtree = await run(new CacheProcessor(), []);
    assert.deepEqual(subtree.loaded, [root + '/bar1', root + '/bar2', root + '/keep']);
    assert.equal(reads.length, 3);
});
