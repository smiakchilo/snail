import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createWorkspace, load, srcUrl, useFileCache } from './helpers.ts';

await useFileCache();

// Offline end-to-end: CacheProcessor -> traversal -> user script -> CSV report. No network, no browser.
const ws = createWorkspace();
const host = 'fixture.local';

ws.putContent(host, 'content/test/home', {
    'jcr:primaryType': 'cq:PageContent',
    'jcr:title': 'Home',
    root: { 'sling:resourceType': 'x/teaser', link: '/content/test/about' },
});
ws.putContent(host, 'content/test/about', {
    'jcr:primaryType': 'cq:PageContent',
    'jcr:title': 'About',
    root: { 'sling:resourceType': 'x/teaser' },
    second: { 'sling:resourceType': 'x/teaser' },
});
ws.putContent(host, 'content/test/skipped', { 'jcr:primaryType': 'cq:PageContent', 'jcr:title': 'Skip me' });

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
    preprocessor: async (path, content) => ({ ...content, preprocessed: true }),
};
const seen = [];
export function before() { seen.length = 0; }
export async function page(src) {
    if (src.getTitle() === 'Skip me') {
        return;
    }
    const refs = await src.findReferences();
    log.cell('Page', src.getPath());
    log.cell('Teasers', src.findNodes((n) => n.getResourceType() === 'x/teaser').length);
    log.cell('Referenced', refs.map((r) => r.getPath()).join(' '));
    log.cell('Pre', String(src.get('preprocessed')));
    seen.push(src.getPath());
}
export function after() { log.info('visited ' + seen.length); }
`,
);

test('cache scan produces the expected CSV report', async () => {
    const log = await load<typeof import('../src/log/log.ts')>('log/log');
    const { readUserData } = await load<typeof import('../src/user.ts')>('user');
    const { CacheProcessor } =
        await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
    const user = await readUserData(scriptUrl);
    assert.ok(user);
    assert.equal(user.settings.format, 'csv');
    log.format('csv');

    await new CacheProcessor().process(
        { '/content/test': [] },
        user['before'],
        user['asset'],
        user['page'],
        user['node'],
        user['resource'],
        user['property'],
        user['after'],
    );
    const [file] = await log.finalize();
    const rows = readFileSync(file as string, 'utf8')
        .split('\n')
        .sort();

    assert.deepEqual(
        rows,
        [
            '/content/test/about,2,,true',
            '/content/test/home,1,/content/test/about,true',
            'Page,Teasers,Referenced,Pre',
            'visited 2',
        ].sort(),
    );
});
