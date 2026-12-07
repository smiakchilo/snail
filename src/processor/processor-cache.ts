import { contentCache } from '../cache/cache.ts';
import { Processor } from './processor.ts';
import type { CacheOptions, ItemSet, OnError, OnLoaded, OnStart } from './processor.ts';
import * as log from '../log/log.ts';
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
            async () => (await contentCache().listItems(itemSet.root)).filter((item) => !this.isExcluded(item)),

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
        return { enabled: true };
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
