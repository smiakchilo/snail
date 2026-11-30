import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

const { resolveScript } = await load<typeof import('../src/user.ts')>('user');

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

test('the CLI starts on Node type stripping and fails softly for an unknown script (no network involved)', () => {
    const app = resolve(import.meta.dirname, '..', 'src', 'app.ts');
    const result = spawnSync(process.execPath, [app, 'no-such-dir/no-such-script'], {
        encoding: 'utf8',
        timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Warning|Error/);
    assert.match(result.stdout, /no-such-script not found/);
});

test('fatal app errors are reported and exit nonzero without network access', () => {
    const script = ws.writeScript(
        'fatal.mjs',
        `
export const settings = { url: 'http://fixture.local', path: 'cache:/content/test', storagePath: ${JSON.stringify(ws.dir)}, maxParallel: 1 };
export function before() { throw new Error('fatal fixture'); }
`,
    );
    const app = resolve(import.meta.dirname, '..', 'src', 'app.ts');
    const result = spawnSync(process.execPath, [app, script], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Fatal error: fatal fixture/);
});
