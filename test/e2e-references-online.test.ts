import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// An online scan switches the graph on at the first reference query: earlier items are re-read from the content
// cache, and without the cache the scan stops
const ws = createWorkspace();
const content: Record<string, unknown> = {
    '/content/test/a': { 'jcr:primaryType': 'cq:PageContent', link: '/content/test/c' },
    '/content/test/b': { 'jcr:primaryType': 'cq:PageContent', link: '/content/test/c' },
    '/content/test/c': { 'jcr:primaryType': 'cq:PageContent' },
};
const listing = { '/content/test': Object.keys(content) };

const scriptUrl = ws.writeScript(
    'fixture.mjs',
    `
export const settings = {
    url: 'http://fixture.local',
    path: '/content/test',
    storagePath: ${JSON.stringify(ws.dir)},
    maxParallel: 1,
};
`,
);

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const { Processor } = await load<typeof import('../src/processor/processor.ts')>('processor/processor');
const user = await readUserData(scriptUrl);
assert.ok(user);

const downloaded: string[] = [];
class FixtureProcessor extends Processor {
    override async download(path: string): Promise<unknown> {
        downloaded.push(path);
        return structuredClone(content[path]);
    }
}

type Page = { getPath(): string; findReferrers(): Promise<Array<{ getPath(): string }>> };

test('T-REFS-LAZY-ONLINE: items loaded before the first query are re-read from the content cache', async () => {
    const processor = new FixtureProcessor();
    processor.settings.cacheResourceContent = '1d';
    let referrers: string[] = [];
    await processor.process(listing, async function page(src: Page) {
        if (src.getPath() === '/content/test/c') {
            referrers = (await src.findReferrers()).map((r) => r.getPath()).sort();
        }
    });
    assert.deepEqual(referrers, ['/content/test/a', '/content/test/b']);
});

test('T-REFS-LAZY-NO-CACHE: without the content cache a late first query stops the scan', async () => {
    downloaded.length = 0;
    const processor = new FixtureProcessor();
    processor.settings.cacheResourceContent = false;
    await assert.rejects(
        processor.process(listing, async function page(src: Page) {
            if (src.getPath() === '/content/test/b') {
                await src.findReferrers();
            }
        }),
        /first reference query \(\/content\/test\/b\).*`references: true` or `cacheResourceContent`/,
    );
    assert.deepEqual(downloaded, ['/content/test/a', '/content/test/b']);
});
