import * as fs from 'fs';
import * as path from 'path';
import { FileAppender } from './file-appender.ts';
import { toCaption, toHtmlString } from './text-utils.ts';
import { currentDirectory, endStream, isObject, randomString } from '../utils.ts';

const BUFFER_SIZE_THRESHOLD = 10 * 1024 * 1024; // 10 MBytes

const template = fs.readFileSync(path.join(currentDirectory(), 'log', 'resources', 'page.html'), { encoding: 'utf8' });
const [header = '', footer = ''] = template.split('<!--body-->');

export class HtmlAppender extends FileAppender {
    private readonly writer: fs.WriteStream;
    private readonly headerAppender: HeaderAppender;
    private readonly plainAppender: PlainAppender;
    private readonly tableAppender: TableAppender;
    private readonly errorAppender: ErrorAppender;

    constructor(filePath: string) {
        super(filePath);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });

        this.writer = fs.createWriteStream(filePath, { encoding: 'utf8', flush: true });

        this.headerAppender = new HeaderAppender(this.writer, header);
        this.plainAppender = new PlainAppender(this.writer);
        this.tableAppender = new TableAppender(this.writer);
        this.errorAppender = new ErrorAppender();
    }

    cell(...args: unknown[]): void {
        const [first, second] = args;
        if (args.length === 0 || !first) {
            return;
        }
        if (args.length === 1 && Array.isArray(first)) {
            first.forEach((a) => this.cell(a));
            return;
        }
        if (args.length > 1 && Array.isArray(second)) {
            let index = 1;
            second.forEach((a) => this.cell(first, index++ + ('. ' + a)));
            return;
        }
        const label = args.length > 1 ? toCaption(String(first)) : '';
        const content = args.length > 1 ? toHtmlString(...args.slice(1)) : toHtmlString(...args);
        this.headerAppender.end();
        this.plainAppender.end();
        this.tableAppender.append(label, content);
    }

    error(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.errorAppender.append(`<p class="error">${toHtmlString(...args)}</p>`);
    }

    footnote(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        const label = args.length > 1 ? String(args[0]) : '...';
        let fullContent;
        const argsAreLink = args.length === 2 && /^https?:\/\//.test(String(args[1]));
        if (argsAreLink) {
            fullContent = `<note><a href="${args[1]}" target="_blank">${label || args[1]}</a></note>`;
        } else {
            const joinedArgs = args.length > 1 ? toHtmlString(...args.slice(1)) : toHtmlString(...args);
            fullContent = `<note>${label}</note><note-content>${label !== '...' ? `<h5>${label}</h5>` : ''}${joinedArgs}<span class="close">&#10006;</span></note-content>`;
        }
        if (this.tableAppender.hasContent()) {
            this.tableAppender.appendFootnote(fullContent);
        } else {
            this.plainAppender.appendFootnote(fullContent);
        }
    }

    info(...args: unknown[]): void {
        const [first] = args;
        if (args.length === 0 || !first) {
            return;
        }
        if (isObject(first)) {
            for (const key of Object.keys(first)) {
                this.cell(key, first[key]);
            }
            return;
        }
        this.headerAppender.end();
        this.tableAppender.end();
        this.plainAppender.append(toHtmlString(...args));
    }

    table(...args: unknown[]): void {
        const stringArgs = args.filter(Boolean).map((a) => String(a));
        if (stringArgs.length === 0) {
            return;
        }
        this.headerAppender.end();
        this.plainAppender.end();
        this.tableAppender.appendColumns(stringArgs);
    }

    title(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.headerAppender.title = args.map((a) => String(a)).join(' ');
    }

    warn(...args: unknown[]): void {
        if (args.length === 0 || !args[0]) {
            return;
        }
        this.errorAppender.append(`<p class="warn">${toHtmlString(...args)}</p>`);
    }

    async end(): Promise<number> {
        this.headerAppender.end();
        this.plainAppender.end();
        this.tableAppender.end();
        this.writer.write('\n');
        if (this.errorAppender.hasContent()) {
            this.writer.write(`<div class="notifications">${this.errorAppender.content.join('')}</div>`);
        }
        this.writer.write(footer);
        await endStream(this.writer);
        return this.writer.bytesWritten;
    }
}

class HeaderAppender {
    #isWritten = false;
    private readonly writer: fs.WriteStream;
    private readonly header: string;
    title: string | null = null;

    constructor(writer: fs.WriteStream, header: string) {
        this.writer = writer;
        this.header = header;
    }

    end(): void {
        if (this.#isWritten) {
            return;
        }
        this.writer.write(
            this.header.replace(/<title>[^<]*<\/title>/, `<title>${this.title || 'Scan Results'}</title>`),
        );
        if (this.title) {
            this.writer.write(`<h1>${this.title}</h1>`);
        }
        this.#isWritten = true;
    }
}

class PlainAppender {
    private readonly writer: fs.WriteStream;
    private pendingList: string | null = null;
    private pendingTag: string | null = null;

    constructor(writer: fs.WriteStream) {
        this.writer = writer;
    }

    append(value: string): void {
        if (this.pendingTag) {
            this.writer.write(`</${this.pendingTag}>`);
            this.pendingTag = null;
        }
        let neededList: string | null = null;
        if ((value.startsWith('<li') && value.endsWith('</li>')) || value.startsWith('#')) {
            neededList = 'ol';
            value = value.replace(/^<li.*?>|^#/, '<li>').replace(/<\/li>$/, '');
            this.pendingTag = 'li';
        } else if (value.startsWith('- ') || value.startsWith('* ')) {
            value = `<li>${value.replace(/^[-*\s]+/, '')}`;
            neededList = 'ul';
            this.pendingTag = 'li';
        } else {
            value = `<p>${value.replace(/^<p.*?>|<\/p>$/g, '')}`;
            this.pendingTag = 'p';
        }
        if (neededList && !this.pendingList) {
            this.writer.write(`\n<${neededList}>`);
            this.pendingList = neededList;
        } else if (!neededList && this.pendingList) {
            this.writer.write(`</${this.pendingList}>`);
            this.pendingList = null;
        }
        this.writer.write('\n' + value);
    }

    appendFootnote(value: string): void {
        this.writer.write(value);
    }

    end(): void {
        if (this.pendingTag) {
            this.writer.write(`</${this.pendingTag}>`);
            this.pendingTag = null;
        }
        if (this.pendingList) {
            this.writer.write(`</${this.pendingList}>`);
            this.pendingList = null;
        }
    }
}

interface Cell {
    col: number;
    content: string | string[];
    rowspan?: number;
}

class TableAppender {
    private readonly writer: fs.WriteStream;
    private bufferSize = 0;
    private columns: string[] = [];
    private header = '';
    private lastColumnIndex = -1;
    private outputStarted = false;
    private rows: Cell[][] = [];
    private rowIndex = 1;
    private tableId: string | null = '';

    constructor(writer: fs.WriteStream) {
        this.writer = writer;
    }

    append(label: string, value: string): void {
        this.bufferSize += Buffer.byteLength(value, 'utf-8');
        let columnIndex = this.columns.indexOf(label);
        if (columnIndex === -1) {
            this.columns.push(label || 'Column ' + (this.columns.length + 1));
            this.updateHeader();
            columnIndex = this.columns.length - 1;
        }
        const newRowNeeded = (columnIndex === 0 && this.columns.length > 1) || this.rows.length === 0;
        if (newRowNeeded) {
            if (this.bufferSize > BUFFER_SIZE_THRESHOLD) {
                this.flush();
            }
            this.rows.push([]);
        }
        const lastRow = this.rows[this.rows.length - 1] as Cell[];
        if (lastRow.length < columnIndex) {
            for (let i = lastRow.length; i < columnIndex; i++) {
                lastRow.push({ col: i + 1, content: '&nbsp;' });
            }
        }
        const cell = lastRow[columnIndex];
        if (!cell) {
            lastRow[columnIndex] = { col: columnIndex + 1, content: value };
        } else {
            if (!Array.isArray(cell.content)) {
                cell.content = [cell.content];
            }
            cell.content.push(value);
        }
        this.lastColumnIndex = columnIndex;
    }

    appendColumns(values: string[]): void {
        if (Array.isArray(values) && values.length > 0 && !this.outputStarted) {
            this.columns = values;
            this.updateHeader();
        }
    }

    appendFootnote(text: string): void {
        if (!this.hasContent() || this.lastColumnIndex === -1) {
            return;
        }
        const lastRow = this.rows[this.rows.length - 1] as Cell[];
        const lastCell = lastRow[this.lastColumnIndex] as Cell;
        if (Array.isArray(lastCell.content)) {
            const lastCellContent = lastCell.content.at(-1) as string;
            if (!lastCellContent.endsWith('</note>') && !lastCellContent.endsWith('<wbr>')) {
                lastCell.content[lastCell.content.length - 1] += '<wbr>';
            }
            lastCell.content[lastCell.content.length - 1] += text;
        } else {
            const lastCellContent = lastCell.content;
            if (!lastCellContent.endsWith('</note>') && !lastCellContent.endsWith('<wbr>')) {
                lastCell.content += '<wbr>';
            }
            lastCell.content += text;
        }
    }

    end(): void {
        this.flush();
        if (this.outputStarted) {
            this.writer.write('</table>');
        }
        this.columns = [];
        this.outputStarted = false;
        this.rowIndex = 1;
        this.tableId = null;
    }

    flush(): void {
        if (!this.hasContent()) {
            return;
        }
        if (this.header && !this.outputStarted) {
            this.writer.write('\n' + this.header);
        }
        this.outputStarted = true;
        for (const row of this.rows) {
            for (let i = row.length; i < this.columns.length; i++) {
                row.push({ col: i + 1, content: '&nbsp;' });
            }
            const subrowCount = TableAppender.ensureEqualHeight(row);
            for (let i = 0; i < subrowCount; i++) {
                if (i === 0) {
                    this.writer.write('\n');
                }
                let trClass = i > 0 ? 'trail' : '';
                if (i > 0 && i === subrowCount - 1) {
                    trClass += ' last';
                }
                this.writer.write(`<tr${trClass.length ? ' class="' + trClass + '"' : ''}>`);
                if (i === 0) {
                    this.writer.write(`<td class="ord">${this.rowIndex++}</td>`);
                } else {
                    this.writer.write('<td></td>');
                }
                row.forEach((cell) => {
                    const cellContent = Array.isArray(cell.content) ? cell.content[i] : i === 0 ? cell.content : null;
                    const isLastSubCell = Array.isArray(cell.content) ? i === cell.content.length - 1 : i === 0;
                    if (cellContent && isLastSubCell && cell.rowspan) {
                        this.writer.write(`<td rowspan="${cell.rowspan}" class="col${cell.col}">${cellContent}</td>`);
                    } else if (cellContent) {
                        this.writer.write(`<td class="col${cell.col}">${cellContent}</td>`);
                    }
                });
                this.writer.write('</tr>');
                this.outputStarted = true;
            }
        }
        this.rows = [];
        this.bufferSize = 0;
        this.lastColumnIndex = -1;
    }

    hasContent(): boolean {
        const lastRow = this.rows[this.rows.length - 1];
        return !!lastRow && lastRow.length > 0;
    }

    private updateHeader(): void {
        this.tableId = this.tableId || randomString(10);
        const columnWidth = Math.round(100 / this.columns.length);
        this.header = `<style>table#${this.tableId} th:not(.ord) { width: ${columnWidth}%; }</style>`;
        this.header += '<div class="toolbar"><tool cmd="copy" title="Copy table"></tool></div>';
        this.header += `<table id="${this.tableId}">`;
        this.header += '<tr><th class="ord">#</th>';
        let index = 1;
        this.columns.forEach(
            (c) =>
                (this.header += `<th class="col${index++}">${c}<div class="toolbar"><tool cmd="copy" title="Copy column"></tool><tool cmd="copy-unique" title="Copy unique values from the column"></tool></div></th>`),
        );
        this.header += '</tr>';
    }

    private static ensureEqualHeight(row: Cell[]): number {
        const maxHeight = row
            .map((cell) => (Array.isArray(cell.content) ? cell.content.length : 1))
            .reduce((a, b) => (b > a ? b : a), 1);
        if (maxHeight === 1) {
            return maxHeight;
        }
        row.forEach((cell) => {
            const cellHeight = Array.isArray(cell.content) ? cell.content.length : 1;
            if (cellHeight < maxHeight) {
                cell.rowspan = maxHeight - cellHeight + 1;
            }
        });
        return maxHeight;
    }
}

class ErrorAppender {
    readonly content: string[] = [];

    append(value: unknown): void {
        this.content.push(String(value));
    }

    hasContent(): boolean {
        return this.content.length > 0;
    }
}
