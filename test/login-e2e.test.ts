import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { createWorkspace } from './helpers.ts';

// The form login (`settings.auth`) in the real CLI process. The CLI is started as a child process because the
// login used to stall in any process that does not import `node:http` statically, which this test file would hide
interface Seen {
    method: string;
    url: string;
    cookie: string | null;
    body: string;
}

const serverCode = `
const seen = [];
const s = require('node:http').createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
        if (req.url === '/__seen') return res.end(JSON.stringify(seen));
        seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie || null, body: Buffer.concat(chunks).toString('utf8') });
        if (req.method === 'POST') res.setHeader('Set-Cookie', ['other=1; Path=/', 'login-token=abc123; Path=/']);
        else if (req.url === '/content/test.1.json') return res.end(JSON.stringify({ 'jcr:primaryType': 'cq:Page' }));
        else if (req.url === '/content/test/_jcr_content.-1.json') return res.end(JSON.stringify({ 'jcr:primaryType': 'cq:PageContent' }));
        else res.statusCode = 404;
        res.end();
    });
});
console.log('mock server starting');
s.listen(0, '127.0.0.1', () => process.send(s.address().port));
`;

const server: ChildProcess = spawn(process.execPath, ['-e', serverCode], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
});
after(() => {
    server.kill();
});
const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', (code, signal) =>
        reject(new Error(`Mock server exited before announcing its port (code ${code}, signal ${signal})`)),
    );
    server.once('message', (message: unknown) => {
        if (typeof message !== 'number' || !Number.isInteger(message) || message < 1 || message > 65535) {
            reject(new Error('Mock server sent an invalid port'));
            return;
        }
        resolve(message);
    });
});

test('the CLI logs in with settings.auth and sends the session cookie afterwards', async () => {
    const ws = createWorkspace();
    const scriptUrl = ws.writeScript(
        'login.mjs',
        `export const settings = {
    url: 'http://127.0.0.1:${port}', path: '/content/test', auth: 'user:pa:ss',
    storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 2, format: 'csv', cacheDriver: 'file',
};
export function page() {}
`,
    );
    const app = fileURLToPath(new URL('../src/app.ts', import.meta.url));
    const child = spawn(process.execPath, [app, scriptUrl, '--no-open'], {
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, output);

    const seen = (await (await fetch(`http://127.0.0.1:${port}/__seen`)).json()) as Seen[];
    const login = seen.find((r) => r.method === 'POST');
    assert.ok(login, 'the login request reached the server');
    assert.match(login.url, /j_security_check$/);
    assert.match(login.body, /name="j_username"\r\n\r\nuser\r\n/);
    assert.match(login.body, /name="j_password"\r\n\r\npa:ss\r\n/);
    const probe = seen.find((r) => r.url === '/crx/de/index.jsp');
    assert.equal(probe?.cookie, 'login-token=abc123; Path=/');
});
