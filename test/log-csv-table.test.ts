import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('csv');

test('log.table() names match cell labels in their caption form', async () => {
    log.table('lastModified', 'Page');
    log.cell('lastModified', 'x');
    log.cell('Page', '/content/p');
    const [file] = await log.finalize();
    assert.equal(readFileSync(file as string, 'utf8'), ['Last Modified,Page', 'x,/content/p'].join('\n'));
});
