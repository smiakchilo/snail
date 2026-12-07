import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspace, runCacheScan, srcUrl, useFileCache } from './helpers.ts';

await useFileCache();

// The graph is switched on by the first reference query, however the script reaches it; the items loaded before that
// query are re-read from the cache
const ws = createWorkspace();
const host = 'fixture.local';

ws.putContent(host, 'content/test/a', { 'jcr:primaryType': 'cq:PageContent', link: '/content/test/b' });
ws.putContent(host, 'content/test/b', { 'jcr:primaryType': 'cq:PageContent', link: '/content/test/a' });

const scriptUrl = ws.writeScript(
    'fixture.mjs',
    `
import * as log from ${JSON.stringify(srcUrl('log/log'))};
export const settings = {
    url: 'http://${host}',
    path: 'cache:/content/test',
    storagePath: ${JSON.stringify(ws.dir)},
    maxParallel: 1,
    format: 'csv',
};
const method = ['find', 'Referrers'].join('');
let seen = 0;
function lookUp(node) {
    return node[method]();
}
export async function page(src) {
    // Only the second page asks, so the first one was loaded while the graph was still off
    if (++seen < 2) return;
    const refs = await lookUp(src);
    log.cell('Page', src.getPath());
    log.cell('Referrers', refs.map((r) => r.getPath()).join(' '));
}
`,
);

test('a hidden reference call switches the graph on and earlier items are re-read', async () => {
    const rows = await runCacheScan(scriptUrl);
    assert.equal(rows.length, 2);
    assert.equal(rows[1], 'Page,Referrers');
    assert.match(rows[0] as string, /^\/content\/test\/([ab]),\/content\/test\/(?!\1)[ab]$/);
});
