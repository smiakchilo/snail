import fs from 'node:fs';
import path from 'path';
import { Processor } from './processor.js';
import * as storage from '../storage.js';

export class CacheProcessor extends Processor {

    async processItems(itemSet, onStart, onLoaded, onError) {
        const cacheOptions = {
            enabled: true,
            root: 'cache/' + new URL(this.settings.url).hostname,
        }
        const walk = async (dir) => {
            const entries = fs.readdirSync(dir);
            for (let entry of entries) {
                const name = path.join(dir, entry);
                if (fs.statSync(name).isDirectory()) {
                    await walk(name);
                } else if (entry.endsWith('content.json')) {
                    const networkName = name
                        .replace(/\\/g, '/')
                        .replace(/\/content\.json$/, '')
                        .split(cacheOptions.root)[1];
                    await this.processItem(networkName, cacheOptions, onStart, onLoaded, onError);
                }
            }
        }
        await walk(path.join(storage.instance().dir, cacheOptions.root, itemSet.root));
    }
}