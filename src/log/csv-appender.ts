import * as fs from 'fs';
import * as path from 'path';
import { FileAppender } from './file-appender.ts';
import { toCaption } from './text-utils.ts';
import { endStream } from '../utils.ts';

export class CsvAppender extends FileAppender {
    private columns: string[] = [];
    private columnsWritten = false;
    private lineCount = 0;
    private readonly pendingValues: string[] = [];
    private readonly errors: string[] = [];
    private readonly writer: fs.WriteStream;

    constructor(filePath: string) {
        super(filePath);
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
        let content =
            args.length > 1
                ? args
                      .slice(1)
                      .map((a) => String(a))
                      .join(',')
                : String(first);
        if (content.includes(',')) {
            content = `"${content}"`;
        }
        if (label && this.columns.indexOf(label) === -1) {
            this.columns.push(label);
        }
        const index = this.columns.indexOf(label);
        if (index === 0 && this.pendingValues.length) {
            this.write(this.pendingValues);
            this.pendingValues.length = 0;
        }
        if (index === -1) {
            this.pendingValues.push(content);
        } else if (index >= this.pendingValues.length) {
            this.pendingValues.push(...Array<string>(index - this.pendingValues.length).fill(''), content);
        } else {
            this.pendingValues[index] = content;
        }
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
        if (this.pendingValues.length) {
            this.pendingValues[this.pendingValues.length - 1] = this.pendingValues.at(-1) + ' ' + content;
        }
    }

    info(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        if (this.pendingValues.length) {
            this.write(this.pendingValues);
            this.pendingValues.length = 0;
        }
        this.write(args);
    }

    table(...args: unknown[]): void {
        const stringArgs = args.filter(Boolean).map((a) => String(a));
        if (stringArgs.length === 0) {
            return;
        }
        this.columns = stringArgs;
    }

    title(...args: unknown[]): void {
        this.info(...args);
    }

    warn(...args: unknown[]): void {
        this.error(...args);
    }

    async end(): Promise<number> {
        if (this.pendingValues.length) {
            this.write(this.pendingValues);
            this.pendingValues.length = 0;
        }
        if (this.errors.length) {
            this.write('\n[X]');
            this.write(this.errors.join('\n'));
        }
        await endStream(this.writer);
        return this.writer.bytesWritten;
    }

    private write(args: unknown[] | string): void {
        if (this.lineCount++ > 0) {
            this.writer.write('\n');
        }
        if (this.columns.length && !this.columnsWritten) {
            this.writer.write(this.columns.join(',') + '\n');
            this.columnsWritten = true;
        }
        this.writer.write(Array.isArray(args) ? args.map((a) => String(a)).join(',') : args);
    }
}
