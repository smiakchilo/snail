import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { load } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');

function lines(text: string): string[] {
    return text.split('\n');
}

test('csv report: rows start when the first label recurs; header from first row; late columns are reported', async (t) => {
    const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
    const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
    const warnings = t.mock.method(ConsoleAppender.prototype, 'warn', () => {});
    log.error('Error before choosing report format');
    log.warn('Warning before choosing report format');
    log.format('csv');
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
    log.table('Ignored');
    log.warn('Check the results');
    const [file] = await log.finalize();
    const text = readFileSync(file as string, 'utf8');
    const rows = lines(text);
    assert.deepEqual(rows.slice(0, 6), ['# My Report', 'Page,Count', '/a,1', '/b,2', '"/c, with comma",3', '/d,4']);
    assert.equal(rows.length, 6);
    assert.deepEqual(
        warnings.mock.calls.map((call) => call.arguments),
        [['Warning before choosing report format'], ['Check the results']],
    );
    const messages = errors.mock.calls.map((call) => call.arguments.join(' '));
    assert.equal(messages[0], 'Error before choosing report format');
    assert.match(messages[1] as string, /column "Tags".*after the header.*log\.table/);
    assert.match(messages[2] as string, /unlabeled cell no\. 1.*after the header/);
    assert.equal(messages[3], 'Something failed');
    assert.match(messages[4] as string, /header is already written.*log\.table/);
    assert.equal(messages.length, 5);
});

test('withSpinner displays immediately, animates, and clears before subsequent progress', async (t) => {
    const output: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array, ...rest: never[]) => {
        output.push(String(chunk));
        return write(chunk, ...rest);
    });

    await log.withSpinner(async () => {
        assert.match(output.join(''), /\| working/);
        await sleep(450);
        assert.match(output.join(''), /\/ working/);
    }, 'working');
    log.progress('Scanning');
    assert.match(output.join(''), /\x1b\[2K.*Scanning/);
});

test('withSpinner clears its progress and stops its timer when the wrapped function fails', async (t) => {
    const output: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array, ...rest: never[]) => {
        output.push(String(chunk));
        return write(chunk, ...rest);
    });
    await assert.rejects(
        log.withSpinner(async () => {
            throw new Error('boom');
        }, 'working'),
        /boom/,
    );
    assert.match(output.join(''), /working.*\x1b\[1000D\x1b\[2K/s);
    log.progress('After failure');
    assert.match(output.join(''), /After failure/);
    const count = output.filter((chunk) => chunk.includes('working')).length;
    await sleep(450);
    assert.equal(output.filter((chunk) => chunk.includes('working')).length, count);
});
