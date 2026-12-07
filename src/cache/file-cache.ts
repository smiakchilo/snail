import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Storage } from '../storage.ts';
import { serverName } from '../storage.ts';
import type { Span } from '../types.ts';
import type { CacheDriverName, ContentCache } from './cache.ts';

const SAFE_SEGMENT = /^[A-Za-z0-9-_.]+$/;

/**
 * Name of the file that holds the real path of an item whose cache folder name is not its path
 */
export const ITEM_PATH_FILE = '~path';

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
 * The key of an item's content file under a server's cache folder
 */
export function contentKey(root: string, itemPath: string): string {
    return root + itemKey(itemPath) + '/content.json';
}

/**
 * One small file per item (`cache/<host>/<item path>/content.json`) and one file per list
 * (`cache/<host>/.lists/<root>.json`), through the generic file store
 */
export class FileCache implements ContentCache {
    readonly driver: CacheDriverName = 'file';
    readonly location: string;
    private readonly storage: Storage;
    private readonly root: string;

    constructor(storage: Storage, serverUrl: string) {
        this.storage = storage;
        this.root = cacheRoot(serverUrl);
        this.location = path.join(storage.dir, this.root);
    }

    open(): void {}

    readItem(itemPath: string, maxAge?: Span | false): Promise<unknown> {
        return this.storage.getAsync(contentKey(this.root, itemPath), maxAge);
    }

    writeItem(itemPath: string, content: unknown): void {
        this.storage.set(contentKey(this.root, itemPath), content || '{}');
        // An item whose folder name is not its path keeps its real path next to the content, for offline scans
        const itemFolder = this.root + itemKey(itemPath);
        if (itemFolder !== this.root + itemPath) {
            this.storage.set(itemFolder + '/' + ITEM_PATH_FILE, itemPath);
        }
    }

    listItems(root: string): Promise<string[]> {
        return listCachedItems(
            path.join(this.storage.dir, this.root, itemKey(root)),
            path.join(this.storage.dir, this.root),
        );
    }

    readList(root: string, maxAge: Span): unknown {
        return this.storage.get(this.listKey(root), maxAge);
    }

    writeList(root: string, items: string[]): void {
        this.storage.set(this.listKey(root), items);
    }

    close(): void {}

    private listKey(root: string): string {
        return this.root + '/.lists/' + root.replace(/^[\\/]/, '').replace(/[\\/]+/g, '-') + '.json';
    }
}

/**
 * Lists the item paths that have a cached `content.json` under `dir`, depth-first in directory order. Directories are
 * read in parallel. The path of an item is the folder path, unless the folder holds a `~path` file with the real
 * path (for names that the cache folder cannot spell) that agrees with the folder
 */
async function listCachedItems(dir: string, hostDir: string): Promise<string[]> {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    const nested = await Promise.all(
        entries.map(async (entry): Promise<string[]> => {
            const name = path.join(dir, entry.name);
            const isDirectory = entry.isSymbolicLink()
                ? (await fs.promises.stat(name)).isDirectory()
                : entry.isDirectory();
            if (isDirectory) {
                return listCachedItems(name, hostDir);
            }
            if (entry.name !== 'content.json') {
                return [];
            }
            const folderPath = path.relative(hostDir, dir).split(path.sep).join('/');
            if (!folderPath || folderPath.startsWith('..')) {
                return [];
            }
            const hasRealPath = entries.some((other) => other.name === ITEM_PATH_FILE && other.isFile());
            const realPath = hasRealPath ? await readRealPath(path.join(dir, ITEM_PATH_FILE)) : undefined;
            return [realPath !== undefined && itemKey(realPath) === '/' + folderPath ? realPath : '/' + folderPath];
        }),
    );
    return nested.flat();
}

async function readRealPath(file: string): Promise<string | undefined> {
    try {
        const text = (await fs.promises.readFile(file, 'utf8')).trim();
        return text.startsWith('/') ? text : undefined;
    } catch {
        return undefined;
    }
}
