import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// KI-36: item paths of an offline scan come from the directory layout, not from text matching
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
        `export const settings = ${JSON.stringify({ url: `http://${host}`, path: root, storagePath: ws.dir, maxParallel: 2 })};`,
    ),
);
assert.ok(user);
const { CacheProcessor } =
    await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');

test('KI-36: a cache scan lists the directories holding exactly content.json, whatever the path contains', async () => {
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
