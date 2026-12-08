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
    const path = (req.url ?? '')
        .replace('/_jcr_content.-1.json', '')
        .replace('/crx/server/crx.default/jcr%3aroot', '')
        .replace('/jcr%3Acontent.-1.json', '');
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
const { CrxWalkingProcessor } =
    await load<typeof import('../src/processor/processor-crx.ts')>('processor/processor-crx');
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

test('a 404 is requested once and then reported from the cache without another request', async () => {
    statusOf = () => 404;
    const first = await run(WalkingProcessor, [gone]);
    assert.deepEqual(first.requests, [gone]);
    assert.deepEqual(first.errors, [`${gone}: Error fetching from ${gone}: Response status 404`]);

    const second = await run(WalkingProcessor, [gone]);
    assert.deepEqual(second.requests, [], 'no request: the failure is remembered');
    assert.deepEqual(second.errors, first.errors);
});

test('remembered 404s are warnings while other cached errors remain errors', async (t) => {
    const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
    const warnings = t.mock.method(ConsoleAppender.prototype, 'warn', () => {});
    const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
    const { contentCache } = await load<typeof import('../src/cache/cache.ts')>('cache/cache');
    contentCache().writeItem(root + '/legacy', { _error: 'invalid cached content' });

    requests = [];
    await new CacheProcessor().process({ [root]: [] });
    assert.deepEqual(requests, []);
    assert.deepEqual(
        warnings.mock.calls.map((call) => call.arguments),
        [[`Error processing ${gone}: Error fetching from ${gone}: Response status 404`]],
    );
    assert.deepEqual(
        errors.mock.calls.map((call) => call.arguments),
        [[`Error processing ${root}/legacy: invalid cached content`]],
    );
});

for (const Processor of [WalkingProcessor, CrxWalkingProcessor]) {
    test(`${Processor.name} warns for a fresh 404 and the same cached 404`, async (t) => {
        const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
        const warnings = t.mock.method(ConsoleAppender.prototype, 'warn', () => {});
        const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
        const path = root + '/' + Processor.name;
        const message = `Error processing ${path}: Error fetching from ${path}: Response status 404`;
        statusOf = () => 404;
        requests = [];
        await new Processor().process({ [root]: [path] });
        assert.deepEqual(requests, [path]);
        assert.deepEqual(
            warnings.mock.calls.map((call) => call.arguments),
            [[message]],
        );
        assert.equal(errors.mock.callCount(), 0);

        requests = [];
        await new Processor().process({ [root]: [path] });
        assert.deepEqual(requests, []);
        assert.deepEqual(
            warnings.mock.calls.map((call) => call.arguments),
            [[message], [message]],
        );
        assert.equal(errors.mock.callCount(), 0);

        statusOf = () => 503;
        const unavailable = path + '-unavailable';
        await new Processor().process({ [root]: [unavailable] });
        assert.deepEqual(
            errors.mock.calls.map((call) => call.arguments),
            [[`Error processing ${unavailable}: Error fetching from ${unavailable}: Response status 503`]],
        );
        assert.equal(warnings.mock.callCount(), 2);
    });
}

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
    assert.ok(result.errors.includes(`${gone}: Error fetching from ${gone}: Response status 404`));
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
