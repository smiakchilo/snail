import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createWorkspace, load, srcUrl, useFileCache } from './helpers.ts';

await useFileCache();

const ws = createWorkspace();
for (const name of ['sync', 'async', 'preprocess', 'ok']) {
    ws.putContent('fixture.local', `content/test/${name}`, {
        'jcr:primaryType': 'cq:PageContent',
        'jcr:title': name,
    });
}
const scriptUrl = ws.writeScript(
    'errors.mjs',
    `
import * as log from ${JSON.stringify(srcUrl('log/log'))};
export const settings = {
    url: 'http://fixture.local', path: 'cache:/content/test',
    storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 2, format: 'csv',
    preprocessor: async (path, content) => {
        if (path.endsWith('/preprocess')) throw new Error('preprocessor failure');
        return content;
    }
};
export function page(src) {
    if (src.getTitle() === 'sync') throw new Error('sync failure');
    if (src.getTitle() === 'async') return Promise.reject(new Error('async failure'));
    log.cell('Page', src.getPath());
}
export function after() { log.info('after ran'); }
`,
);

test('failed items do not prevent the partial report', async (t) => {
    const log = await load<typeof import('../src/log/log.ts')>('log/log');
    const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
    const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
    const { readUserData } = await load<typeof import('../src/user.ts')>('user');
    const { CacheProcessor } =
        await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
    const user = await readUserData(scriptUrl);
    assert.ok(user);
    log.format('csv');
    await new CacheProcessor().process(
        { '/content/test': [] },
        user.before,
        user.asset,
        user.page,
        user.node,
        user.resource,
        user.property,
        user.after,
    );
    const [file] = await log.finalize();
    assert.ok(file);
    const report = readFileSync(file, 'utf8');
    assert.equal(report, 'Page\n/content/test/ok\nafter ran');
    const messages = errors.mock.calls.map((call) => call.arguments.join(' ')).join('\n');
    assert.equal(errors.mock.callCount(), 3);
    assert.match(messages, /\/content\/test\/sync.*sync failure/);
    assert.match(messages, /\/content\/test\/async.*async failure/);
    assert.match(messages, /\/content\/test\/preprocess.*preprocessor failure/);
});
