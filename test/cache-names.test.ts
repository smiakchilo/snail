import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

// Cache folders: names that differ only in characters the folder name cannot spell must not share a folder, and an
// offline scan must report the real path
const ws = createWorkspace();
const host = 'fixture.local';
const root = '/content/names';
const { readUserData } = await load<typeof import('../src/user.ts')>('user');
await readUserData(
    ws.writeScript(
        'settings.mjs',
        `export const settings = ${JSON.stringify({ url: `http://${host}`, path: root, storagePath: ws.dir, maxParallel: 2, cacheResourceContent: '1d' })};`,
    ),
);
const storage = await load<typeof import('../src/cache/file-cache.ts')>('cache/file-cache');
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');

const colliding = [
    `${root}/my file.png`,
    `${root}/my:file.png`,
    `${root}/my-file.png`,
    `${root}/logo@2x.png`,
    `${root}/logo-2x.png`,
    `${root}/Фото.jpg`,
    `${root}/Лого.jpg`,
    `${root}/my folder/a.png`,
    `${root}/my-folder/a.png`,
];

test('names that the folder name cannot spell get distinct folders, other names are unchanged', () => {
    const keys = colliding.map((path) => storage.itemKey(path));
    assert.equal(new Set(keys).size, colliding.length);
    assert.equal(storage.itemKey(`${root}/my-file.png`), `${root}/my-file.png`);
    assert.match(storage.itemKey(`${root}/my file.png`), /^\/content\/names\/my-file\.png~[0-9a-f]{8}$/);
    assert.equal(storage.itemKey(`${root}/my file.png`), storage.itemKey(`${root}/my file.png`));
    for (const key of keys) {
        assert.doesNotMatch(key, /[^A-Za-z0-9\-_./~]/);
    }
});

test('a server folder includes the port, so servers that differ only by port do not share it', () => {
    assert.equal(storage.cacheRoot('http://localhost:4502'), 'cache/localhost_4502');
    assert.notEqual(storage.cacheRoot('http://localhost:4502'), storage.cacheRoot('http://localhost:4503'));
    assert.equal(storage.cacheRoot('https://author.example.com/'), 'cache/author.example.com');
});

test('colliding names keep their own content and an offline scan reports their real paths', async () => {
    const downloaded = new WalkingProcessor();
    downloaded.download = async (path) => ({ 'jcr:primaryType': 'cq:PageContent', 'jcr:title': path });
    const onlineLoaded = new Map<string, unknown>();
    const errors: unknown[] = [];
    const noErrors = () => assert.equal(errors.length, 0, errors.map(String).join('; '));
    await downloaded.processItems(
        { root, list: colliding },
        () => {},
        (path, item) => void onlineLoaded.set(path, item['jcr:title']),
        (_path, error) => void errors.push(error),
    );
    noErrors();
    assert.equal(onlineLoaded.size, colliding.length);

    // Every item is now cached: reading them again must give each its own content, without a download
    const cached = new WalkingProcessor();
    cached.download = async () => {
        throw new Error('not expected: the items are cached');
    };
    const reread = new Map<string, unknown>();
    await cached.processItems(
        { root, list: colliding },
        () => {},
        (path, item) => void reread.set(path, item['jcr:title']),
        (_path, error) => void errors.push(error),
    );
    noErrors();
    for (const path of colliding) {
        assert.equal(reread.get(path), path);
    }

    const offline = new Map<string, unknown>();
    await new CacheProcessor().processItems(
        { root, list: [] },
        () => {},
        (path, item) => void offline.set(path, item['jcr:title']),
        (_path, error) => void errors.push(error),
    );
    noErrors();
    assert.deepEqual([...offline.keys()].sort(), [...colliding].sort());
    for (const path of colliding) {
        assert.equal(offline.get(path), path);
    }
});

test('an offline scan keeps the folder path for old cache entries and ignores a real path that disagrees', async () => {
    const legacy = join(ws.dir, 'cache', host, 'content/legacy/old-style');
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, 'content.json'), JSON.stringify({ 'jcr:primaryType': 'cq:PageContent' }));
    const forged = join(ws.dir, 'cache', host, 'content/legacy/forged');
    mkdirSync(forged, { recursive: true });
    writeFileSync(join(forged, 'content.json'), JSON.stringify({ 'jcr:primaryType': 'cq:PageContent' }));
    writeFileSync(join(forged, storage.ITEM_PATH_FILE), '/content/elsewhere/other');

    const loaded: string[] = [];
    await new CacheProcessor().processItems(
        { root: '/content/legacy', list: [] },
        () => {},
        (path) => void loaded.push(path),
        () => {},
    );
    assert.deepEqual(loaded.sort(), ['/content/legacy/forged', '/content/legacy/old-style']);
});
