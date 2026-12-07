import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

// Items that are not cached wait for their download (and a possible first sign-in) without holding a slot that the
// cached items need
const ws = createWorkspace();
const host = 'fixture.local';
const root = '/content/test';
const missing = ['m0', 'm1', 'm2', 'm3'].map((name) => `${root}/${name}`);
const cached = Array.from({ length: 12 }, (_, i) => `${root}/c${i}`);
for (const item of cached) {
    ws.putContent(host, item.slice(1), { 'jcr:primaryType': 'cq:PageContent' });
}

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const { Processor } = await load<typeof import('../src/processor/processor.ts')>('processor/processor');
const user = await readUserData(
    ws.writeScript(
        'settings.mjs',
        `export const settings = ${JSON.stringify({ url: `http://${host}`, path: root, storagePath: ws.dir, maxParallel: 2, cacheResourceContent: '1d' })};`,
    ),
);
assert.ok(user);

let release: () => void = () => {};
const gate = new Promise<void>((resolve) => (release = resolve));
class GatedProcessor extends Processor {
    override async download(): Promise<unknown> {
        await gate;
        return { 'jcr:primaryType': 'cq:PageContent' };
    }
}

test('cached items are visited while earlier uncached items still wait for their download', async () => {
    const started: string[] = [];
    const loaded: string[] = [];
    const errors: unknown[] = [];
    const scan = new GatedProcessor().processItems(
        { root, list: [...missing, ...cached] },
        (path) => void started.push(path),
        (path) => void loaded.push(path),
        (_path, error) => void errors.push(error),
    );
    // Both slots would be held by the first uncached items, and the cached ones could not start, without the queue
    for (let waited = 0; loaded.length < cached.length && waited < 2000; waited += 10) {
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual([...loaded].sort(), [...cached].sort());
    release();
    await scan;
    assert.deepEqual(errors, []);
    assert.deepEqual([...loaded].sort(), [...cached, ...missing].sort());
    assert.equal(started.length, cached.length + missing.length, 'every item is reported once');
});

test('while only downloads are pending, the progress line says so and keeps counting', async () => {
    // The first test has stored its downloads, so these items are new
    const uncached = missing.map((item) => item + '-again');
    let open: () => void = () => {};
    const wait = new Promise<void>((resolve) => (open = resolve));
    class SlowProcessor extends Processor {
        override async download(): Promise<unknown> {
            await wait;
            return { 'jcr:primaryType': 'cq:PageContent' };
        }
    }
    const written: string[] = [];
    const write = process.stdout.write;
    // Console text is captured; the test runner's own binary reports pass through
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
        typeof chunk === 'string'
            ? (written.push(chunk), true)
            : (write as (...args: unknown[]) => boolean).call(
                  process.stdout,
                  chunk,
                  ...rest,
              )) as typeof process.stdout.write;
    try {
        const scan = new SlowProcessor().process({ [root]: [...cached.slice(0, 3), ...uncached] });
        await new Promise((resolve) => setTimeout(resolve, 1200));
        open();
        await scan;
    } finally {
        process.stdout.write = write;
    }
    const lines = written.filter((text) => /Scanning \(/.test(text) && /downloading 4 uncached/.test(text));
    assert.ok(lines.length >= 2, `the waiting line is shown repeatedly (${lines.length})`);
});

test('a scan of cached items lets timers and I/O run while it works', async () => {
    // Every read resolves at once and every item costs some CPU, like a database cache: promise callbacks alone
    // would keep the whole scan inside one turn of the event loop
    class InstantProcessor extends Processor {
        protected override async readCached(): Promise<unknown> {
            for (const end = performance.now() + 1; performance.now() < end;) {
                // Spends a millisecond
            }
            return { 'jcr:primaryType': 'cq:PageContent' };
        }
    }
    const items = Array.from({ length: 120 }, (_, i) => `${root}/instant${i}`);
    let loaded = 0;
    let loadedWhenTimerFired = -1;
    const timer = setTimeout(() => (loadedWhenTimerFired = loaded), 20);
    await new InstantProcessor().processItems(
        { root, list: items },
        () => {},
        () => void loaded++,
        () => {},
    );
    clearTimeout(timer);
    assert.equal(loaded, items.length);
    assert.ok(
        loadedWhenTimerFired >= 0 && loadedWhenTimerFired < items.length,
        `the timer fired during the scan (after ${loadedWhenTimerFired} of ${items.length} items)`,
    );
});
