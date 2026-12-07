import * as fs from 'fs';
import { createHash } from 'node:crypto';
import * as os from 'os';
import * as path from 'path';
import * as log from './log/log.ts';
import { isNewerThan } from './time.ts';
import type { Span } from './types.ts';
import { activeSettings } from './user.ts';
import { errorMessage, isString } from './utils.ts';

class Storage {
    readonly dir: string;

    constructor(storagePath?: string) {
        this.dir = storagePath || path.join(os.homedir(), '.snail');
    }

    /**
     * Returns the parsed JSON, or the raw text if it is not JSON, or `null` if absent/outdated
     */
    get(key: string, span?: Span | false): unknown {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return null;
        }
        if (span) {
            const timestamp = getTimestamp(fileName, this.dir);
            if (!isNewerThan(timestamp, span)) {
                // The value is outdated
                return null;
            }
        }
        if (fs.lstatSync(fileName).isDirectory()) {
            log.warn(`"${key}" is a directory. A file is expected`);
            return null;
        }
        let content: string;
        try {
            content = fs.readFileSync(fileName, { encoding: 'utf8' });
        } catch (e) {
            log.error(`Could not read data for "${key}"`, errorMessage(e));
            return null;
        }
        return parseContent(content);
    }

    /**
     * Same as `get` for a file key, but non-blocking and with a single open per call, so that many keys can be read
     * in parallel. A directory key is not supported: it yields `null` with a warning
     */
    async getAsync(key: string, span?: Span | false): Promise<unknown> {
        const fileName = this.getName(key);
        let handle: fs.promises.FileHandle;
        try {
            handle = await fs.promises.open(fileName, 'r');
        } catch (e) {
            if (isErrorCode(e, 'ENOENT')) {
                return null;
            }
            if (isErrorCode(e, 'EISDIR')) {
                log.warn(`"${key}" is a directory. A file is expected`);
                return null;
            }
            log.error(`Could not read data for "${key}"`, errorMessage(e));
            return null;
        }
        try {
            const stat = await handle.stat();
            if (stat.isDirectory()) {
                log.warn(`"${key}" is a directory. A file is expected`);
                return null;
            }
            if (span && !isNewerThan(stat.mtimeMs, span)) {
                // The value is outdated
                return null;
            }
            return parseContent(await handle.readFile({ encoding: 'utf8' }));
        } catch (e) {
            log.error(`Could not read data for "${key}"`, errorMessage(e));
            return null;
        } finally {
            await handle.close();
        }
    }

    /**
     * The file or directory for a key. Throws when the key would resolve outside the storage folder (or to the folder
     * itself), which is what a `..` segment in an untrusted item path would do
     */
    getName(key: string): string {
        const fileName = path.join(this.dir, escape(key));
        const relative = path.relative(path.resolve(this.dir), path.resolve(fileName));
        if (!relative) {
            throw new Error(`The storage key "${key}" resolves to the storage folder itself`);
        }
        if (!isInside(relative)) {
            throw new Error(`The storage key "${key}" resolves outside the storage folder`);
        }
        return fileName;
    }

    getTimestamp(key: string): number | null {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            return null;
        }
        return getTimestamp(fileName, this.dir);
    }

    remove(key: string): void {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return;
        }
        try {
            fs.rmSync(fileName, { recursive: true });
        } catch (e) {
            log.error(`Could not remove data for "${key}"`, errorMessage(e));
            return;
        }
        for (const directory of parentDirectories(fileName, this.dir)) {
            try {
                fs.rmdirSync(directory);
            } catch {
                // The directory is not empty
                return;
            }
        }
    }

    async removeAsync(key: string): Promise<void> {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return;
        }
        try {
            await fs.promises.rm(fileName, { recursive: true });
        } catch (e) {
            log.error(`Could not remove data for "${key}"`, errorMessage(e));
            return;
        }
        for (const directory of parentDirectories(fileName, this.dir)) {
            try {
                await fs.promises.rmdir(directory);
            } catch {
                // The directory is not empty
                return;
            }
        }
    }

    set(key: string, value: unknown): void {
        const fileName = this.getName(key);
        const dirName = path.dirname(fileName);
        try {
            if (!fs.existsSync(dirName)) {
                fs.mkdirSync(dirName, { recursive: true });
            }
            const effectiveValue = isString(value) ? value : JSON.stringify(value);
            fs.writeFileSync(fileName, effectiveValue, { encoding: 'utf8' });
        } catch (e) {
            log.error(`Could not set data for "${key}"`, errorMessage(e));
        }
    }

    updateTimestamp(key: string, timestamp: number = Date.now()): void {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return;
        }
        if (!fs.lstatSync(fileName).isDirectory()) {
            log.warn(`"${key}" is a file. A directory is expected`);
            return;
        }
        const metaFileName = path.join(fileName, '.updated');
        try {
            fs.writeFileSync(metaFileName, timestamp.toString(), { encoding: 'utf8' });
        } catch (e) {
            log.error(`Could not set timestamp for ${fileName}`, errorMessage(e));
        }
    }
}

let storage: Storage | undefined;
export function instance(settings?: { storagePath?: string }): Storage {
    if (!storage) {
        storage = new Storage(settings ? settings.storagePath : activeSettings().storagePath);
    }
    return storage;
}

export type { Storage };

/* ---------------
   Service methods
   --------------- */

function getTimestamp(fileName: string, rootDir: string): number | null {
    if (!fs.existsSync(fileName)) {
        return null;
    }
    const stat = fs.lstatSync(fileName);
    if (!stat.isDirectory()) {
        return stat.mtimeMs;
    }
    let effectiveFileName = fileName;
    let metaFileName = path.join(effectiveFileName, '.updated');
    while (!fs.existsSync(metaFileName)) {
        if (effectiveFileName === rootDir) {
            return null;
        }
        effectiveFileName = path.resolve(effectiveFileName, '..');
        metaFileName = path.join(effectiveFileName, '.updated');
    }
    try {
        const metaFileContent = fs.readFileSync(metaFileName, { encoding: 'utf8' }).trim();
        const timestamp = parseInt(metaFileContent, 10);
        if (isNaN(timestamp)) {
            return null;
        }
        return timestamp;
    } catch (e) {
        log.error(`Could not retrieve timestamp for ${fileName}`, errorMessage(e));
        return null;
    }
}

function parseContent(content: string): unknown {
    if (!content.length) {
        return content;
    }
    try {
        return JSON.parse(content);
    } catch {
        return content;
    }
}

function isErrorCode(e: unknown, code: string): boolean {
    return e instanceof Error && (e as NodeJS.ErrnoException).code === code;
}

/**
 * The directories between a removed entry and the storage root, innermost first; the root itself is never included
 */
function parentDirectories(fileName: string, rootDir: string): string[] {
    const root = path.resolve(rootDir);
    const result: string[] = [];
    for (let parent = path.dirname(path.resolve(fileName)); ; parent = path.dirname(parent)) {
        const relative = path.relative(root, parent);
        if (!relative || !isInside(relative)) {
            return result;
        }
        result.push(parent);
    }
}

/**
 * Whether a relative path (as given by `path.relative`) stays below its base; a name that merely starts with dots,
 * such as `..a`, does
 */
function isInside(relative: string): boolean {
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function escape(value: string): string {
    return (value || '_').replace(/[\\/]+/g, '/').replace(/[^A-Za-z0-9-_./~]+/g, '-');
}

/* -------------------------------
   Cache keys of items and servers
   ------------------------------- */

const SAFE_SEGMENT = /^[A-Za-z0-9-_.]+$/;

/**
 * The name of a server in file names: its host, with the port after an underscore when there is one, so that
 * `localhost:4502` and `localhost:4503` do not share a cache folder or a saved session
 */
export function serverName(serverUrl: string): string {
    return new URL(serverUrl).host.replace(':', '_');
}

/**
 * The folder of a server in the cache: `cache/<server name>`
 */
export function cacheRoot(serverUrl: string): string {
    return 'cache/' + serverName(serverUrl);
}

/**
 * The cache path of an item. A name segment made only of letters, digits and `-_.` is kept as it is. Any other
 * segment loses its unusual characters (`-`) and gets `~` and a short hash of the original, so that names that differ
 * only in those characters (`my file`, `my:file`, `my-file`; names without Latin letters) never share a folder. The
 * real path of such an item is kept in a `~path` file next to its `content.json`
 */
export function itemKey(itemPath: string): string {
    return itemPath
        .split('/')
        .map((segment) =>
            !segment || SAFE_SEGMENT.test(segment)
                ? segment
                : `${segment.replace(/[^A-Za-z0-9-_.]+/g, '-')}~${createHash('sha1').update(segment).digest('hex').slice(0, 8)}`,
        )
        .join('/');
}

/**
 * Name of the file that holds the real path of an item whose cache folder name is not its path
 */
export const ITEM_PATH_FILE = '~path';

/**
 * The key of an item's content file under a server's cache folder
 */
export function contentKey(root: string, itemPath: string): string {
    return root + itemKey(itemPath) + '/content.json';
}
