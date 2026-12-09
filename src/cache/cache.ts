import * as storage from '../storage.ts';
import type { Span } from '../types.ts';
import { activeSettings } from '../user.ts';
import { FileCache } from './file-cache.ts';
import { SqliteCache } from './sqlite-cache.ts';

export type CacheDriverName = 'file' | 'db' | 'db-gzip';

/**
 * Where the content of items and the lists of item paths are cached. Callers pass real AEM paths; how a driver spells
 * them is internal
 */
export interface ContentCache {
    readonly driver: CacheDriverName;
    /**
     * Where the cache of the active server lives, for the run header
     */
    readonly location: string;
    /**
     * Opens the cache now, so that one that cannot be used fails the run before any item is processed. Other methods
     * open it on demand
     */
    open(): void;
    /**
     * Parsed JSON, the raw text if it is not JSON, or `null` if the item is absent or older than `maxAge`. A hit does
     * not refresh the age. Rejects for an item path the driver cannot store
     */
    readItem(itemPath: string, maxAge?: Span | false): Promise<unknown>;
    /**
     * Stores the raw download. Failures are logged and swallowed; an item path the driver cannot store throws
     */
    writeItem(itemPath: string, content: unknown): void;
    /**
     * The real paths of the items cached at or below `root` (the root itself when it is cached), for offline scans
     */
    listItems(root: string): Promise<string[]>;
    /**
     * The cached list of item paths of a scan root, or `null` if absent or older than `maxAge`. The db drivers derive
     * it from a listing of the root or of an ancestor, so a sub-root of a listed root has a list as well
     */
    readList(root: string, maxAge: Span): unknown;
    /**
     * Stores the list of item paths of a scan root. Failures are logged and swallowed
     */
    writeList(root: string, items: string[]): void;
    close(): void;
}

// Without a selection (the test harness bypasses `app.ts`) the product default applies
let selected: CacheDriverName = 'db-gzip';
let current: { cache: ContentCache; driver: CacheDriverName; url: string } | undefined;

/**
 * Chooses the driver used by `contentCache()`. Call it before the first cache access: `app.ts` does it from the
 * user-script settings
 */
export function selectCacheDriver(name: CacheDriverName): void {
    selected = name;
}

/**
 * The process-wide cache of the active server, opened on first use
 */
export function contentCache(): ContentCache {
    const { url } = activeSettings();
    if (!current || current.driver !== selected || current.url !== url) {
        current?.cache.close();
        const store = storage.instance();
        const cache =
            selected === 'file' ? new FileCache(store, url) : new SqliteCache(store.dir, url, selected === 'db-gzip');
        current = { cache, driver: selected, url };
    }
    return current.cache;
}

/**
 * Whether a value is a valid cache driver name
 * @param value The value to check
 */
export function isCacheDriverName(value: unknown): value is CacheDriverName {
    return ['file', 'db', 'db-gzip'].some((name) => name === value);
}
