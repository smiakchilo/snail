import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('csv');

function lines(text: string): string[] {
    return text.split('\n');
}

test('csv report: rows start when the first label recurs; header from first row', async () => {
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
    log.cell(5); // a single non-string value is an unlabeled cell
    log.error('Something failed');
    const [file] = await log.finalize();
    const text = readFileSync(file as string, 'utf8');
    assert.deepEqual(lines(text), [
        'My Report',
        'Page,Count',
        '/a,1',
        '/b,2',
        '"/c, with comma",3,"x,y"',
        '/d,4,5',
        '',
        '[X]',
        'Something failed',
    ]);
});

test('withSpinner stops its timer when the wrapped function fails', async () => {
    await assert.rejects(
        log.withSpinner(async () => {
            throw new Error('boom');
        }, 'working'),
        /boom/,
    );
});
