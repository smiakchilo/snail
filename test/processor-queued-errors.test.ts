import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createWorkspace, load, srcUrl, useFileCache } from './helpers.ts';

await useFileCache();

const ws = createWorkspace();
const scriptUrl = ws.writeScript(
    'queued-errors.mjs',
    `
import * as log from ${JSON.stringify(srcUrl('log/log'))};
export const settings = {
    url: 'http://fixture.local', path: '/content/test',
    storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 2, format: 'csv', references: true
};
export function page(src) {
    if (src.getPath().endsWith('/sync')) throw new Error('sync failure');
    if (src.getPath().endsWith('/async')) return Promise.reject(new Error('async failure'));
    if (src.getPath().endsWith('/refs')) return src.findReferences().then(() => { throw new Error('reference failure'); });
    log.cell('Page', src.getPath());
}
export function after() { log.info('after ran'); }
`,
);

test('queued items continue after synchronous and deferred visitor failures', async (t) => {
    const log = await load<typeof import('../src/log/log.ts')>('log/log');
    const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
    const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
    const { readUserData } = await load<typeof import('../src/user.ts')>('user');
    const { Processor } = await load<typeof import('../src/processor/processor.ts')>('processor/processor');
    const { Node } = await load<typeof import('../src/processor/node.ts')>('processor/node');
    const user = await readUserData(scriptUrl);
    assert.ok(user);
    log.format('csv');
    const visits = new Set<string>();
    class FixtureNode extends Node {
        override visit(...processors: Parameters<InstanceType<typeof Node>['visit']>): unknown {
            visits.add(this.path);
            return super.visit(...processors);
        }
    }
    user.settings.model = FixtureNode;
    class FixtureProcessor extends Processor {
        override async download(): Promise<unknown> {
            return { 'jcr:primaryType': 'cq:PageContent' };
        }
    }
    await new FixtureProcessor().process(
        { '/content/test': ['/content/test/sync', '/content/test/async', '/content/test/refs', '/content/test/ok'] },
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
    assert.match(messages, /\/content\/test\/refs.*reference failure/);
    assert.deepEqual([...visits].sort(), [
        '/content/test/async',
        '/content/test/ok',
        '/content/test/refs',
        '/content/test/sync',
    ]);
});
