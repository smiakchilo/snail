import { QueryBuilderLister } from './lister-qb.ts';
import { WalkingLister } from './lister-walk.ts';
import { Lister } from './lister.ts';
import * as log from '../log/log.ts';
import * as net from '../net.ts';
import type { Capabilities } from '../types.ts';
import { errorMessage } from '../utils.ts';

/**
 * Lists every root with QueryBuilder when the instance offers it and falls back to the tree walk when that fails; the
 * tree walk is also used when QueryBuilder is not offered. A failed attempt leaves no partial result, so only a
 * complete list is returned (and cached). The CRXDE query is not used: it cannot be paged, and a large repository
 * exceeds the query read limit or never answers
 */
export class ChainLister extends Lister {
    private readonly capabilities: () => Promise<Capabilities>;

    constructor(capabilities: () => Promise<Capabilities> = net.ensureCapabilities) {
        super();
        this.capabilities = capabilities;
    }

    override async prepareList(path: string): Promise<string[]> {
        const capabilities = await this.capabilities();
        if (capabilities.querybuilder) {
            log.debug(`Listing ${path} with QueryBuilder`);
            try {
                return await new QueryBuilderLister().prepareList(path);
            } catch (error) {
                log.debug(`Listing ${path} with QueryBuilder failed (${errorMessage(error)}); trying tree walk`);
            }
        }
        log.debug(`Listing ${path} with tree walk`);
        return new WalkingLister().prepareList(path);
    }
}
