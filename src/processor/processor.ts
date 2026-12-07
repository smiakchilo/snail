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
import { activeSettings, maxParallelDisk, maxParallelNet } from '../user.ts';
import { errorMessage, getFunctionName, isFunction, isObject } from '../utils.ts';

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
    // Set when the scan must stop early; items not yet started are skipped and `process` rejects with it
    private stopError: Error | undefined;
    // Cap the downloads and the content-cache reads of all items in flight, independently of each other
    private readonly downloads: TaskQueue;
    private readonly cacheReads: TaskQueue;

    constructor() {
        this.settings = activeSettings();
        this.downloads = new TaskQueue(maxParallelNet(this.settings));
        this.cacheReads = new TaskQueue(maxParallelDisk(this.settings));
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
        this.stopError = undefined;
        // Without `references: true` the graph is switched on by the first reference query, however the script
        // reaches it; the items loaded before that moment are then re-read from the content cache
        const loadedBeforeReferences: string[] = [];
        referenceManager().begin(this.settings.references === true, (path) =>
            this.allowLateReferences(path, loadedBeforeReferences.length),
        );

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
            const node = this.createItemNode(path, content);
            if (referenceManager().isEnabled()) {
                referenceManager().checkIn(node);
            } else {
                loadedBeforeReferences.push(path);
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
            if (this.stopError) {
                break;
            }
        }
        if (this.stopError) {
            throw this.stopError;
        }

        log.debug('Finalizing callbacks');
        if (referenceManager().isEnabled() && loadedBeforeReferences.length > 0) {
            await this.checkInFromCache(loadedBeforeReferences);
        }
        referenceManager().finalize();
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

    /**
     * Where and how item content is cached during this scan
     */
    protected contentCacheOptions(): CacheOptions {
        return {
            enabled: !!this.settings.cacheResourceContent,
            root: storage.cacheRoot(this.settings.url),
            maxAge: this.settings.cacheResourceContent,
        };
    }

    /**
     * Whether the scan has been stopped; implementations stop starting new items
     */
    protected isStopped(): boolean {
        return !!this.stopError;
    }

    async processItems(itemSet: ItemSet, onStart: OnStart, onLoaded: OnLoaded, onError: OnError): Promise<void> {
        const cacheOptions = this.contentCacheOptions();

        // An item holds a slot while it is read, downloaded and visited; the two limits above cap each kind of work
        const taskQueue = new TaskQueue(Math.max(maxParallelNet(this.settings), maxParallelDisk(this.settings)));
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
        if (this.stopError) {
            return;
        }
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
        let raw: unknown = await this.cacheReads.retrieve(() => this.readCached(item, cacheOptions));
        if (raw) {
            if (isObject(raw) && raw['_error']) {
                return onError(item, raw['_error']);
            }
        } else {
            try {
                raw = await this.downloads.retrieve(() => this.download(item));
            } catch (e) {
                onError(item, e);
                return;
            }
            if (isObject(raw) && raw['_error']) {
                return onError(item, new Error(errorMessage(raw['_error'])));
            }
            if (!isValidJcrObject(raw)) {
                return onError(item, new Error(`Error processing ${item}: Not a valid JCR object`));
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

    private createItemNode(path: string, content: JcrObject): Node {
        return new (this.settings.model || Node)(path, {
            'jcr:primaryType': Node.guessType(path.replace(/\/jcr:content$/i, ''), content),
            'jcr:content': content,
        });
    }

    // Called on the first reference query when the graph was off; refusing stops the scan
    private allowLateReferences(path: string, loadedCount: number): void {
        if (this.stopError) {
            throw this.stopError;
        }
        if (this.contentCacheOptions().enabled) {
            return;
        }
        this.stopError = new Error(
            `The first reference query (${path}) came after ${loadedCount} item(-s) had been loaded, and the ` +
                'content cache is off, so those items cannot be added to the reference graph. Set ' +
                '`references: true` or `cacheResourceContent` in the settings and run again',
        );
        throw this.stopError;
    }

    // Adds the items loaded before the graph was switched on, reading them again from the content cache
    private async checkInFromCache(paths: string[]): Promise<void> {
        const { root } = this.contentCacheOptions();
        const missing: string[] = [];
        const taskQueue = new TaskQueue(maxParallelDisk(this.settings));
        for (const path of paths) {
            taskQueue.submit(async () => {
                try {
                    const raw = await storage.instance().getAsync(storage.contentKey(root, path));
                    const content =
                        isValidJcrObject(raw) && !raw['_error'] && this.settings.preprocessor
                            ? await this.settings.preprocessor(path, raw)
                            : raw;
                    if (isValidJcrObject(content) && !content['_error']) {
                        referenceManager().checkIn(this.createItemNode(path, content));
                        return;
                    }
                } catch {
                    // Reported below together with the other items that could not be read
                }
                missing.push(path);
            });
        }
        await taskQueue.completed();
        if (missing.length > 0) {
            log.warn(
                `${missing.length} item(-s) could not be re-read from the content cache and are missing from the ` +
                    `reference graph: ${missing.join(', ')}`,
            );
        }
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
    const cacheKey = storage.contentKey(cacheOptions.root, path);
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
    const cacheKey = storage.contentKey(cacheOptions.root, path);
    storage.instance().set(cacheKey, content || '{}');
    // An item whose folder name is not its path keeps its real path next to the content, for offline scans
    const itemFolder = cacheOptions.root + storage.itemKey(path);
    if (itemFolder !== cacheOptions.root + path) {
        storage.instance().set(itemFolder + '/' + storage.ITEM_PATH_FILE, path);
    }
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
