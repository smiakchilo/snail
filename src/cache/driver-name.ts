export type CacheDriverName = 'file' | 'db' | 'db-gzip';

export const CACHE_DRIVER_NAMES: readonly CacheDriverName[] = ['file', 'db', 'db-gzip'];

export function isCacheDriverName(value: unknown): value is CacheDriverName {
    return CACHE_DRIVER_NAMES.some((name) => name === value);
}
