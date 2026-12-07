import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load, useFileCache } from './helpers.ts';

await useFileCache();

// Item paths of an offline scan come from the directory layout, not from text matching
const ws = createWorkspace();
const host = 'fixture.local';
const root = '/content/test';
const content = { 'jcr:primaryType': 'cq:PageContent' };
// The AEM path contains the text of the cache root
ws.putContent(host, 'content/test/cache/fixture.local/p', content);
ws.putContent(host, 'content/test/plain', content);
// A leftover whose name only ends with `content.json` is not an item
const stray = join(ws.dir, 'cache', host, 'content/test/stray');
mkdirSync(stray, { recursive: true });
writeFileSync(join(stray, 'old-content.json'), JSON.stringify(content));

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const user = await readUserData(
    ws.writeScript(
        'settings.mjs',
        `export const settings = ${JSON.stringify({ url: `http://${host}`, path: root, storagePath: ws.dir, maxParallel: 2, cacheResourceContent: '1d' })};`,
    ),
);
assert.ok(user);
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
const { WalkingProcessor } =
    await load<typeof import('../src/processor/processor-walk.ts')>('processor/processor-walk');

test('an item path that leaves the storage folder is reported as an error, never cached or downloaded', async () => {
    const processor = new WalkingProcessor();
    let downloads = 0;
    processor.download = async () => {
        downloads++;
        return { 'jcr:primaryType': 'cq:PageContent' };
    };
    const hostile = '/content/test/../../../../../../ki28-outside';
    const loaded: string[] = [];
    const errors: string[] = [];
    await processor.processItems(
        { root, list: [hostile, '/content/test/plain'] },
        () => {},
        (path) => void loaded.push(path),
        (path, error) => void errors.push(`${path}: ${String(error)}`),
    );
    assert.equal(downloads, 0);
    assert.deepEqual(loaded, ['/content/test/plain']);
    assert.equal(errors.length, 1);
    assert.match(errors[0] as string, /storage folder/);
    assert.equal(existsSync(join(ws.dir, '..', 'ki28-outside')), false);
});

test('a cache scan lists the directories holding exactly content.json, whatever the path contains', async () => {
    const loaded: string[] = [];
    const errors: unknown[] = [];
    await new CacheProcessor().processItems(
        { root, list: [] },
        () => {},
        (path) => void loaded.push(path),
        (_path, error) => void errors.push(error),
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(loaded.sort(), ['/content/test/cache/fixture.local/p', '/content/test/plain']);
});
