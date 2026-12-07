import fs from 'node:fs';
import path from 'path';
import { Processor } from './processor.ts';
import type { CacheOptions, ItemSet, OnError, OnLoaded, OnStart } from './processor.ts';
import * as log from '../log/log.ts';
import * as storage from '../storage.ts';
import { maxParallelDisk } from '../user.ts';

export class CacheProcessor extends Processor {
    private readonly prefetched = new Map<string, Promise<unknown>>();

    override async processItems(
        itemSet: ItemSet,
        onStart: OnStart,
        onLoaded: OnLoaded,
        onError: OnError,
    ): Promise<void> {
        const cacheOptions = this.contentCacheOptions();
        const items = await log.withSpinner(
            async () =>
                (
                    await listCachedItems(
                        path.join(storage.instance().dir, cacheOptions.root, storage.itemKey(itemSet.root)),
                        path.join(storage.instance().dir, cacheOptions.root),
                    )
                ).filter((item) => !this.isExcluded(item)),
            'Retrieving cached data...',
        );
        // Files are read ahead in parallel, while items still reach the script one at a time and in directory order
        const readAhead = maxParallelDisk(this.settings);
        let prefetchedCount = 0;
        for (let i = 0; i < items.length && !this.isStopped(); i++) {
            for (; prefetchedCount < Math.min(i + 1 + readAhead, items.length); prefetchedCount++) {
                const item = items[prefetchedCount] as string;
                const read = super.readCached(item, cacheOptions);
                // A read that fails before its turn must not become an unhandled rejection; it is reported in turn
                read.catch(() => {});
                this.prefetched.set(item, read);
            }
            await this.processItem(items[i] as string, cacheOptions, onStart, onLoaded, onError);
        }
    }

    // An offline scan reads every item from the cache, whatever `cacheResourceContent` says
    protected override contentCacheOptions(): CacheOptions {
        return { enabled: true, root: storage.cacheRoot(this.settings.url) };
    }

    protected override readCached(item: string, cacheOptions: CacheOptions): Promise<unknown> {
        const read = this.prefetched.get(item);
        if (read) {
            this.prefetched.delete(item);
            return read;
        }
        return super.readCached(item, cacheOptions);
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
            const hasRealPath = entries.some((other) => other.name === storage.ITEM_PATH_FILE && other.isFile());
            const realPath = hasRealPath ? await readRealPath(path.join(dir, storage.ITEM_PATH_FILE)) : undefined;
            return [
                realPath !== undefined && storage.itemKey(realPath) === '/' + folderPath ? realPath : '/' + folderPath,
            ];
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
