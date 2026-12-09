import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load, srcUrl } from './helpers.ts';

// The db driver: item order, schema guard, missing database, and two processes sharing one database
const ws = createWorkspace();
const url = 'http://fixture.local';
const { SqliteCache, SCHEMA_VERSION } = await load<typeof import('../src/cache/sqlite-cache.ts')>('cache/sqlite-cache');
const page = { 'jcr:primaryType': 'cq:PageContent' };

test('T-CACHE-DB-SUBTREE: the root comes first, each item before its children, siblings by character code', async () => {
    const cache = new SqliteCache(join(ws.dir, 'subtree'), url);
    for (const path of ['/c/a-b', '/c/a/b/c', '/c/a/b', '/c/a', '/c/ab', '/c/a0', '/c', '/d', '/c/a/b-c']) {
        cache.writeItem(path, page);
    }
    assert.deepEqual(await cache.listItems('/c/a'), ['/c/a', '/c/a/b', '/c/a/b/c', '/c/a/b-c']);
    assert.deepEqual(await cache.listItems('/c'), [
        '/c',
        '/c/a',
        '/c/a/b',
        '/c/a/b/c',
        '/c/a/b-c',
        '/c/a-b',
        '/c/a0',
        '/c/ab',
    ]);
    assert.deepEqual(await cache.listItems('/c/'), await cache.listItems('/c'), 'a trailing slash changes nothing');
    cache.close();
});

test('T-CACHE-DB-SCHEMA: a database of a newer version is refused with a hint to use the file cache', async () => {
    const dir = join(ws.dir, 'schema');
    const first = new SqliteCache(dir, url);
    first.open();
    first.close();
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(first.location);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION + 1));
    db.close();

    const cache = new SqliteCache(dir, url);
    assert.throws(
        () => cache.open(),
        (error: Error) => {
            assert.ok(error.message.includes(first.location), error.message);
            assert.match(error.message, /newer/);
            assert.match(error.message, /cacheDriver: 'file'/);
            return true;
        },
    );
    await assert.rejects(cache.readItem('/x'), /cacheDriver: 'file'/);
});

test('T-CACHE-DB-UPGRADE: a version 1 database keeps its content, loses its old lists and gains listing support', async () => {
    const dir = join(ws.dir, 'upgrade');
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const legacy = new SqliteCache(dir, url);
    mkdirSync(dirname(legacy.location), { recursive: true });
    const db = new DatabaseSync(legacy.location);
    db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE content (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, body TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE lists (id INTEGER PRIMARY KEY, root TEXT NOT NULL UNIQUE, items TEXT NOT NULL, updated INTEGER NOT NULL);
        INSERT INTO meta VALUES ('compression', 'none'), ('schema_version', '1');
        INSERT INTO content (path, body, updated) VALUES ('/c/old', '{"jcr:primaryType":"cq:PageContent"}', ${Date.now()});
        INSERT INTO lists (root, items, updated) VALUES ('/c', '["/c/old"]', ${Date.now()});
    `);
    db.close();

    const cache = new SqliteCache(dir, url);
    assert.deepEqual(await cache.readItem('/c/old'), page);
    assert.equal(cache.readList('/c', '1d'), null, 'the old list is gone, so the root is listed again');
    cache.writeList('/c', ['/c/old', '/c/new']);
    assert.deepEqual(cache.readList('/c/', '1d'), ['/c/new', '/c/old']);
    assert.deepEqual(await cache.listItems('/c'), ['/c/old'], 'an offline scan sees only downloaded content');
    cache.close();
});

test('T-CACHE-DB-MISSING: an offline scan without a database names the file and an existing file cache', async () => {
    const dir = join(ws.dir, 'missing');
    await assert.rejects(new SqliteCache(dir, url).listItems('/content'), (error: Error) => {
        assert.ok(error.message.includes(join(dir, 'cache', 'fixture.local.sqlite')), error.message);
        assert.doesNotMatch(error.message, /file cache/);
        return true;
    });
    ws.putContent('fixture.local', 'content/old', page);
    const withFiles = new SqliteCache(ws.dir, url);
    await assert.rejects(withFiles.listItems('/content'), /file cache of this server exists.*cacheDriver: 'file'/s);
    await assert.rejects(withFiles.listItems('/content'), /nothing to scan offline/);
});

test('T-CACHE-DB-TWO-PROCESSES: two processes write the same host at the same time without errors', async () => {
    const dir = join(ws.dir, 'shared');
    const code = `
const { SqliteCache } = await import(${JSON.stringify(srcUrl('cache/sqlite-cache'))});
const [, dir, name] = process.argv;
const cache = new SqliteCache(dir, ${JSON.stringify(url)});
for (let i = 0; i < 300; i++) {
    cache.writeItem('/content/shared/' + name + '/' + i, { 'jcr:primaryType': 'cq:PageContent', i });
    if ((await cache.readItem('/content/shared/' + name + '/' + i)) === null) {
        throw new Error('item ' + i + ' was not stored');
    }
}
cache.close();
`;
    const run = (name: string) =>
        new Promise<{ code: number | null; output: string }>((resolve) => {
            const child = spawn(process.execPath, ['--input-type=module', '-e', code, dir, name], {
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            let output = '';
            child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
            child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
            child.on('exit', (exitCode) => resolve({ code: exitCode, output }));
        });
    const results = await Promise.all([run('one'), run('two')]);
    for (const result of results) {
        assert.equal(result.code, 0, result.output);
        assert.equal(result.output.trim(), '', result.output);
    }
    const cache = new SqliteCache(dir, url);
    assert.equal((await cache.listItems('/content/shared')).length, 600);
    cache.close();
});

test('T-CACHE-DB-GZIP: db-gzip stores compressed content in its own file, apart from the db cache', async () => {
    const dir = join(ws.dir, 'gzip');
    const plain = new SqliteCache(dir, url);
    const packed = new SqliteCache(dir, url, true);
    assert.equal(packed.driver, 'db-gzip');
    assert.notEqual(packed.location, plain.location);
    const big = { 'jcr:primaryType': 'cq:PageContent', text: 'lorem ipsum '.repeat(50000) };
    plain.writeItem('/content/x', big);
    packed.writeItem('/content/x', big);
    assert.deepEqual(await packed.readItem('/content/x'), big);
    assert.deepEqual(await plain.readItem('/content/x'), big);
    plain.close();
    packed.close();
    assert.ok(statSync(packed.location).size < statSync(plain.location).size / 5, 'the packed file is much smaller');
});

test('T-CACHE-DB-GZIP: a database that holds the other kind of content is refused', () => {
    const dir = join(ws.dir, 'gzip-mismatch');
    const packed = new SqliteCache(dir, url, true);
    packed.open();
    packed.close();
    copyFileSync(packed.location, new SqliteCache(dir, url).location);
    assert.throws(() => new SqliteCache(dir, url).open(), /holds gzip item content, not none/);
});
