import { CrxLister } from './lister-crx.ts';
import { QueryBuilderLister } from './lister-qb.ts';
import { WalkingLister } from './lister-walk.ts';
import { Lister } from './lister.ts';
import * as log from '../log/log.ts';
import * as net from '../net.ts';
import type { Capabilities } from '../types.ts';
import { errorMessage } from '../utils.ts';

/**
 * Lists every root with the best strategy the instance offers and falls back to the next one when it fails: CRXDE
 * (when probed as available), then QueryBuilder (when probed as available), then the tree walk, which is always
 * tried last. A failed attempt leaves no partial result, so only a complete list is returned (and cached)
 */
export class ChainLister extends Lister {
    private readonly capabilities: () => Promise<Capabilities>;

    constructor(capabilities: () => Promise<Capabilities> = net.ensureCapabilities) {
        super();
        this.capabilities = capabilities;
    }

    override async prepareList(path: string): Promise<string[]> {
        const capabilities = await this.capabilities();
        const attempts: Array<{ name: string; lister: Lister }> = [];
        if (capabilities.crxde) {
            attempts.push({ name: 'CRXDE query', lister: new CrxLister() });
        }
        if (capabilities.querybuilder) {
            attempts.push({ name: 'QueryBuilder', lister: new QueryBuilderLister() });
        }
        attempts.push({ name: 'tree walk', lister: new WalkingLister() });

        for (const [index, { name, lister }] of attempts.entries()) {
            log.debug(`Listing ${path} with ${name}`);
            try {
                return await lister.prepareList(path);
            } catch (error) {
                const next = attempts[index + 1];
                if (!next) {
                    throw error;
                }
                log.debug(`Listing ${path} with ${name} failed (${errorMessage(error)}); trying ${next.name}`);
            }
        }
        throw new Error('unreachable');
    }
}
