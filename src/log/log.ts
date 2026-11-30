import * as os from 'os';
import * as path from 'path';
import { ConsoleAppender } from './console-appender.ts';
import { CsvAppender } from './csv-appender.ts';
import type { FileAppender } from './file-appender.ts';
import { HtmlAppender } from './html-appender.ts';
import { split } from './html-splitter.ts';
import { Timer } from '../time.ts';
import type { ProgressOptions, ReportFormat } from '../types.ts';
import { randomString } from '../utils.ts';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MBytes

const consoleAppender = new ConsoleAppender();
let fileAppender: FileAppender | undefined;
let fileFormat: ReportFormat = 'html';

/* -----------------
   Logging functions
   ----------------- */

/**
 * Adds cells to the report table. A new row starts when the first label recurs
 */
export function cell(values: unknown[]): void;
export function cell(label: string, ...values: unknown[]): void;
export function cell(value: unknown): void;
export function cell(...args: unknown[]): void {
    getFileAppender().cell(...args);
}

export function debug(...args: unknown[]): void {
    consoleAppender.debug(...args);
}

export function error(...args: unknown[]): void {
    consoleAppender.error(...args);
    getFileAppender().error(...args);
}

export function file(...args: unknown[]): void {
    getFileAppender().info(...args);
}

/**
 * Attaches a note to the last cell; a single `http(s)` URL becomes a link chip
 */
export function footnote(text: unknown): void;
export function footnote(label: string, text: unknown): void;
export function footnote(...args: unknown[]): void {
    getFileAppender().footnote(...args);
}

export function info(...args: unknown[]): void {
    consoleAppender.info(...args);
    getFileAppender().info(...args);
}

/**
 * Framework progress line: strings (optional prefix + message) and one `ProgressOptions` object, in any order
 */
export function progress(...args: Array<string | ProgressOptions>): void {
    consoleAppender.progress(...args);
}

export function screen(...args: unknown[]): void {
    consoleAppender.debug(...args);
}

/**
 * Fixes the column order/names of the report table
 */
export function table(...columns: string[]): void {
    getFileAppender().table(...columns);
}

export function title(...args: unknown[]): void {
    getFileAppender().title(...args);
}

export function warn(...args: unknown[]): void {
    consoleAppender.warn(...args);
    getFileAppender().warn(...args);
}

/* -------------------------
   Logging support functions
   ------------------------- */

export function format(value: ReportFormat): void {
    fileFormat = value;
}

export async function withSpinner<T>(proc: () => Promise<T>, message: string, timer: Timer = new Timer()): Promise<T> {
    const interval = setInterval(() => {
        progress(message, { time: timer.elapsed() });
    }, 400);
    try {
        return await proc();
    } finally {
        clearInterval(interval);
    }
}

/* -----------------
   Service functions
   ----------------- */

export async function finalize(): Promise<string[]> {
    consoleAppender.reset();
    const appender = getFileAppender();
    const bytesWritten = await appender.end();
    if (fileFormat === 'html' && bytesWritten > MAX_FILE_SIZE) {
        debug(
            `Log file is ${(bytesWritten / 1024 / 1024).toFixed(1)} MB long.`,
            `Splitting in chunks of ~${MAX_FILE_SIZE / 1024 / 1024} MB...`,
        );
        return await split(appender.filePath, MAX_FILE_SIZE);
    }
    return [appender.filePath];
}

function getFileAppender(): FileAppender {
    if (fileAppender) {
        return fileAppender;
    }
    const filePath = path.join(os.tmpdir(), 'snail', randomString(10) + '.' + fileFormat);
    if (fileFormat === 'csv') {
        fileAppender = new CsvAppender(filePath);
    } else {
        fileAppender = new HtmlAppender(filePath);
    }
    return fileAppender;
}

/*
import open from 'open';

for (let i = 0; i < 10; i++) {
    htmlAppender.info('<li>Look more at /content/hpe/home.html</li>');
    if (i === 5) {
        htmlAppender.info('<h3>That\'s other text</h3>');
    }
    if (i === 3 || i === 7) {
        htmlAppender.footnote('This is the seventh time')
    }
    if (i % 2 === 0) {
        htmlAppender.warn('Some', 'warning');
    } else {
        htmlAppender.error('Some', 'error');
    }
}

htmlAppender.info({ key: 'value' });
htmlAppender.cell('Content', 'Text 1');
htmlAppender.cell('Content', 'Text 2');
htmlAppender.footnote('Early', 'Some early footnote')

htmlAppender.info(['Eeny', 'meeny', 'miny', 'moe']);

htmlAppender.cell('Content', 'Text 1');
htmlAppender.cell('Content', 'Text 2');
htmlAppender.cell('Other content', 'Text 3');
htmlAppender.cell('Other content', 'Text 4');
htmlAppender.footnote('This is almost for the last time');
htmlAppender.cell('Other content', ['/content/hpe/us/en', 'Text 6']);
htmlAppender.footnote('This is truly the last time');
htmlAppender.cell('Content', 'Text 7');
htmlAppender.cell('Other content', { foo: 'bar', baz: 'qux' });
htmlAppender.cell('Content', 'Text 8');
htmlAppender.cell('Other content', 'Text 9');
htmlAppender.cell('Extra content', 'Text 10');
await htmlAppender.end();
await open(logFilePath);
*/
