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
 * Adds several unlabeled cells to the report table, one per array element. Equivalent to calling `cell(value)` for
 * each element
 *
 * @param values - The cell contents; a falsy element is skipped
 */
export function cell(values: unknown[]): void;
/**
 * Adds a labeled cell to the report table: the main way for a user script to emit data.
 * The label names the column and the first label that was used becomes the first column; a new table row starts
 * every time that first label recurs. Cells of other columns that were skipped in a row stay empty.
 * Labels are turned into captions: camelCase gets spaces (`pageTitle` becomes `Page Title`), acronym runs are
 * preserved (`Size KB` stays `Size KB`), and the first letter is capitalised. Use the same label for the same column,
 * and the caption form in
 * `table()`
 *
 * HTML report: the values are joined with spaces and inserted as raw HTML (so escape untrusted text, for example
 * with `Node.getValue({ escapeHtml: true })`); URLs and AEM paths (`/content/...`, `/apps/...`, `/conf/...`,
 * `/etc/...`, `/libs/...`) become links with `edit` and `crx` shortcuts; line breaks become `<br>`;
 * objects are rendered as `Key: value` pairs. An empty value (`''`, `undefined`, `null`) renders as a blank cell; `0` and `false` are shown.
 * Writing the same label twice in one row stacks the values as sub-rows of the cell. When the value is an array,
 * each element becomes a numbered sub-row (`1. a`, `2. b`)
 *
 * CSV report: several values in a cell are joined with line breaks and quoted as needed. Writing the same label
 * twice in one row keeps both values, also separated by a line break. The header lists only the columns known
 * when the first row is written, so give them up front with `table()` if some rows skip cells
 *
 * @param label - The column name; if it is falsy the call is ignored
 * @param values - The cell contents; several values are joined with a space (HTML) or a line break (CSV)
 */
export function cell(label: string, ...values: unknown[]): void;
/**
 * Adds an unlabeled cell to the report table. Every unlabeled cell creates a new column named `Column 1`,
 * `Column 2`, and so on, so such cells never share a column; prefer the labeled form
 *
 * @param value - The cell contents; a falsy value is ignored
 */
export function cell(value: unknown): void;
export function cell(...args: unknown[]): void {
    getFileAppender().cell(...args);
}

/**
 * Prints a message to the console only, in gray; nothing goes to the report. Intended for diagnostics that should
 * not clutter the results. Same as `screen`
 *
 * @param args - The values to print, separated by spaces. A single object is printed as `Key: value` lines.
 * A string wrapped in a tag with a style (`<span style="color:red">text</span>`) is printed in that color
 * (`black`, `blue`, `cyan`, `gray`, `green`, `magenta`, `red`, `white`, `yellow`; `background`; `font-weight:bold`)
 */
export function debug(...args: unknown[]): void {
    consoleAppender.debug(...args);
}

/**
 * Reports an error to the console only, in red; nothing goes to the report. The run continues
 *
 * @param args - The message parts, joined with spaces
 */
export function error(...args: unknown[]): void {
    consoleAppender.error(...args);
}

/**
 * Writes a line to the report only, without printing it to the console. The report-side twin of `info`
 *
 * HTML report: an object becomes `Key: value` table cells; a string is a paragraph, unless it starts with `- ` or
 * `* ` (a bullet list item) or with `#` or `<li>` (a numbered list item), in which case consecutive lines form a
 * list. URLs and AEM paths in the text become links. Writing a line closes the table that is being built
 *
 * CSV report: the line is written as a row of its own, after any row in progress
 *
 * @param args - The values to write, joined with spaces; the call is ignored when the first one is falsy.
 * Several values are joined with commas in CSV
 */
export function file(...args: unknown[]): void {
    getFileAppender().info(...args);
}

/**
 * Attaches a footnote to the previous cell of the report table (or to the previous line when there is no table
 * row yet). Call it right after the `cell()` it explains.
 * In an HTML report it appears as a `...` chip that opens a pop-over with the text; in CSV the text is appended to
 * the last cell value
 *
 * @param text - The note text; HTML is allowed. The call is ignored when it is falsy
 */
export function footnote(text: unknown): void;
/**
 * Attaches a labeled footnote to the previous cell of the report table (or to the previous line when there is no
 * table row yet). Call it right after the `cell()` it explains.
 * If the text is a single `http(s)` URL, the note becomes a link chip captioned with the label; otherwise the chip
 * shows the label and a pop-over with a heading and the text. In CSV the label and the text are both appended to the
 * last cell value
 *
 * @param label - The chip caption, and the pop-over heading
 * @param text - The note text (HTML is allowed) or a URL
 */
export function footnote(label: string, text: unknown): void;
export function footnote(...args: unknown[]): void {
    getFileAppender().footnote(...args);
}

/**
 * Logs an informational message both to the console and to the report. See `file` for how the report formats it,
 * and `screen`/`debug` for console-only output
 *
 * @param args - The values to log, joined with spaces. A single object is printed on the console as `Key: value`
 * lines and added to an HTML report as table cells. The call is ignored for the report when the first one is falsy
 */
export function info(...args: unknown[]): void {
    consoleAppender.info(...args);
    getFileAppender().info(...args);
}

/**
 * Shows or updates the progress line at the bottom of the console. Calls are throttled (about every 200 ms), and
 * the line is erased when the next message is printed. Used by the framework during scanning; rarely needed in user
 * scripts
 *
 * @param args - Strings and at most one `ProgressOptions` object, in any order. With two or more strings the first
 * is a heading printed above the line. `current` and `total` in the options draw a progress bar, `time`, `rate` and
 * `overall` are shown in parentheses
 */
export function progress(...args: Array<string | ProgressOptions>): void {
    consoleAppender.progress(...args);
}

/**
 * Prints a message to the console only, in gray; nothing goes to the report. The usual way for a user script to
 * tell why an item was skipped. Same as `debug`
 *
 * @param args - The values to print, separated by spaces. A single object is printed as `Key: value` lines
 */
export function screen(...args: unknown[]): void {
    consoleAppender.debug(...args);
}

/**
 * Fixes the names and order of the report table columns, so that rows that skip cells still line up and CSV gets a
 * complete header. Call it before the first `cell()`, because the columns of a table that has already begun
 * cannot be reliably changed. The names are turned into captions like the `cell()` labels (`pageTitle` becomes
 * `Page Title`), so either spelling matches
 *
 * @param columns - The column names in the desired order; falsy names are dropped
 */
export function table(...columns: string[]): void {
    getFileAppender().table(...columns);
}

/**
 * Sets the title of the report: the browser tab title and a heading at the top of an HTML report, or the first
 * line of a CSV file. Call it before the first output, since the heading is written together with it
 *
 * @param args - The title parts, joined with spaces; the call is ignored when the first one is falsy
 */
export function title(...args: unknown[]): void {
    getFileAppender().title(...args);
}

/**
 * Reports a warning to the console only, in yellow; nothing goes to the report. The run continues
 *
 * @param args - The message parts, joined with spaces
 */
export function warn(...args: unknown[]): void {
    consoleAppender.warn(...args);
}

/* -------------------------
   Logging support functions
   ------------------------- */

/**
 * Chooses the report file format. Call it before the first line is written to the report: the file is created
 * on first use, and a later call has no effect. The `format` setting of the script does the same, and is the usual way
 *
 * @param value - `'html'` (the default) for a table with links and footnotes, or `'csv'` for raw data
 */
export function format(value: ReportFormat): void {
    fileFormat = value;
}

/**
 * How often, in milliseconds, a spinner is redrawn; also the least time between changes of the path shown next to
 * a listing spinner
 */
export const SPINNER_INTERVAL = 400;

/**
 * Runs an asynchronous operation while a spinner with the elapsed time is shown on the console, for example
 * a long `fetch` chain made in `before()`. The spinner is removed when the operation settles, also when it fails
 *
 * @param proc - The operation to run
 * @param message - The text shown next to the spinner, or a function that returns it; the function is called each
 * time the spinner is redrawn, so the text may change while the operation runs
 * @param timer - Provides the elapsed time that is displayed; a new timer started now is used by default
 * @returns What `proc` resolves to; a rejection of `proc` is passed on
 */
export async function withSpinner<T>(
    proc: () => Promise<T>,
    message: string | (() => string),
    timer: Timer = new Timer(),
): Promise<T> {
    const text = typeof message === 'function' ? message : () => message;
    consoleAppender.reset();
    progress(text(), { time: timer.elapsed() });
    const interval = setInterval(() => {
        progress(text(), { time: timer.elapsed() });
    }, SPINNER_INTERVAL);
    try {
        return await proc();
    } finally {
        clearInterval(interval);
        consoleAppender.reset();
    }
}

/* -----------------
   Service functions
   ----------------- */

/**
 * Closes the report file and, when an HTML report is larger than 10 MB, splits it into parts. Called by the
 * framework at the end of the run; scripts do not call it
 *
 * @returns The paths of the written report files
 */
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
        fileAppender = new CsvAppender(filePath, (message) => consoleAppender.error(message));
    } else {
        fileAppender = new HtmlAppender(filePath);
    }
    return fileAppender;
}

/*
import open from 'open';

for (let i = 0; i < 10; i++) {
    htmlAppender.info('<li>Look more at /content/site/home.html</li>');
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
htmlAppender.cell('Other content', ['/content/site/us/en', 'Text 6']);
htmlAppender.footnote('This is truly the last time');
htmlAppender.cell('Content', 'Text 7');
htmlAppender.cell('Other content', { foo: 'bar', baz: 'qux' });
htmlAppender.cell('Content', 'Text 8');
htmlAppender.cell('Other content', 'Text 9');
htmlAppender.cell('Extra content', 'Text 10');
await htmlAppender.end();
await open(logFilePath);
*/
