import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

// maxParallelNet caps item downloads, maxParallelDisk caps content-cache reads, independently of each other
const ws = createWorkspace();
const host = 'fixture.local';
const root = '/content/test';
const content = { 'jcr:primaryType': 'cq:PageContent' };
const cached = Array.from({ length: 12 }, (_, i) => `${root}/cached-${i}`);
const remote = Array.from({ length: 12 }, (_, i) => `${root}/remote-${i}`);
cached.forEach((item) => ws.putContent(host, item.slice(1), content));

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
await readUserData(
    ws.writeScript(
        'parallelism.mjs',
        `export const settings = ${JSON.stringify({
            url: `http://${host}`,
            path: root,
            storagePath: ws.dir,
            maxParallelNet: 2,
            maxParallelDisk: 5,
            cacheResourceContent: '1d',
        })};`,
    ),
);
const storage = (await load<typeof import('../src/storage.ts')>('storage')).instance();
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');

function tracker() {
    const state = { active: 0, max: 0 };
    const enter = async () => {
        state.max = Math.max(state.max, ++state.active);
        await sleep(20);
        state.active--;
    };
    return { state, enter };
}

async function run(list: string[], processor: InstanceType<typeof WalkingProcessor>) {
    const errors: unknown[] = [];
    let loaded = 0;
    await processor.processItems(
        { root, list },
        () => {},
        () => void loaded++,
        (_path, error) => void errors.push(error),
    );
    assert.deepEqual(errors, []);
    assert.equal(loaded, list.length);
}

test('downloads are limited by maxParallelNet', async () => {
    const downloads = tracker();
    const processor = new WalkingProcessor();
    processor.download = async () => {
        await downloads.enter();
        return content;
    };
    await run(remote, processor);
    assert.equal(downloads.state.max, 2);
});

test('content-cache reads are limited by maxParallelDisk, not by maxParallelNet', async () => {
    const reads = tracker();
    const getAsync = storage.getAsync.bind(storage);
    storage.getAsync = async (key, span) => {
        await reads.enter();
        return getAsync(key, span);
    };
    const processor = new WalkingProcessor();
    processor.download = async () => {
        throw new Error('cached items are not downloaded');
    };
    await run(cached, processor);
    assert.equal(reads.state.max, 5);
});
