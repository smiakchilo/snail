import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// KI-09: the cache stores the raw download; the preprocessor runs on every read, with identical error handling
const ws = createWorkspace();
const scriptUrl = ws.writeScript(
    'preprocessor.mjs',
    `export const settings = {
    url: 'http://fixture.local', path: '/content/test',
    storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 1, format: 'csv', cacheResourceContent: '1d',
};`,
);

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const { Processor } = await load<typeof import('../src/processor/processor.ts')>('processor/processor');
const user = await readUserData(scriptUrl);
assert.ok(user);

const raw = { 'jcr:primaryType': 'cq:PageContent', title: 'raw' };
let downloads = 0;
class FixtureProcessor extends Processor {
    override async download(): Promise<unknown> {
        downloads++;
        return { ...raw };
    }
}

const cacheOptions = { enabled: true, root: 'cache/fixture.local' };
const cachedFile = (item: string) => join(ws.dir, cacheOptions.root, item, 'content.json');

async function run(item: string) {
    const loaded: unknown[] = [];
    const errors: string[] = [];
    await new FixtureProcessor().processItem(
        item,
        cacheOptions,
        () => {},
        (_path, content) => void loaded.push(content),
        (_path, error) => void errors.push(String(error)),
    );
    return { loaded, errors };
}

test('T-PROC-PREPROCESSOR-IDEMPOTENCE: the cache holds the raw download, the preprocessor runs on every read', async () => {
    user.settings.preprocessor = async (_path, content) => ({ ...content, title: content['title'] + '+' });
    const first = await run('/content/test/a');
    assert.deepEqual(first.loaded, [{ ...raw, title: 'raw+' }]);
    assert.deepEqual(JSON.parse(readFileSync(cachedFile('/content/test/a'), 'utf8')), raw);

    const second = await run('/content/test/a');
    assert.deepEqual(second.loaded, [{ ...raw, title: 'raw+' }], 'not applied twice');
    assert.equal(downloads, 1, 'second run is served from the cache');
});

for (const [name, preprocessor] of [
    ['sets _error', async (_path: string, content: Record<string, unknown>) => ({ ...content, _error: 'bad content' })],
    [
        'throws',
        async () => {
            throw new Error('bad content');
        },
    ],
] as const) {
    test(`T-PROC-PREPROCESSOR-THROWS: a preprocessor that ${name} skips the item and reports it once, on both paths`, async () => {
        const item = `/content/test/${name.replace(/\W/g, '')}`;
        user.settings.preprocessor = preprocessor as never;
        const first = await run(item);
        assert.deepEqual(first.loaded, [], 'download path: not visited');
        assert.equal(first.errors.length, 1);
        assert.match(first.errors[0] as string, /bad content/);
        assert.deepEqual(JSON.parse(readFileSync(cachedFile(item), 'utf8')), raw, 'the cache is not poisoned');

        const second = await run(item);
        assert.deepEqual(second.loaded, [], 'cache path: not visited');
        assert.equal(second.errors.length, 1);
        assert.match(second.errors[0] as string, /bad content/);

        user.settings.preprocessor = async (_path, content) => content;
        assert.equal((await run(item)).loaded.length, 1, 'a fixed preprocessor works on the same cache');
    });
}
