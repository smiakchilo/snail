import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createWorkspace, FIXTURE_REPORT, runCacheScan, seedFixtureDb } from './helpers.ts';

// The db drivers give the same report as the file driver (see e2e-js.test.ts) from the same items. One driver per
// file: the log module keeps process-wide state
const ws = createWorkspace();
await seedFixtureDb(ws, 'db-gzip');
process.env['SNAIL_TEST_STORAGE'] = ws.dir;

test('T-CACHE-DB-E2E: a JavaScript script scans the db-gzip database and produces the expected report', async () => {
    const script = pathToFileURL(resolve(import.meta.dirname, 'fixtures', 'scan-js.js')).href;
    assert.deepEqual(await runCacheScan(script, 'db-gzip'), [...FIXTURE_REPORT].sort());
});
