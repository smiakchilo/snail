import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createWorkspace, load, srcUrl, useFileCache } from './helpers.ts';

await useFileCache();

// `references: true` switches the graph on from the first item, so no item has to be re-read
const ws = createWorkspace();
const host = 'fixture.local';

ws.putContent(host, 'content/test/home', { 'jcr:primaryType': 'cq:PageContent', link: '/content/test/about' });
ws.putContent(host, 'content/test/about', { 'jcr:primaryType': 'cq:PageContent' });

const scriptUrl = ws.writeScript(
    'fixture.mjs',
    `
import * as log from ${JSON.stringify(srcUrl('log/log'))};
export const settings = {
    url: 'http://${host}',
    path: 'cache:/content/test',
    storagePath: ${JSON.stringify(ws.dir)},
    maxParallel: 2,
    format: 'csv',
    references: true,
};
const method = 'findReferences';
export async function page(src) {
    const refs = await src[method]();
    log.cell('Page', src.getPath());
    log.cell('Referenced', refs.map((r) => r.getPath()).join(' '));
}
`,
);

test('references: true enables the graph from the start, also for computed method names', async () => {
    const log = await load<typeof import('../src/log/log.ts')>('log/log');
    const { readUserData } = await load<typeof import('../src/user.ts')>('user');
    const { CacheProcessor } =
        await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
    const user = await readUserData(scriptUrl);
    assert.ok(user);
    log.format('csv');

    await new CacheProcessor().process({ '/content/test': [] }, user['page']);
    const [file] = await log.finalize();
    const rows = readFileSync(file as string, 'utf8')
        .split('\n')
        .sort();

    assert.deepEqual(
        rows,
        ['/content/test/about,', '/content/test/home,/content/test/about', 'Page,Referenced'].sort(),
    );
});
