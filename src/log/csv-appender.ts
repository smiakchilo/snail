import * as fs from 'fs';
import * as path from 'path';
import { FileAppender } from './file-appender.ts';
import { toCaption } from './text-utils.ts';
import { endStream } from '../utils.ts';

/**
 * Quotes a cell as RFC 4180 requires: when it contains a comma, a double quote or a line break, the quotes in it are
 * doubled
 */
function escapeCell(value: string): string {
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export class CsvAppender extends FileAppender {
    private columns: string[] = [];
    private columnsWritten = false;
    private lineCount = 0;
    /**
     * The row being built: raw (unescaped) cell texts by column index; `undefined` marks a column not set yet
     */
    private pendingValues: Array<string | undefined> = [];
    private lastCellIndex = -1;
    /**
     * The column that starts a row when it recurs: the first labelled column
     */
    private rowKeyColumn = -1;
    /**
     * Columns created for unlabeled cells, in order, and how many unlabeled cells the current row has had
     */
    private readonly unlabeledColumns: number[] = [];
    private unlabeledInRow = 0;
    private readonly errors: string[] = [];
    private readonly reportedColumns = new Set<string>();
    private readonly notify: (message: string) => void;
    private readonly writer: fs.WriteStream;

    /**
     * @param filePath - The file to write
     * @param notify - Called with a message that must reach the user at once, besides the report's error list
     */
    constructor(filePath: string, notify: (message: string) => void = () => {}) {
        super(filePath);
        this.notify = notify;
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        this.writer = fs.createWriteStream(filePath, { encoding: 'utf8', flush: true });
    }

    cell(...args: unknown[]): void {
        const [first] = args;
        if (args.length === 0 || !first) {
            return;
        }
        if (args.length === 1 && Array.isArray(first)) {
            first.forEach((a) => this.cell(a));
            return;
        }
        const label = args.length > 1 ? toCaption(String(first)) : '';
        // Several values (also the elements of an array) are stacked one per line, as the HTML report does
        const content =
            args.length > 1
                ? args
                      .slice(1)
                      .flatMap((a) => (Array.isArray(a) ? a : [a]))
                      .map((a) => String(a))
                      .join('\n')
                : String(first);
        const index = label ? this.labelledColumn(label) : this.unlabeledColumn();
        if (index === -1) {
            return;
        }
        if (label) {
            if (this.rowKeyColumn === -1) {
                this.rowKeyColumn = index;
            } else if (index === this.rowKeyColumn && this.pendingValues.length) {
                this.flushRow();
            }
        }
        while (this.pendingValues.length <= index) {
            this.pendingValues.push(undefined);
        }
        // A label repeated within a row keeps every value, one per line in the same cell (as the HTML report stacks them)
        const previous = this.pendingValues[index];
        this.pendingValues[index] = previous === undefined ? content : previous + '\n' + content;
        this.lastCellIndex = index;
    }

    /**
     * Finds the column of a label, adding it while the header is still open
     *
     * @returns The column index, or -1 when the header is written and the label is not in it
     */
    private labelledColumn(label: string): number {
        const index = this.columns.indexOf(label);
        if (index !== -1) {
            return index;
        }
        if (this.columnsWritten) {
            this.reportLateColumn(`column "${label}"`);
            return -1;
        }
        this.columns.push(label);
        return this.columns.length - 1;
    }

    /**
     * Unlabeled cells are matched by their order within the row: the n-th one belongs to the n-th unlabeled column,
     * which is named `Column <position>` in the header
     *
     * @returns The column index, or -1 when the header is written and has no column for this cell
     */
    private unlabeledColumn(): number {
        const ordinal = this.unlabeledInRow++;
        const existing = this.unlabeledColumns[ordinal];
        if (existing !== undefined) {
            return existing;
        }
        if (this.columnsWritten) {
            this.reportLateColumn(`column for unlabeled cell no. ${ordinal + 1} of a row`);
            return -1;
        }
        this.columns.push(`Column ${this.columns.length + 1}`);
        this.unlabeledColumns.push(this.columns.length - 1);
        return this.columns.length - 1;
    }

    error(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.errors.push(args.map((a) => String(a)).join(' '));
    }

    footnote(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        const content = args.map((a) => String(a)).join(' ');
        const last = this.pendingValues[this.lastCellIndex];
        if (last !== undefined) {
            this.pendingValues[this.lastCellIndex] = last + ' ' + content;
        }
    }

    info(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.flushRow();
        this.writeLine(args.map((a) => escapeCell(String(a))).join(','));
    }

    table(...args: unknown[]): void {
        const stringArgs = args.filter(Boolean).map((a) => String(a));
        if (stringArgs.length === 0) {
            return;
        }
        if (this.columnsWritten) {
            this.reportError('The CSV header is already written, so the columns declared by log.table() are ignored');
            return;
        }
        this.columns = stringArgs;
        this.unlabeledColumns.length = 0;
        this.rowKeyColumn = -1;
    }

    /**
     * Written as a `#` line before the header (or where the call is made, when rows have been written already)
     */
    title(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.writeLine('# ' + args.map((a) => String(a).replace(/\s+/g, ' ')).join(' '), false);
    }

    warn(...args: unknown[]): void {
        this.error(...args);
    }

    async end(): Promise<number> {
        this.flushRow();
        if (this.errors.length) {
            this.writeLine('\n[X]');
            this.writeLine(this.errors.join('\n'));
        }
        await endStream(this.writer);
        return this.writer.bytesWritten;
    }

    private reportLateColumn(description: string): void {
        if (this.reportedColumns.has(description)) {
            return;
        }
        this.reportedColumns.add(description);
        this.reportError(
            `The CSV ${description} appeared after the header was written, so its values are dropped. ` +
                'Declare all columns before the first row with log.table(...)',
        );
    }

    private reportError(message: string): void {
        this.errors.push(message);
        this.notify(message);
    }

    private flushRow(): void {
        if (!this.pendingValues.length) {
            return;
        }
        const cells = this.pendingValues.map((value) => value ?? '');
        while (cells.length < this.columns.length) {
            cells.push('');
        }
        this.pendingValues = [];
        this.lastCellIndex = -1;
        this.unlabeledInRow = 0;
        this.writeLine(cells.map(escapeCell).join(','));
    }

    private writeLine(line: string, withHeader = true): void {
        if (this.lineCount++ > 0) {
            this.writer.write('\n');
        }
        if (withHeader && this.columns.length && !this.columnsWritten) {
            this.writer.write(this.columns.map(escapeCell).join(',') + '\n');
            this.columnsWritten = true;
        }
        this.writer.write(line);
    }
}
