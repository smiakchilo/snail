import * as log from '../log/log.js';
import * as storage from '../storage.js';
import { Timer } from '../time.js';
import { active as user } from '../user.js';

export class Lister {
    constructor() {
        this.settings = user.settings;
    }

    async getListing(authenticated) {
        const paths = Array.isArray(this.settings.path) ? this.settings.path : [this.settings.path];
        const timer = new Timer();
        const listing = {};

        for (const path of paths) {
            const cacheKey = 'cache/' +
                new URL(user.settings.url).hostname +
                '/.lists/' + path.replace(/^[\\/]/, '').replace(/[\\/]+/g, '-') +
                '.json';

            if (user.settings.cacheResourceList) {
                const cachedList = storage.instance().get(cacheKey, user.settings.cacheResourceList);
                if (cachedList && cachedList.length) {
                    log.debug(`Using ${cachedList.length} item(-s) from cached list at ${storage.instance().getName(cacheKey)}`);
                    listing[path] = cachedList;
                    continue;
                }
            }
            if (!authenticated) {
                continue;
            }

            const newList = await this.prepareList(path);
            if (user.settings.cacheResourceList && newList && newList.length) {
                storage.instance().set(cacheKey, newList);
            }
            listing[path] = newList;
        }

        const totalItems = Object.values(listing).reduce((acc, list) => acc + list.length, 0);
        log.debug(`Listed ${totalItems} item(-s) in ${timer.elapsed()}`);
        return listing;
    }

    async prepareList(path) {
        throw new Error('Must implement in a subclass');
    }
}
