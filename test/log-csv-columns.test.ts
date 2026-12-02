import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

// KI-11: unlabeled cells keep their position among labelled ones; arrays and several values are stacked
const log = await load<typeof import('../src/log/log.ts')>('log/log');
log.format('csv');

test('unlabeled cells get a positional "Column N" column and never shift labelled ones', async (t) => {
    const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
    const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
    log.cell('First', 1);
    log.cell(2);
    log.cell('Third', 3);
    log.cell(4);
    log.cell('First', 10);
    log.cell(20);
    log.cell('Third', ['a', 'b']);
    log.cell(40);
    log.cell('First', 11);
    log.cell('Third', 'x', 'y');
    log.cell(5);
    log.cell(6);
    log.cell(7);
    const [file] = await log.finalize();
    const text = readFileSync(file as string, 'utf8');
    assert.equal(text, ['First,Column 2,Third,Column 4', '1,2,3,4', '10,20,"a\nb",40', '11,5,"x\ny",6'].join('\n'));
    assert.equal(errors.mock.callCount(), 1, 'the surplus unlabeled cell is reported once on the console');
    assert.match(String(errors.mock.calls[0]?.arguments[0]), /unlabeled cell no\. 3.*after the header/);
});
