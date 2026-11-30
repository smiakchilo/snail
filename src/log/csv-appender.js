import * as fs from 'fs';
import * as path from 'path';
import * as util from 'node:util';
import { FileAppender } from './file-appender.js';
import { toCaption } from './text-utils.js';

export class CsvAppender extends FileAppender {
    constructor(filePath) {
        super(filePath);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        this.columns = [];
        this.coumnsWritten = false;
        this.lineCount = 0;
        this.pendingValues = [];
        this.errors = [];
        this.writer = fs.createWriteStream(filePath, { encoding: 'utf8', flush: true });
    }

    cell(...args) {
        if (args.length === 0 || !args[0]) {
            return;
        }
        if (args.length === 1 && Array.isArray(args[0])) {
            args[0].forEach((a) => this.cell(a));
            return;
        }
        const label = args.length > 1 ? toCaption(args[0]) : '';
        let content = args.length > 1 ? args.slice(1).map((a) => String(a)).join(',') : args[0];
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
            this.pendingValues.push(...Array(index - this.pendingValues.length).fill(''), content);
        } else {
            this.pendingValues[index] = content;
        }
    }

    error(...args) {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.errors.push(args.map((a) => String(a)).join(' '));
    }

    footnote(...args) {
        if (args.length === 0 || !args[0]) {
            return;
        }
        const content = args.map((a) => String(a)).join(' ');
        if (this.pendingValues.length) {
            this.pendingValues[this.pendingValues.length - 1] = this.pendingValues.at(-1) + ' ' + content;
        }
    }

    info(...args) {
        if (args.length === 0 || !args[0]) {
            return;
        }
        if (this.pendingValues.length) {
            this.write(this.pendingValues);
            this.pendingValues.length = 0;
        }
        this.write(args);
    }

    table(...args) {
        const stringArgs = args.filter(Boolean).map((a) => String(a));
        if (stringArgs.length === 0) {
            return;
        }
        this.columns = stringArgs;
    }

    title(...args) {
        this.info(...args);
    }

    warn(...args) {
        this.error(...args);
    }

    async end() {
        if (this.pendingValues.length) {
            this.write(this.pendingValues);
            this.pendingValues.length = 0;
        }
        if (this.errors.length) {
            this.write('\n[X]');
            this.write(this.errors.join('\n'));
        }
        const error = await util.promisify(this.writer.end.bind(this.writer))();
        if (error) {
            console.error('Failed to write the log file', error);
            return 0;
        }
        return this.writer.bytesWritten;
    }

    write(args) {
        if (this.lineCount++ > 0) {
            this.writer.write('\n');
        }
        if (this.columns.length && !this.coumnsWritten) {
            this.writer.write(this.columns.join(',') + '\n');
            this.coumnsWritten = true;
        }
        this.writer.write(Array.isArray(args) ? args.map((a) => String(a)).join(',') : args);
    }
}