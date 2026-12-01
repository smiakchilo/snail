import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createWorkspace, load } from './helpers.ts';

const ws = createWorkspace();
const host = 'fixture.local';
const root = '/content/test';
for (const name of ['a', 'b', 'b/x', 'b/x/y', 'c', 'd', 'e', 'f']) {
    ws.putContent(host, 'content/test/' + name, { 'jcr:primaryType': 'cq:PageContent', name });
}
const maxParallel = 3;

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const user = await readUserData(
    ws.writeScript(
        'parallel.mjs',
        `export const settings = ${JSON.stringify({
            url: `http://${host}`,
            path: root,
            storagePath: ws.dir,
            maxParallel,
            cacheResourceContent: '1d',
        })};`,
    ),
);
assert.ok(user);
const storage = (await load<typeof import('../src/storage.ts')>('storage')).instance();
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');

// Each read is slower than the next one, so items finish reading in reverse order of starting
let reads = 0;
let active = 0;
let maxActive = 0;
const getAsync = storage.getAsync.bind(storage);
storage.getAsync = async (key, span) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await sleep(Math.max(1, 40 - 5 * reads++));
    try {
        return await getAsync(key, span);
    } finally {
        active--;
    }
};

async function run(processor: InstanceType<typeof CacheProcessor | typeof WalkingProcessor>, list: string[]) {
    reads = 0;
    maxActive = 0;
    const loaded: string[] = [];
    const errors: unknown[] = [];
    await processor.processItems(
        { root, list },
        () => {},
        (path) => void loaded.push(path),
        (_path, error) => void errors.push(error),
    );
    return { loaded, errors };
}

// The order of the former sequential walk: entries in `readdir` order, depth-first
function directoryOrder(dir: string, path: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
        if (statSync(join(dir, entry)).isDirectory()) {
            return directoryOrder(join(dir, entry), path + '/' + entry);
        }
        return entry === 'content.json' ? [path] : [];
    });
}

test('T-CACHE-READ-ORDER: a cache scan reads ahead in parallel but hands items over in directory order', async () => {
    const { loaded, errors } = await run(new CacheProcessor(), []);
    assert.deepEqual(errors, []);
    assert.deepEqual(loaded, directoryOrder(join(ws.dir, 'cache', host, root), root));
    assert.ok(maxActive > 1, `reads overlapped (${maxActive})`);
    assert.ok(maxActive <= maxParallel + 1, `read-ahead is bounded (${maxActive})`);
});

test('T-CACHE-READ-PARALLEL: an online run reads cached items in parallel without downloading', async () => {
    const list = ['a', 'b', 'b/x', 'c', 'd', 'e', 'f'].map((name) => root + '/' + name);
    const { loaded, errors } = await run(new WalkingProcessor(), list);
    assert.deepEqual(errors, []);
    assert.deepEqual([...loaded].sort(), [...list].sort());
    assert.ok(maxActive > 1, `reads overlapped (${maxActive})`);
});
