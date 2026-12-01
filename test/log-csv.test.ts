import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('csv');

function lines(text: string): string[] {
    return text.split('\n');
}

test('csv report: rows start when the first label recurs; header from first row; late columns are reported', async () => {
    log.title('My Report');
    log.cell('Page', '/a');
    log.cell('Count', 1);
    log.cell('Page', '/b');
    log.cell('Count', 2);
    log.cell('Page', '/c, with comma');
    log.cell('Count', 3);
    log.cell('Tags', ['x', 'y']);
    log.cell('Page', '/d');
    log.cell('Count', 4);
    log.cell(5); // an unlabeled cell after the header was written has no column
    log.error('Something failed');
    const [file] = await log.finalize();
    const text = readFileSync(file as string, 'utf8');
    const rows = lines(text);
    assert.deepEqual(rows.slice(0, 6), ['# My Report', 'Page,Count', '/a,1', '/b,2', '"/c, with comma",3', '/d,4']);
    assert.deepEqual(rows.slice(6, 8), ['', '[X]']);
    assert.match(rows[8] as string, /column "Tags".*after the header.*log\.table/);
    assert.match(rows[9] as string, /unlabeled cell no\. 1.*after the header/);
    assert.equal(rows[10], 'Something failed');
});

test('withSpinner stops its timer when the wrapped function fails', async () => {
    await assert.rejects(
        log.withSpinner(async () => {
            throw new Error('boom');
        }, 'working'),
        /boom/,
    );
});
