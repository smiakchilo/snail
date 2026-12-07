import { contentCache } from '../cache/cache.ts';
import * as log from '../log/log.ts';
import { Timer } from '../time.ts';
import type { Listing, Settings } from '../types.ts';
import { activeSettings } from '../user.ts';
import { isString } from '../utils.ts';

/**
 * Whether the items under the root are DAM assets rather than pages. Both listers use this rule
 */
export function isAssetRoot(path: string): boolean {
    return path.startsWith('/content/dam');
}

export class Lister {
    readonly settings: Settings;

    constructor() {
        this.settings = activeSettings();
    }

    async getListing(authenticated: boolean): Promise<Listing> {
        const paths = Array.isArray(this.settings.path) ? this.settings.path : [this.settings.path];
        const timer = new Timer();
        const listing: Listing = {};

        for (const path of paths) {
            if (this.settings.cacheResourceList) {
                const cachedList = contentCache().readList(path, this.settings.cacheResourceList);
                if (Array.isArray(cachedList) && cachedList.length && cachedList.every(isString)) {
                    log.debug(`Using ${cachedList.length} item(-s) from the cached list of ${path}`);
                    listing[path] = cachedList;
                    continue;
                }
            }
            if (!authenticated) {
                continue;
            }

            const newList = await this.prepareList(path);
            if (this.settings.cacheResourceList && newList && newList.length) {
                contentCache().writeList(path, newList);
            }
            listing[path] = newList;
        }

        const totalItems = Object.values(listing).reduce((acc, list) => acc + list.length, 0);
        log.debug(`Listed ${totalItems} item(-s) in ${timer.elapsed()}`);
        return listing;
    }

    /**
     * Lists the paths of all items (pages or assets) under the root
     */
    async prepareList(_path: string): Promise<string[]> {
        throw new Error('Must implement in a subclass');
    }

    /**
     * The root to list: the given path, or the first configured one
     */
    protected effectivePath(path: string): string {
        if (path) {
            return path;
        }
        const configured = this.settings.path;
        return (Array.isArray(configured) ? configured[0] : configured) ?? '';
    }
}
