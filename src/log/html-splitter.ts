import * as fs from 'node:fs';
import * as readline from 'node:readline';
import { currentDirectory, endStream } from '../utils.ts';
import path from 'path';

export async function split(original: string, chunkSize: number): Promise<string[]> {
    const template = fs.readFileSync(path.join(currentDirectory(), 'log', 'resources', 'page.html'), {
        encoding: 'utf8',
    });
    const [header = '', footer = ''] = template.split('<!--body-->');

    const fileNames: string[] = [];

    let bytesReadInPreviousChunks = 0;
    let isSplittable = false;
    let partNumber = 1;
    let pendingStart: string | null = null;
    let pendingEnd: string | null = null;

    fs.mkdirSync(original.replace(/\.html$/, ''), { recursive: true });
    let currentFileName = original.replace(/\.html$/, '/part-' + partNumber++ + '.html');
    fileNames.push(currentFileName);

    const readStream = fs.createReadStream(original, { encoding: 'utf8' });
    let writeStream = fs.createWriteStream(currentFileName, { encoding: 'utf8', flush: true });
    const lines = readline.createInterface({ input: readStream, crlfDelay: Infinity });

    const ended: Promise<void>[] = [];
    for await (let line of lines) {
        if (line.includes('<body>') || line.includes('</body>')) {
            isSplittable = line.includes('<body>');
            writeStream.write(line + '\n');
            continue;
        }

        if (line.includes('<!--(splitmode)')) {
            line = uncommentTemplate(line, currentFileName);
        }
        writeStream.write(line + '\n');

        const transferableToken = extractTransferableToken(line);
        if (transferableToken) {
            pendingStart = line;
            pendingEnd = `</${transferableToken}>`;
        }
        if (readStream.bytesRead - bytesReadInPreviousChunks > chunkSize && isSplittable) {
            writeStream.write((pendingEnd || '') + uncommentTemplate(footer, currentFileName));
            ended.push(endStream(writeStream));
            bytesReadInPreviousChunks = readStream.bytesRead;

            currentFileName = original.replace(/\.html$/, '/part-' + partNumber++ + '.html');
            fileNames.push(currentFileName);

            writeStream = fs.createWriteStream(currentFileName, { encoding: 'utf8', flush: true });
            writeStream.write(uncommentTemplate(header, currentFileName) + (pendingStart || ''));
        }
    }
    ended.push(endStream(writeStream));
    await Promise.all(ended);
    createNav(original, fileNames);
    fileNames.push(original);
    return fileNames;
}

function createNav(original: string, fileNames: string[]): void {
    const template = fs.readFileSync(path.join(currentDirectory(), 'log', 'resources', 'nav.html'), {
        encoding: 'utf8',
    });
    let content = `<a href="${original}" target="_blank">Full log</a>`;
    content += fileNames.map((f, i) => `<a href="${f}" target="_parent">Part ${i + 1}</a>`).join('');
    fs.writeFileSync(original.replace(/\.html$/, '/nav.html'), template.replace('<!--body-->', content));
}

function extractTransferableToken(line: string): string | null {
    if (line.includes('<table')) {
        return 'table';
    }
    if (line.includes('<ol')) {
        return 'ol';
    }
    if (line.includes('<ul')) {
        return 'ul';
    }
    return null;
}

function uncommentTemplate(src: string, parentFile: string): string {
    return src.replace(/<!--\(splitmode\)(.+?)-->/gs, (_match: string, group: string) =>
        group.trim().replace('{parent}', encodeURIComponent(parentFile)),
    );
}
