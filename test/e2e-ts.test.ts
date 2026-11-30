import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createWorkspace, FIXTURE_REPORT, runCacheScan, seedFixtureCache } from './helpers.ts';

// The runner loads a TypeScript user script exactly like a JavaScript one (see e2e-js.test.ts): same report
const ws = createWorkspace();
seedFixtureCache(ws);
process.env['SNAIL_TEST_STORAGE'] = ws.dir;

test('a TypeScript script produces the expected report, including reference detection through erased types', async () => {
    const script = pathToFileURL(resolve(import.meta.dirname, 'fixtures', 'scan-ts.ts')).href;
    assert.deepEqual(await runCacheScan(script), [...FIXTURE_REPORT].sort());
});
