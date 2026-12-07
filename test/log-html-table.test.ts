import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

// HTML table layout: single column, falsy values and declared column names. The log is one report per process, so
// every scenario is written into the same table and checked once
const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('html');
log.table('lastModified', 'Count', 'Flag', 'Empty');
log.cell('lastModified', 'x');
log.cell('Count', 0);
log.cell('Flag', false);
log.cell('Empty', '');
log.cell('lastModified', 'y');
log.cell('Count', [0, 5]);
const [reportFile] = await log.finalize();
const report = readFileSync(reportFile as string, 'utf8');

test('log.table() names match cell labels in their caption form', () => {
    assert.deepEqual(
        [...report.matchAll(/<th class="col\d">([^<]*)/g)].map((m) => m[1]),
        ['Last Modified', 'Count', 'Flag', 'Empty'],
    );
});

test('0 and false are shown in cells, an empty value stays blank', () => {
    const cells = [...report.matchAll(/<td class="col(\d)">(.*?)<\/td>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(cells.slice(0, 4), [
        ['1', 'x'],
        ['2', '0'],
        ['3', 'false'],
        ['4', '&nbsp;'],
    ]);
    assert.match(report, /1\. 0/);
    assert.match(report, /2\. 5/);
});
