import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers.ts';

await load('log/log');
const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');

const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';

function capture(print: (appender: InstanceType<typeof ConsoleAppender>) => void): string {
    const written: string[] = [];
    const original = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
        written.push(String(chunk));
        return true;
    }) as typeof process.stdout.write;
    try {
        print(new ConsoleAppender());
    } finally {
        process.stdout.write = original;
    }
    return written.join('');
}

test('KI-32: a tagged message without a recognised colour keeps the colour of its log level', () => {
    const unknownStyle = capture((appender) => appender.warn('<span style="margin:0">careful</span>'));
    assert.ok(unknownStyle.includes(YELLOW + 'careful'), JSON.stringify(unknownStyle));
    assert.ok(!unknownStyle.includes('margin'), JSON.stringify(unknownStyle));

    const noStyle = capture((appender) => appender.error('<span>broken</span>'));
    assert.ok(noStyle.includes(RED + 'broken'), JSON.stringify(noStyle));
});

test('a tagged message with a recognised colour overrides the colour of its log level', () => {
    const output = capture((appender) => appender.warn('<span style="color:green">fine</span>'));
    assert.ok(output.includes('\x1b[32mfine'), JSON.stringify(output));
});
