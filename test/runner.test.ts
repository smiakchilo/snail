import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

const { resolveScript, validateSettings, maxParallelNet, maxParallelDisk } =
    await load<typeof import('../src/user.ts')>('user');

const ws = createWorkspace();
const scriptDir = join(ws.dir, 'scripts');
mkdirSync(scriptDir);
for (const file of ['only-ts.ts', 'only-js.js', 'only-mjs.mjs', 'both.ts', 'both.js']) {
    writeFileSync(join(scriptDir, file), '');
}

test('resolveScript finds .ts and .js scripts by bare name or with an extension', () => {
    assert.deepEqual(resolveScript(join(scriptDir, 'only-ts')), { found: true, path: join(scriptDir, 'only-ts.ts') });
    assert.deepEqual(resolveScript(join(scriptDir, 'only-js')), { found: true, path: join(scriptDir, 'only-js.js') });
    assert.deepEqual(resolveScript(join(scriptDir, 'only-mjs')), {
        found: true,
        path: join(scriptDir, 'only-mjs.mjs'),
    });
    assert.deepEqual(resolveScript(join(scriptDir, 'only-js.js')), {
        found: true,
        path: join(scriptDir, 'only-js.js'),
    });
});

test('resolveScript reports missing and ambiguous scripts', () => {
    assert.deepEqual(resolveScript(join(scriptDir, 'nope')), { found: false, reason: 'not found' });
    const ambiguous = resolveScript(join(scriptDir, 'both'));
    assert.equal(ambiguous.found, false);
    assert.match(ambiguous.found ? '' : ambiguous.reason, /ambiguous: both\.ts, both\.js/);
});

test('the CLI starts on Node type stripping and fails with exit code 1 for an unknown script (no network involved)', () => {
    const app = resolve(import.meta.dirname, '..', 'src', 'app.ts');
    const result = spawnSync(process.execPath, [app, 'no-such-dir/no-such-script'], {
        encoding: 'utf8',
        timeout: 30_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.doesNotMatch(result.stderr, /Warning|Error/);
    assert.match(result.stdout, /no-such-script not found/);
});

test('invalid settings are listed together and stop the run with exit code 1, whichever way the script is given', () => {
    const app = resolve(import.meta.dirname, '..', 'src', 'app.ts');
    const script = ws.writeScript(
        'invalid-settings.mjs',
        `export const settings = { url: '', path: [], maxParallel: 0, maxParallelDisk: 1.5, crxBase: 42 };`,
    );
    const absolute = fileURLToPath(script);
    // The same script by file URL, by absolute path and by a path relative to the current folder
    for (const [argument, cwd] of [
        [script, undefined],
        [absolute, undefined],
        ['invalid-settings.mjs', dirname(absolute)],
    ] as const) {
        const result = spawnSync(process.execPath, [app, argument], { encoding: 'utf8', timeout: 30_000, cwd });
        assert.equal(result.status, 1, result.stdout + result.stderr);
        for (const problem of ['`url`', '`path`', '`maxParallel` must', '`maxParallelDisk` must', '`crxBase` must']) {
            assert.ok(result.stdout.includes(problem), `${problem} in:\n${result.stdout}`);
        }
    }
});

test('parallelism settings: explicit defaults of 16, maxParallel is the old name of maxParallelNet', () => {
    const base = { url: 'http://x', path: '/content' };
    assert.deepEqual(validateSettings({ ...base }), []);
    assert.deepEqual(validateSettings({ ...base, path: ['/content/a', '/content/b'], maxParallelNet: 4 }), []);
    assert.equal(maxParallelNet({ ...base }), 16);
    assert.equal(maxParallelDisk({ ...base }), 16);
    assert.equal(maxParallelNet({ ...base, maxParallel: 5 }), 5);
    assert.equal(maxParallelNet({ ...base, maxParallel: 5, maxParallelNet: 7 }), 7);
    // A script that only sets the old single number keeps it for the cache reads too; the new names are independent
    assert.equal(maxParallelDisk({ ...base, maxParallel: 5 }), 5);
    assert.equal(maxParallelDisk({ ...base, maxParallelNet: 7 }), 16);
    assert.equal(maxParallelDisk({ ...base, maxParallel: 5, maxParallelDisk: 3 }), 3);
});

test('repository browser prefix accepts supported URLs and rejects malformed settings', () => {
    const base = { url: 'http://x', path: '/content' };
    for (const crxBase of ['/bin/browser.html', '/crx/de/index.jsp#', 'https://tools.example/browser#']) {
        assert.deepEqual(validateSettings({ ...base, crxBase }), []);
    }
    for (const crxBase of ['', 'bin/browser.html', '//other.example/browser', 'ftp://host/browser', 'bad value']) {
        assert.match(validateSettings({ ...base, crxBase }).join('\n'), /`crxBase`/);
    }
});

test('fatal app errors are reported and exit nonzero without network access', () => {
    const script = ws.writeScript(
        'fatal.mjs',
        `
export const settings = { url: 'http://fixture.local', path: 'cache:/content/test', storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 1, cacheDriver: 'file' };
export function before() { throw new Error('fatal fixture'); }
`,
    );
    const app = resolve(import.meta.dirname, '..', 'src', 'app.ts');
    const result = spawnSync(process.execPath, [app, script], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Fatal error: fatal fixture/);
});
