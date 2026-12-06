import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { createWorkspace, load, srcUrl } from './helpers.ts';

// KI-24: command-line options. The end-to-end run is offline: `cache:` content, no browser, and no request at all
const { parseArguments } = await load<typeof import('../src/cli.ts')>('cli');
const { isExecuted } = await load<typeof import('../src/utils.ts')>('utils');

test('parseArguments: the script is the first plain argument, --no-open turns the browser off', () => {
    assert.deepEqual(parseArguments(['project/x']), { script: 'project/x', open: true, unknown: [] });
    assert.deepEqual(parseArguments(['project/x', '--no-open']), { script: 'project/x', open: false, unknown: [] });
    assert.deepEqual(parseArguments(['--no-open', 'project/x']), { script: 'project/x', open: false, unknown: [] });
    assert.deepEqual(parseArguments([]), { open: true, unknown: [] });
});

test('parseArguments: unknown options are reported instead of being taken for the script', () => {
    assert.deepEqual(parseArguments(['--noopen', 'project/x', '--fast']), {
        script: 'project/x',
        open: true,
        unknown: ['--noopen', '--fast'],
    });
});

const requests: string[] = [];
const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    res.statusCode = 500;
    res.end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

async function runOffline(direct: boolean): Promise<void> {
    requests.length = 0;
    const ws = createWorkspace();
    ws.putContent('127.0.0.1', 'content/test/home', { 'jcr:primaryType': 'cq:PageContent', 'jcr:title': 'Home' });
    const scriptUrl = ws.writeScript(
        'no-open.mjs',
        `
import * as log from ${JSON.stringify(srcUrl('log/log'))};
${direct ? `import { autorun } from ${JSON.stringify(srcUrl('autorun'))};\nautorun(import.meta.url);` : ''}
export const settings = {
    url: ${JSON.stringify(baseUrl)}, path: 'cache:/content/test',
    storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 2, format: 'csv',
};
export function page(src) { log.cell('Page', src.getPath()); }
`,
    );
    const appPath = fileURLToPath(new URL('../src/app.ts', import.meta.url));
    const args = direct ? [fileURLToPath(scriptUrl), '--no-open'] : [appPath, scriptUrl, '--no-open'];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));

    assert.equal(code, 0, output);
    assert.ok(output.indexOf('Retrieving cached data...') >= 0, output);
    assert.ok(output.indexOf('Scanning') > output.indexOf('Retrieving cached data...'), output);
    const reportPath = output
        .split(/\r?\n/)
        .find((line) => /\.csv$/.test(line.trim()))
        ?.trim();
    assert.ok(reportPath, `the report path is printed:\n${output}`);
    assert.ok(existsSync(reportPath));
    assert.match(readFileSync(reportPath, 'utf8'), /\/content\/test\/home/);
    assert.deepEqual(requests, []);
}

test('T-APP-NO-OPEN: --no-open prints the report path and exits 0; a cache: run makes no request', () =>
    runOffline(false));

test('T-APP-NO-OPEN: a script started directly (autorun) passes --no-open on to the runner', () => runOffline(true));

test('KI-38: isExecuted recognises the entry script however its path is spelled', () => {
    const ws = createWorkspace();
    const realDir = join(ws.dir, 'real');
    mkdirSync(realDir);
    writeFileSync(join(realDir, 'x.mjs'), '');
    const linkDir = join(ws.dir, 'link');
    symlinkSync(realDir, linkDir, 'junction');
    const entry = process.argv[1];
    try {
        process.argv[1] = join(linkDir, 'x.mjs');
        assert.equal(isExecuted(pathToFileURL(join(realDir, 'x.mjs')).href), true);
        assert.equal(isExecuted(pathToFileURL(join(realDir, 'y.mjs')).href), false);
        assert.equal(isExecuted(undefined), false);
    } finally {
        process.argv[1] = entry as string;
    }
});
