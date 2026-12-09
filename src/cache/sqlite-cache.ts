import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import * as log from '../log/log.ts';
import { parseContent, serverName } from '../storage.ts';
import { isNewerThan } from '../time.ts';
import type { Span } from '../types.ts';
import { errorMessage, isString } from '../utils.ts';
import type { CacheDriverName, ContentCache } from './cache.ts';

export const SCHEMA_VERSION = 2;

// The body of an item that was listed but not downloaded yet. It is never content: reads treat it as absent
const PENDING = '{"_pending":true}';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS content (
    id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, body TEXT NOT NULL, updated INTEGER NOT NULL, listed INTEGER
);
CREATE TABLE IF NOT EXISTS listed_roots (root TEXT PRIMARY KEY, listed INTEGER NOT NULL);
`;

interface Statements {
    readItem: StatementSync;
    writeItem: StatementSync;
    listAll: StatementSync;
    listSubtree: StatementSync;
    listedAll: StatementSync;
    listedSubtree: StatementSync;
    markListed: StatementSync;
    readCoverage: StatementSync;
    writeCoverage: StatementSync;
}

/**
 * All items and lists of a server in one SQLite file: `cache/<server name>.sqlite` (driver `db`, item content as
 * text) or `cache/<server name>.gz.sqlite` (driver `db-gzip`, item content gzip-compressed). The two are separate
 * caches. The database is opened on first use (or by `open()`), so that an offline scan without a database does not
 * create one
 */
export class SqliteCache implements ContentCache {
    readonly driver: CacheDriverName;
    readonly location: string;
    private readonly compress: boolean;
    private readonly fileCacheDir: string;
    private db: DatabaseSync | undefined;
    private statements: Statements | undefined;
    private readonly closeOnExit = (): void => this.close();

    constructor(storageDir: string, serverUrl: string, compress = false) {
        this.compress = compress;
        this.driver = compress ? 'db-gzip' : 'db';
        this.location = path.join(storageDir, 'cache', serverName(serverUrl) + (compress ? '.gz.sqlite' : '.sqlite'));
        this.fileCacheDir = path.join(storageDir, 'cache', serverName(serverUrl));
    }

    /**
     * Opens the database now, so that one that cannot be used fails the run before any item is processed
     */
    open(): void {
        this.prepared();
    }

    async readItem(itemPath: string, maxAge?: Span | false): Promise<unknown> {
        assertStorable(itemPath);
        const row = this.prepared().readItem.get(itemPath);
        const body = row?.['body'];
        if (!row || body === PENDING || !(typeof body === 'string' || body instanceof Uint8Array)) {
            return null;
        }
        if (maxAge && !isNewerThan(Number(row['updated']), maxAge)) {
            return null;
        }
        return parseContent(typeof body === 'string' ? body : gunzipSync(body).toString('utf8'));
    }

    writeItem(itemPath: string, content: unknown): void {
        assertStorable(itemPath);
        const effective = content || '{}';
        try {
            const text = isString(effective) ? effective : JSON.stringify(effective);
            this.prepared().writeItem.run(itemPath, this.compress ? gzipSync(text) : text, Date.now());
        } catch (e) {
            log.error(`Could not set data for "${itemPath}"`, errorMessage(e));
        }
    }

    async listItems(root: string): Promise<string[]> {
        if (!this.db && !fs.existsSync(this.location)) {
            throw new Error(this.missingMessage());
        }
        const prefix = root.replace(/\/+$/, '');
        const { listAll, listSubtree } = this.prepared();
        const rows = prefix
            ? listSubtree.all({ root: prefix, from: prefix + '/', to: prefix + '0', pending: PENDING })
            : listAll.all(PENDING);
        return rows.map((row) => String(row['path'])).sort(compareDepthFirst);
    }

    /**
     * The list of a root is its subtree among the listed items, as of the freshest listing of the root or of one of
     * its ancestors. A root that no fresh listing covers has no list, even if some of its items are cached
     */
    readList(root: string, maxAge: Span): unknown {
        const { readCoverage, listedAll, listedSubtree } = this.prepared();
        let since = 0;
        for (const candidate of coverageRoots(root)) {
            const listed = Number(readCoverage.get(candidate)?.['listed']);
            if (listed > since && (!maxAge || isNewerThan(listed, maxAge))) {
                since = listed;
            }
        }
        if (!since) {
            return null;
        }
        const prefix = root.replace(/\/+$/, '');
        const rows = prefix
            ? listedSubtree.all({ root: prefix, from: prefix + '/', to: prefix + '0', since })
            : listedAll.all(since);
        return rows.length ? rows.map((row) => String(row['path'])).sort(compareDepthFirst) : null;
    }

    /**
     * Marks every item as listed now, adding a body-less entry for an item that is not cached, and records the root as
     * listed. An item that was cached keeps its content and its age
     */
    writeList(root: string, items: string[]): void {
        const { markListed, writeCoverage } = this.prepared();
        const db = this.connection();
        const now = Date.now();
        try {
            db.exec('BEGIN');
            for (const item of items) {
                markListed.run(item, PENDING, now, now);
            }
            writeCoverage.run(root.replace(/\/+$/, ''), now);
            db.exec('COMMIT');
        } catch (e) {
            try {
                db.exec('ROLLBACK');
            } catch {
                // The transaction is already gone
            }
            log.error(`Could not set the list of "${root}"`, errorMessage(e));
        }
    }

    close(): void {
        process.off('exit', this.closeOnExit);
        const db = this.db;
        this.db = undefined;
        this.statements = undefined;
        try {
            db?.close();
        } catch {
            // Nothing is left to do for a cache that is going away
        }
    }

    private prepared(): Statements {
        if (!this.statements) {
            this.statements = this.openDatabase();
        }
        return this.statements;
    }

    private connection(): DatabaseSync {
        this.prepared();
        if (!this.db) {
            throw new Error(`The cache database ${this.location} is closed`);
        }
        return this.db;
    }

    private openDatabase(): Statements {
        let db: DatabaseSync | undefined;
        try {
            fs.mkdirSync(path.dirname(this.location), { recursive: true });
            db = new (loadSqlite().DatabaseSync)(this.location);
            db.exec('PRAGMA busy_timeout = 5000');
            db.exec('PRAGMA journal_mode = WAL');
            db.exec('PRAGMA synchronous = NORMAL');
            db.exec(SCHEMA);
            validateMetadata(db, this.compress);
            const statements: Statements = {
                readItem: db.prepare('SELECT body, updated FROM content WHERE path = ?'),
                writeItem: db.prepare(
                    'INSERT INTO content (path, body, updated) VALUES (?, ?, ?) ' +
                        'ON CONFLICT(path) DO UPDATE SET body = excluded.body, updated = excluded.updated',
                ),
                listAll: db.prepare('SELECT path FROM content WHERE body <> ?'),
                listSubtree: db.prepare(
                    'SELECT path FROM content WHERE (path = :root OR (path >= :from AND path < :to)) AND body <> :pending',
                ),
                listedAll: db.prepare('SELECT path FROM content WHERE listed >= ?'),
                listedSubtree: db.prepare(
                    'SELECT path FROM content WHERE (path = :root OR (path >= :from AND path < :to)) AND listed >= :since',
                ),
                markListed: db.prepare(
                    'INSERT INTO content (path, body, updated, listed) VALUES (?, ?, ?, ?) ' +
                        'ON CONFLICT(path) DO UPDATE SET listed = excluded.listed',
                ),
                readCoverage: db.prepare('SELECT listed FROM listed_roots WHERE root = ?'),
                writeCoverage: db.prepare(
                    'INSERT INTO listed_roots (root, listed) VALUES (?, ?) ' +
                        'ON CONFLICT(root) DO UPDATE SET listed = excluded.listed',
                ),
            };
            this.db = db;
            process.once('exit', this.closeOnExit);
            return statements;
        } catch (e) {
            try {
                db?.close();
            } catch {
                // The original error is the one to report
            }
            throw new Error(
                `Could not use the cache database ${this.location}: ${errorMessage(e)}. ` +
                    "Set cacheDriver: 'file' in the script settings to use the file cache instead",
            );
        }
    }

    private missingMessage(): string {
        const hint = fs.existsSync(this.fileCacheDir)
            ? ` A file cache of this server exists at ${this.fileCacheDir}; set cacheDriver: 'file' in the script settings to read it`
            : '';
        return `There is no cache database ${this.location}, so there is nothing to scan offline.${hint}`;
    }
}

function validateMetadata(db: DatabaseSync, compress: boolean): void {
    const compression = compress ? 'gzip' : 'none';
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('compression', ?)").run(compression);
    const stored = db.prepare("SELECT value FROM meta WHERE key = 'compression'").get()?.['value'];
    if (stored !== compression) {
        throw new Error(`it holds ${String(stored)} item content, not ${compression}`);
    }
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
    const version = Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.['value']);
    if (!(version <= SCHEMA_VERSION)) {
        throw new Error(
            `its schema version is ${version}, newer than the ${SCHEMA_VERSION} that this version understands`,
        );
    }
    if (version < SCHEMA_VERSION) {
        upgradeSchema(db);
    }
}

/**
 * Version 1 kept a list of item paths per scan root in a `lists` table and had no `listed` column. Those lists are
 * dropped: the next run lists once more, and the cached item content stays
 */
function upgradeSchema(db: DatabaseSync): void {
    const hasListed = db
        .prepare('PRAGMA table_info(content)')
        .all()
        .some((column) => column['name'] === 'listed');
    if (!hasListed) {
        db.exec('ALTER TABLE content ADD COLUMN listed INTEGER');
    }
    db.exec('DROP TABLE IF EXISTS lists');
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
}

/**
 * The root and its ancestors, nearest first, ending with the empty root of everything
 */
function coverageRoots(root: string): string[] {
    const roots: string[] = [];
    let current = root.replace(/\/+$/, '');
    for (;;) {
        roots.push(current);
        const slash = current.lastIndexOf('/');
        if (slash < 0) {
            return roots;
        }
        current = current.slice(0, slash);
    }
}

/**
 * A `..` segment has no meaning in the database, but the file driver refuses such paths, so this one does too
 */
function assertStorable(itemPath: string): void {
    if (itemPath.split('/').includes('..')) {
        throw new Error(`The item path "${itemPath}" contains a ".." segment`);
    }
}

/**
 * Each item before its children, siblings in the order of their character codes, so that `/a/b` and everything below
 * it come before `/a/b-c`
 */
function compareDepthFirst(a: string, b: string): number {
    const left = a.split('/');
    const right = b.split('/');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const l = left[i] as string;
        const r = right[i] as string;
        if (l !== r) {
            return l < r ? -1 : 1;
        }
    }
    return left.length - right.length;
}

// `node:sqlite` is loaded only when the db driver is used. Node 22 prints an experimental warning on load, which is
// hidden here and only here
function loadSqlite(): typeof import('node:sqlite') {
    const emit = process.emitWarning;
    // A justified cast: `emitWarning` is overloaded, and this wrapper passes every argument through unchanged
    process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
        const text = isString(warning) ? warning : warning.message;
        if (!text.includes('SQLite is an experimental feature')) {
            (emit as (...all: unknown[]) => void).call(process, warning, ...args);
        }
    }) as typeof process.emitWarning;
    try {
        return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    } finally {
        process.emitWarning = emit;
    }
}
