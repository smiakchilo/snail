import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers.ts';

// A worker thread must not print into the middle of the main thread's progress line
await load<typeof import('../src/log/log.ts')>('log/log');
const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
const { forwardConsoleMessages } = await load<typeof import('../src/log/console-sink.ts')>('log/console-sink');

test('with a forwarder set, console messages are handed over as text and not written', () => {
    const written: string[] = [];
    const write = process.stdout.write;
    process.stdout.write = ((chunk: string) => (written.push(String(chunk)), true)) as typeof process.stdout.write;
    const forwarded: Array<[string, string[]]> = [];
    forwardConsoleMessages((level, args) => forwarded.push([level, args]));
    try {
        const appender = new ConsoleAppender();
        appender.debug('Reusing the saved session', 5);
        appender.warn('careful');
        appender.error('broken');
        appender.info('fyi');
    } finally {
        process.stdout.write = write;
    }
    assert.deepEqual(written, []);
    assert.deepEqual(forwarded, [
        ['debug', ['Reusing the saved session', '5']],
        ['warn', ['careful']],
        ['error', ['broken']],
        ['info', ['fyi']],
    ]);
});
