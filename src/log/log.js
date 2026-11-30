import * as os from 'os';
import * as path from 'path';
import { ConsoleAppender } from './console-appender.js';
import { CsvAppender } from './csv-appender.js';
import { HtmlAppender } from './html-appender.js';
import { split } from './html-splitter.js';
import { Timer } from '../time.js';
import { randomString } from '../utils.js';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MBytes

const consoleAppender = new ConsoleAppender();
let fileAppender;
let fileFormat = 'html';

/* -----------------
   Logging functions
   ----------------- */

export function cell(...args) {
    getFileAppender().cell(...args);
}

export function debug(...args) {
    consoleAppender.debug(...args);
}

export function error(...args) {
    consoleAppender.error(...args);
    getFileAppender().error(...args);
}

export function file(...args) {
    getFileAppender().info(...args);
}

export function footnote(...args) {
    getFileAppender().footnote(...args);
}

export function info(...args) {
    consoleAppender.info(...args);
    getFileAppender().info(...args);
}

export function progress(...args) {
    consoleAppender.progress(...args);
}

export function screen(...args) {
    consoleAppender.debug(...args);
}

export function table(...args) {
    getFileAppender().table(...args);
}

export function title(...args) {
    getFileAppender().title(...args);
}

export function warn(...args) {
    consoleAppender.warn(...args);
    getFileAppender().warn(...args);
}

/* -------------------------
   Logging support functions
   ------------------------- */

export function format(value) {
    fileFormat = value;
}

export async function withSpinner(proc, message, timer = new Timer()) {
    const interval = setInterval(() => {
        progress(message, { time: timer.elapsed() });
    }, 400);
    const result = await proc();
    clearInterval(interval);
    return result;
}

/* -----------------
   Service functions
   ----------------- */

export async function finalize() {
    consoleAppender.reset();
    const bytesWritten = await getFileAppender().end();
    if (fileFormat === 'html' && bytesWritten > MAX_FILE_SIZE) {
        debug(
            `Log file is ${(bytesWritten * 1.0 / 1024 / 1024).toFixed(1)} MB long.`,
            `Splitting in chunks of ~${MAX_FILE_SIZE / 1024 / 1024} MB...`);
        return await split(getFileAppender().filePath, MAX_FILE_SIZE);
    }
    return [getFileAppender().filePath];
}

function getFileAppender() {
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
