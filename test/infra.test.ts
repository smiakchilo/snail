import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

const ws = createWorkspace();
const settingsUrl = ws.writeScript(
    'settings.mjs',
    `export const settings = { url: 'http://fixture.local', path: '/content/x', storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 2 };`,
);

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const user = await readUserData(settingsUrl);
assert.ok(user);
const storage = await load<typeof import('../src/storage.ts')>('storage');
const { isNewerThan, Timer } = await load<typeof import('../src/time.ts')>('time');
const { TaskQueue } = await load<typeof import('../src/task.ts')>('task');
const utils = await load<typeof import('../src/utils.ts')>('utils');

test('isNewerThan span grammar', () => {
    const ago = (ms: number) => Date.now() - ms;
    assert.equal(isNewerThan(ago(1000), '5s'), true);
    assert.equal(isNewerThan(ago(10_000), '5sec'), false);
    assert.equal(isNewerThan(ago(1000), '2min'), true);
    assert.equal(isNewerThan(ago(2 * 3_600_000), '1h'), false);
    assert.equal(isNewerThan(ago(2 * 3_600_000), '1d'), true);
    assert.equal(isNewerThan(ago(100), 500), true);
    assert.equal(isNewerThan(ago(1000), '500ms'), false);
    assert.equal(isNewerThan(ago(10 ** 9), true), true);
    assert.equal(isNewerThan(null, true), false);
    assert.equal(isNewerThan(ago(1), 'garbage'), false);
});

test('Timer formats elapsed time', () => {
    assert.match(new Timer().elapsed(), /^\d+\.\d sec$/);
    assert.match(new Timer().rate(5), /^\d+\.\d p\/s$/);
});

test('TaskQueue honours the concurrency limit and signals completion', async () => {
    const queue = new TaskQueue(2);
    let active = 0;
    let peak = 0;
    for (let i = 0; i < 6; i++) {
        queue.submit(async () => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 5));
            active--;
        });
    }
    await queue.completed();
    assert.equal(peak, 2);
    assert.equal(active, 0);
});

test('TaskQueue.retrieve resolves with the task result', async () => {
    const queue = new TaskQueue(1);
    assert.equal(await queue.retrieve(async () => 42), 42);
});

test('TaskQueue reports rejected tasks after draining the queue', async () => {
    const queue = new TaskQueue(1);
    const seen: string[] = [];
    queue.submit(async () => {
        throw new Error('task failed');
    });
    queue.submit(async () => {
        seen.push('next');
    });
    await assert.rejects(queue.completed(), /task failed/);
    assert.deepEqual(seen, ['next']);
});

test('TaskQueue.retrieve rejects when its task fails', async () => {
    const queue = new TaskQueue(1);
    await assert.rejects(
        queue.retrieve(async () => {
            throw new Error('retrieve failed');
        }),
        /retrieve failed/,
    );
    await queue.completed();
});

test('TaskQueue resolves multiple completion waiters', async () => {
    let completions = 0;
    const queue = new TaskQueue(1, () => {
        completions++;
    });
    queue.submit(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await Promise.all([queue.completed(), queue.completed()]);
    assert.equal(completions, 1);
});

test('utils', () => {
    assert.equal(utils.isString('a'), true);
    assert.equal(utils.isString(1), false);
    assert.ok(utils.isObject({}));
    assert.ok(!utils.isObject([]));
    assert.ok(!utils.isObject(null));
    assert.equal(utils.isNonNegativeNumber(0), true);
    assert.equal(utils.isNonNegativeNumber(-1), false);
    assert.equal(
        utils.getFunctionName(function foo() {}),
        'foo',
    );
    assert.equal(
        utils.getFunctionName(() => 1),
        'anonymous',
    );
    assert.equal(utils.truncate('a  b\n c', 100), 'a b c');
    assert.equal(utils.truncate('abcdefghij', 8), 'abcde...');
    assert.equal(utils.truncate('abcdefghijkl', 8, 'middle').includes('...'), true);
    assert.equal(utils.randomString(12).length, 12);
});

test('storage: set/get round-trips JSON and strings; keys are escaped', () => {
    const s = storage.instance();
    assert.equal(s.dir, ws.dir);
    s.set('a/b/c.json', { x: 1 });
    assert.deepEqual(s.get('a/b/c.json'), { x: 1 });
    s.set('plain.txt', 'hello');
    assert.equal(s.get('plain.txt'), 'hello');
    assert.equal(s.get('missing'), null);
    assert.equal(s.getName('a b/c?d'), join(ws.dir, 'a-b/c-d'));
});

test('storage: stale values are hidden by a span, fresh ones are returned', () => {
    const s = storage.instance();
    s.set('ttl.json', { v: 1 });
    assert.deepEqual(s.get('ttl.json', '1h'), { v: 1 });
    const old = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(s.getName('ttl.json'), old, old);
    assert.equal(s.get('ttl.json', '1h'), null);
    assert.deepEqual(s.get('ttl.json'), { v: 1 });
});

test('storage: getAsync reads like get and treats missing, stale and directory keys as absent', async () => {
    const s = storage.instance();
    s.set('async/item/content.json', { v: 1 });
    s.set('async/plain.txt', 'hello');
    assert.deepEqual(await s.getAsync('async/item/content.json', '1h'), { v: 1 });
    assert.equal(await s.getAsync('async/plain.txt'), 'hello');
    assert.equal(await s.getAsync('async/missing.json'), null);
    assert.equal(await s.getAsync('async/item'), null);
    const old = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(s.getName('async/item/content.json'), old, old);
    assert.equal(await s.getAsync('async/item/content.json', '1h'), null);
    assert.deepEqual(await s.getAsync('async/item/content.json'), { v: 1 });
});

test('storage: directory timestamps via updateTimestamp; removal deletes the subtree', async () => {
    const s = storage.instance();
    s.set('tree/leaf/content.json', { a: 1 });
    assert.equal(s.getTimestamp('tree/leaf'), null);
    s.updateTimestamp('tree/leaf', 12345);
    assert.equal(s.getTimestamp('tree/leaf'), 12345);
    await s.removeAsync('tree/leaf');
    assert.equal(existsSync(s.getName('tree/leaf')), false);
    s.set('sync/leaf/f.json', 1);
    s.remove('sync/leaf');
    assert.equal(existsSync(s.getName('sync/leaf')), false);
    assert.equal(readFileSync(join(ws.dir, 'plain.txt'), 'utf8'), 'hello');
});

test('removal prunes the empty parent directories, never a non-empty one or the storage root', async () => {
    const s = storage.instance();
    s.set('prune/a/b/leaf/content.json', {});
    s.set('prune/a/keep.json', {});
    await s.removeAsync('prune/a/b/leaf');
    assert.equal(existsSync(s.getName('prune/a/b')), false);
    assert.equal(existsSync(s.getName('prune/a/keep.json')), true);

    s.set('prune-sync/x/y/content.json', {});
    s.remove('prune-sync/x/y');
    assert.equal(existsSync(s.getName('prune-sync')), false);
    assert.equal(existsSync(s.dir), true);
});

test('a key that leaves the storage folder is rejected and nothing is read or written outside', async () => {
    const s = storage.instance();
    const outside = join(ws.dir, '..', 'ki28-outside');
    for (const key of ['../ki28-outside/x.json', 'cache/host/content/../../../../ki28-outside/x.json', 'a/..', '..']) {
        assert.throws(() => s.getName(key), /outside the storage folder|storage folder itself/, key);
        assert.throws(() => s.set(key, { v: 1 }), /storage folder/, key);
        assert.throws(() => s.get(key), /storage folder/, key);
        await assert.rejects(s.getAsync(key), /storage folder/, key);
        assert.throws(() => s.remove(key), /storage folder/, key);
        await assert.rejects(s.removeAsync(key), /storage folder/, key);
    }
    assert.equal(existsSync(outside), false);

    // Dots inside a name, and `..` that stays inside, are fine
    assert.equal(s.getName('inside/../kept/a..b/..c.json'), join(ws.dir, 'kept', 'a..b', '..c.json'));
});

test('readUserData: missing file url fails softly', async () => {
    const result = await readUserData('file:///definitely/not/here.mjs');
    assert.equal(result, undefined);
});
