import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, mock, test } from 'node:test';
import { createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

// An item that the server answers with 404 is remembered for the content lifetime; other failures are retried
const ws = createWorkspace();
const root = '/content/test';
let statusOf: (path: string) => number = () => 404;
let requests: string[] = [];
const server = createServer((req, res) => {
    const path = (req.url ?? '').replace('/_jcr_content.-1.json', '');
    requests.push(path);
    const status = statusOf(path);
    res.statusCode = status;
    res.end(status === 200 ? JSON.stringify({ 'jcr:primaryType': 'cq:PageContent', title: 'now here' }) : '');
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
        'settings.mjs',
        `export const settings = ${JSON.stringify({ url, path: root, storagePath: ws.dir, maxParallel: 2, cacheResourceContent: '1d' })};`,
    ),
);
assert.ok(user);
const net = await load<typeof import('../src/net.ts')>('net');
net.requestPolicy.retries = 0;
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');

async function run(Processor: typeof WalkingProcessor | typeof CacheProcessor, list: string[]) {
    requests = [];
    const loaded: string[] = [];
    const errors: string[] = [];
    await new Processor().processItems(
        { root, list },
        () => {},
        (path) => void loaded.push(path),
        (path, error) => void errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`),
    );
    return { loaded, errors, requests };
}

const gone = root + '/gone';
const broken = root + '/broken';

test('a 404 is requested once and then reported from the cache, with the same message', async () => {
    statusOf = () => 404;
    const first = await run(WalkingProcessor, [gone]);
    assert.deepEqual(first.requests, [gone]);
    assert.deepEqual(first.errors, [`${gone}: Error fetching from ${gone}: Response status 404`]);

    const second = await run(WalkingProcessor, [gone]);
    assert.deepEqual(second.requests, [], 'no request: the failure is remembered');
    assert.deepEqual(second.errors, first.errors);
});

test('other failures are requested again on every run', async () => {
    statusOf = () => 503;
    assert.equal((await run(WalkingProcessor, [broken])).errors.length, 1);
    const again = await run(WalkingProcessor, [broken]);
    assert.deepEqual(again.requests, [broken]);
    assert.equal(again.errors.length, 1);
});

test('an offline scan reports a remembered 404 without any request', async () => {
    const result = await run(CacheProcessor, []);
    assert.deepEqual(result.requests, []);
    assert.deepEqual(result.errors, [`${gone}: Error fetching from ${gone}: Response status 404`]);
});

test('an expired 404 is asked again, and content that appeared replaces the record', async () => {
    statusOf = () => 200;
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
        mock.timers.tick(2 * 24 * 3600 * 1000);
        const result = await run(WalkingProcessor, [gone]);
        assert.deepEqual(result.requests, [gone]);
        assert.deepEqual(result.loaded, [gone]);
        assert.deepEqual(result.errors, []);
    } finally {
        mock.timers.reset();
    }
    // The file was written now, so on the real clock it is fresh
    assert.deepEqual((await run(WalkingProcessor, [gone])).requests, [], 'the new content is cached');
});
