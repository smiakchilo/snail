import fs from 'node:fs';
import path from 'path';
import { Processor } from './processor.ts';
import type { CacheOptions, ItemSet, OnError, OnLoaded, OnStart } from './processor.ts';
import * as storage from '../storage.ts';

export class CacheProcessor extends Processor {
    override async processItems(
        itemSet: ItemSet,
        onStart: OnStart,
        onLoaded: OnLoaded,
        onError: OnError,
    ): Promise<void> {
        const cacheOptions: CacheOptions = {
            enabled: true,
            root: 'cache/' + new URL(this.settings.url).hostname,
        };
        const walk = async (dir: string): Promise<void> => {
            const entries = fs.readdirSync(dir);
            for (const entry of entries) {
                const name = path.join(dir, entry);
                if (fs.statSync(name).isDirectory()) {
                    await walk(name);
                } else if (entry.endsWith('content.json')) {
                    const networkName = name
                        .replace(/\\/g, '/')
                        .replace(/\/content\.json$/, '')
                        .split(cacheOptions.root)[1];
                    if (networkName !== undefined) {
                        await this.processItem(networkName, cacheOptions, onStart, onLoaded, onError);
                    }
                }
            }
        };
        await walk(path.join(storage.instance().dir, cacheOptions.root, itemSet.root));
    }
}
