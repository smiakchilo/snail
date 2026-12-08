import { CrxWalkingProcessor } from './processor-crx.ts';
import { WalkingProcessor } from './processor-walk.ts';
import { ItemNotFoundError, Processor } from './processor.ts';
import * as log from '../log/log.ts';
import * as net from '../net.ts';
import type { Capabilities } from '../types.ts';
import { errorMessage } from '../utils.ts';

// CRX stops being tried for the rest of the run after this many failures in a row, so that a blocked endpoint does
// not cost a failed request per item
const CRX_FAILURES_BEFORE_ABANDONING = 3;

/**
 * Downloads items from CRXDE when the instance offers it and falls back to the Sling JSON export for an item whose
 * CRXDE download fails (a 404 is an answer about the item, not a failure of the endpoint). Without CRXDE the Sling
 * export is the only source. QueryBuilder returns no content trees, so it plays no part here
 */
export class ChainProcessor extends Processor {
    private readonly capabilities: () => Promise<Capabilities>;
    private crxFailuresInARow = 0;
    private announced: 'CRXDE' | 'Sling export' | undefined;

    constructor(capabilities: () => Promise<Capabilities> = net.ensureCapabilities) {
        super();
        this.capabilities = capabilities;
    }

    private announce(source: 'CRXDE' | 'Sling export'): void {
        if (this.announced !== source) {
            this.announced = source;
            log.debug(`Downloading item content from ${source}`);
        }
    }

    override async download(path: string): Promise<unknown> {
        const capabilities = await this.capabilities();
        if (!capabilities.crxde || this.crxFailuresInARow >= CRX_FAILURES_BEFORE_ABANDONING) {
            this.announce('Sling export');
            return new WalkingProcessor().download(path);
        }
        this.announce('CRXDE');
        try {
            const content = await new CrxWalkingProcessor().download(path);
            this.crxFailuresInARow = 0;
            return content;
        } catch (error) {
            if (error instanceof ItemNotFoundError) {
                throw error;
            }
            this.crxFailuresInARow++;
            log.debug(`Downloading ${path} from CRXDE failed (${errorMessage(error)}); trying the Sling export`);
            return new WalkingProcessor().download(path);
        }
    }
}
