import * as log from '../log/log.ts';
import { posix } from 'node:path';
import { Node, visitForItem } from './node.ts';
import referenceManager from './reference-manager.ts';
import * as storage from '../storage.ts';
import { TaskQueue } from '../task.ts';
import { Timer } from '../time.ts';
import type {
    JcrObject,
    LifecycleHook,
    Listing,
    ProcessorFunction,
    ProgressOptions,
    Settings,
    Span,
    Visitor,
} from '../types.ts';
import { activeSettings } from '../user.ts';
import { errorMessage, getFunctionName, isFunction, isObject } from '../utils.ts';

const REFERENCE_MANAGER_METHODS = [
    'findReference',
    'findReferences',
    'findReferrer',
    'findReferrers',
    'listReferences',
    'listReferrers',
];

// Tolerates whitespace between the method name and the parenthesis: type stripping turns type arguments
// (`node.findReferences<Foo>(...)`) into blanks
const REFERENCE_CALL_PATTERN = new RegExp(`\\.\\s*(?:${REFERENCE_MANAGER_METHODS.join('|')})\\s*\\(`);

export interface CacheOptions {
    enabled: boolean;
    root: string;
    maxAge?: Span | false;
}

export interface ItemSet {
    root: string;
    list: string[];
}

export type OnStart = (path: string) => void;
export type OnLoaded = (path: string, content: JcrObject) => unknown;
export type OnError = (path: string, error: unknown) => unknown;

export class Processor {
    readonly settings: Settings;

    constructor() {
        this.settings = activeSettings();
    }

    /**
     * `processors` are the exports of the user script; they are dispatched by function name
     */
    async process(listing: Listing, ...processors: Array<ProcessorFunction | undefined>): Promise<void> {
        if (!isObject(listing)) {
            return;
        }

        const beforeProcessor = findLifecycleHook(processors, 'before');
        if (beforeProcessor) {
            await beforeProcessor(this.settings);
        }

        const timer = new Timer();
        const usesRefManager = this.settings.references === true || needsReferenceManager(processors);
        referenceManager().begin(usesRefManager);

        let traversedCount = 0;
        let failedCount = 0;
        let index = 1;
        const total = Object.values(listing).reduce(
            (acc, list) => acc + list.filter((item) => !this.isExcluded(item)).length,
            0,
        );

        const onStart: OnStart = (path) => {
            const progressOptions: ProgressOptions = {
                current: index,
                time: timer.elapsed(),
                rate: timer.rate(index),
            };
            if (total > 0) {
                progressOptions.total = total;
                progressOptions.overall = timer.overall(index, total);
            }
            log.progress('Scanning', progressOptions, path);
            index++;
        };
        const onLoaded: OnLoaded = (path, content) => {
            traversedCount++;
            const node = new (this.settings.model || Node)(path, {
                'jcr:primaryType': Node.guessType(path.replace(/\/jcr:content$/i, ''), content),
                'jcr:content': content,
            });
            if (usesRefManager) {
                referenceManager().checkIn(node);
            }
            // Lifecycle hooks (`before`/`after`) are in the list too; traversal ignores them because it dispatches by name
            return visitForItem(node, (error) => onError(path, error), ...(processors as Array<Visitor | undefined>));
        };
        const failedItems = new Set<string>();
        const onError: OnError = (path, e) => {
            log.error(`Error processing ${path}: ${errorMessage(e)}`);
            if (!failedItems.has(path)) {
                failedItems.add(path);
                failedCount++;
            }
        };

        const listingEntries = Object.entries(listing);
        for (const [root, list] of listingEntries) {
            if (listingEntries.length > 1) {
                log.debug(`\nProcessing ${root}`);
            }
            await this.processItems({ root, list }, onStart, onLoaded, onError);
        }

        log.debug('Finalizing callbacks');
        if (usesRefManager) {
            referenceManager().finalize();
        }
        await Node.completeVisitors();

        const afterProcessor = findLifecycleHook(processors, 'after');
        if (afterProcessor) {
            await afterProcessor(this.settings);
        }

        log.screen(`\nScanning took ${timer.elapsed()}`);
        log.screen(`${traversedCount} item(-s) traversed`);
        if (failedCount > 0) {
            log.screen(`Of them ${failedCount} item(-s) failed`);
        }
    }

    async processItems(itemSet: ItemSet, onStart: OnStart, onLoaded: OnLoaded, onError: OnError): Promise<void> {
        const cacheOptions: CacheOptions = {
            enabled: !!this.settings.cacheResourceContent,
            root: 'cache/' + new URL(this.settings.url).hostname,
            maxAge: this.settings.cacheResourceContent,
        };

        const taskQueue = new TaskQueue(this.settings.maxParallel);
        for (const item of itemSet.list) {
            if (this.isExcluded(item)) {
                continue;
            }
            taskQueue.submit(async () => {
                await this.processItem(item, cacheOptions, onStart, onLoaded, onError);
            });
        }
        await taskQueue.completed();
    }

    protected isExcluded(item: string): boolean {
        const configured = this.settings.excludePath;
        if (configured === undefined) {
            return false;
        }
        const patterns = Array.isArray(configured) ? configured : [configured];
        return patterns.some(
            (pattern) =>
                posix.matchesGlob(item, pattern) || (pattern.endsWith('/**') && posix.matchesGlob(item + '/', pattern)),
        );
    }

    async processItem(
        item: string,
        cacheOptions: CacheOptions,
        onStart: OnStart,
        onLoaded: OnLoaded,
        onError: OnError,
    ): Promise<unknown> {
        try {
            return await this.processItemContent(item, cacheOptions, onStart, onLoaded, onError);
        } catch (error) {
            return onError(item, error);
        }
    }

    private async processItemContent(
        item: string,
        cacheOptions: CacheOptions,
        onStart: OnStart,
        onLoaded: OnLoaded,
        onError: OnError,
    ): Promise<unknown> {
        onStart(item);
        let raw: unknown = await this.readCached(item, cacheOptions);
        if (raw) {
            if (isObject(raw) && raw['_error']) {
                return onError(item, raw['_error']);
            }
        } else {
            try {
                raw = await this.download(item);
                if (isObject(raw) && raw['_error']) {
                    throw new Error(errorMessage(raw['_error']));
                }
                if (!isValidJcrObject(raw)) {
                    // noinspection ExceptionCaughtLocallyJS
                    throw new Error(`Error processing ${item}: Not a valid JCR object`);
                }
            } catch (e) {
                onError(item, e);
                return;
            }
            store(item, cacheOptions, raw);
        }
        // The cache holds the raw download, so a failing or changed preprocessor never poisons it. A throw reaches
        // `processItem`, which reports the item once
        const content =
            this.settings.preprocessor && isObject(raw)
                ? await this.settings.preprocessor(item, raw as JcrObject)
                : raw;
        if (isObject(content) && content['_error']) {
            return onError(item, content['_error']);
        } else if (!isValidJcrObject(content)) {
            return onError(item, 'Not a valid JCR object');
        }
        return onLoaded(item, content);
    }

    /**
     * Reads an item from the content cache. `null` (or another falsy value) means it is not cached
     */
    protected readCached(item: string, cacheOptions: CacheOptions): Promise<unknown> {
        return readFromCache(item, cacheOptions);
    }

    /**
     * Fetches the JSON content of an item. The result is validated by the caller
     */
    async download(_path: string): Promise<unknown> {
        throw new Error('Must implement in a subclass');
    }
}

/* ---------------
   Storage methods
   --------------- */

function isValidJcrObject(content: unknown): content is JcrObject {
    return isObject(content) && typeof content['jcr:primaryType'] === 'string' && !!content['jcr:primaryType'];
}

async function readFromCache(path: string, cacheOptions: CacheOptions): Promise<unknown> {
    if (!cacheOptions.enabled) {
        return null;
    }
    const cacheKey = cacheOptions.root + path + '/content.json';
    const cached = await storage.instance().getAsync(cacheKey, cacheOptions.maxAge);
    // Online runs retry legacy error/invalid entries; offline scans must never fall through to a download
    if (cacheOptions.maxAge && (!isValidJcrObject(cached) || cached['_error'])) {
        return null;
    }
    return cached;
}

function store(path: string, cacheOptions: CacheOptions, content: unknown): void {
    if (!cacheOptions.enabled) {
        return;
    }
    const cacheKey = cacheOptions.root + path + '/content.json';
    storage.instance().set(cacheKey, content || '{}');
}

/* ------------------
   Reflection methods
   ------------------ */

// The runner dispatches by function name, so a function named `before`/`after` is a lifecycle hook by contract
function findLifecycleHook(
    processors: Array<ProcessorFunction | undefined>,
    name: 'before' | 'after',
): LifecycleHook | undefined {
    return processors.find((processor) => isFunction(processor) && getFunctionName(processor) === name) as
        LifecycleHook | undefined;
}

function needsReferenceManager(processors: Array<ProcessorFunction | undefined>): boolean {
    return processors.some((processor) => !!processor && REFERENCE_CALL_PATTERN.test(processor.toString()));
}
