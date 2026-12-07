import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('html');

test('a single-column table has one row per cell', async () => {
    log.cell('Only', '/content/one');
    log.cell('Only', '/content/two');
    log.cell('Only', '/content/three');
    const [file] = await log.finalize();
    const html = readFileSync(file as string, 'utf8');
    assert.equal((html.match(/<td class="ord">/g) ?? []).length, 3);
    assert.doesNotMatch(html, /class="trail/);
});
