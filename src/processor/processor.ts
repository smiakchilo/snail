import { contentCache } from '../cache/cache.ts';
import * as log from '../log/log.ts';
import * as net from '../net.ts';
import { posix } from 'node:path';
import { Node, visitForItem } from './node.ts';
import referenceManager from './reference-manager.ts';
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

const HEARTBEAT_MS = 250;
const HEARTBEAT_IDLE_MS = 400;
// A scan of cached items can run for seconds on promise callbacks alone, which never let the event loop poll for
// I/O or messages. It pauses this often, so that a sign-in or downloads started meanwhile can make progress
const YIELD_EVERY_MS = 4;

/**
 * The server answered `404` for an item: it does not exist there. Unlike other download failures this one is remembered
 * in the content cache (as `{ _error, _status: 404 }`) for the content lifetime, so that the item is not requested again
 * on every run
 */
export class ItemNotFoundError extends Error {
    constructor(path: string) {
        super(`Error fetching from ${path}: Response status 404`);
        this.name = 'ItemNotFoundError';
    }
}

export interface CacheOptions {
    enabled: boolean;
    maxAge?: Span | false;
}

export interface ItemSet {
    root: string;
    list: string[];
}

export type OnStart = (path: string) => void;
export type OnLoaded = (path: string, content: JcrObject) => unknown;
export type OnError = (path: string, error: unknown, severity?: 'warning') => unknown;

export class Processor {
    readonly settings: Settings;
    // Set when the scan must stop early; items not yet started are skipped and `process` rejects with it
    private stopError: Error | undefined;
    // Cap the downloads and the content-cache reads of all items in flight, independently of each other
    private readonly downloads: TaskQueue;
    private readonly cacheReads: TaskQueue;
    // Items that are not cached and wait for their download, for the progress line while nothing else moves
    private pendingDownloads = 0;
    private lastYieldAt = Date.now();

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

        let lastTickAt = Date.now();
        const showProgress = (current: number, what: string): void => {
            const progressOptions: ProgressOptions = {
                current,
                time: timer.elapsed(),
                rate: timer.rate(current),
            };
            if (total > 0) {
                progressOptions.total = total;
                progressOptions.overall = timer.overall(current, total);
            }
            log.progress('Scanning', progressOptions, what);
        };
        const onStart: OnStart = (path) => {
            lastTickAt = Date.now();
            showProgress(index, path);
            index++;
        };
        // While nothing is reported (the rest of the items wait for the sign-in or for the server), the progress line
        // says what is awaited and keeps counting the time
        const heartbeat = setInterval(() => {
            if (this.pendingDownloads > 0 && Date.now() - lastTickAt > HEARTBEAT_IDLE_MS) {
                showProgress(
                    Math.max(index - 1, 0),
                    net.isAuthenticating()
                        ? `signing in (${this.pendingDownloads} uncached)`
                        : `downloading ${this.pendingDownloads} uncached item(-s)`,
                );
            }
        }, HEARTBEAT_MS);
        heartbeat.unref();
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
        const onError: OnError = (path, e, severity) => {
            const message = `Error processing ${path}: ${errorMessage(e)}`;
            if (severity === 'warning') {
                log.warn(message);
            } else {
                log.error(message);
            }
            if (!failedItems.has(path)) {
                failedItems.add(path);
                failedCount++;
            }
        };

        const listingEntries = Object.entries(listing);
        try {
            for (const [root, list] of listingEntries) {
                if (listingEntries.length > 1) {
                    log.debug(`\nProcessing ${root}`);
                }
                await this.processItems({ root, list }, onStart, onLoaded, onError);
                if (this.stopError) {
                    break;
                }
            }
        } finally {
            clearInterval(heartbeat);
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

        // An item holds a slot only while it is read from the cache and visited. An item that is not cached leaves
        // its slot at once and is downloaded from a queue of its own, so that downloads waiting for the first
        // sign-in (or for the server) never hold back the items that are already cached
        const taskQueue = new TaskQueue(Math.max(maxParallelNet(this.settings), maxParallelDisk(this.settings)));
        const downloadQueue = new TaskQueue(maxParallelNet(this.settings));
        for (const item of itemSet.list) {
            if (this.isExcluded(item)) {
                continue;
            }
            taskQueue.submit(async () => {
                await this.processItem(item, cacheOptions, onStart, onLoaded, onError, (task) =>
                    downloadQueue.submit(task),
                );
            });
        }
        await taskQueue.completed();
        await downloadQueue.completed();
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

    /**
     * Reads, downloads if needed, and visits one item. With `defer`, an item that is not cached is not downloaded
     * here: the download and everything after it is handed to `defer` as a task, and this call returns
     */
    async processItem(
        item: string,
        cacheOptions: CacheOptions,
        onStart: OnStart,
        onLoaded: OnLoaded,
        onError: OnError,
        defer?: (task: () => Promise<unknown>) => void,
    ): Promise<unknown> {
        if (this.stopError) {
            return;
        }
        // The progress of an item is reported once, when its own work starts
        let started = false;
        const start = (): void => {
            if (!started) {
                started = true;
                onStart(item);
            }
        };
        const guarded = async (work: () => Promise<unknown>): Promise<unknown> => {
            try {
                return await work();
            } catch (error) {
                start();
                return onError(item, error);
            }
        };
        return guarded(() =>
            this.processItemContent(
                item,
                cacheOptions,
                start,
                onLoaded,
                onError,
                defer &&
                    ((task) => {
                        this.pendingDownloads++;
                        defer(async () => {
                            try {
                                if (!this.stopError) {
                                    await guarded(task);
                                }
                            } finally {
                                this.pendingDownloads--;
                            }
                        });
                    }),
            ),
        );
    }

    private async processItemContent(
        item: string,
        cacheOptions: CacheOptions,
        start: () => void,
        onLoaded: OnLoaded,
        onError: OnError,
        defer: ((task: () => Promise<unknown>) => void) | undefined,
    ): Promise<unknown> {
        const raw: unknown = await this.cacheReads.retrieve(() => this.readCached(item, cacheOptions));
        await this.yieldToEventLoop();
        if (raw) {
            start();
            if (isObject(raw) && raw['_error']) {
                return onError(item, raw['_error'], isRememberedMissing(raw) ? 'warning' : undefined);
            }
            return this.visitItem(item, raw, onLoaded, onError);
        }
        const downloadAndVisit = async (): Promise<unknown> => {
            let downloaded: unknown;
            try {
                downloaded = await this.downloads.retrieve(() => this.download(item));
            } catch (e) {
                if (e instanceof ItemNotFoundError) {
                    await rememberMissing(item, cacheOptions, e.message);
                }
                start();
                onError(item, e, e instanceof ItemNotFoundError ? 'warning' : undefined);
                return;
            }
            start();
            if (isObject(downloaded) && downloaded['_error']) {
                return onError(item, new Error(errorMessage(downloaded['_error'])));
            }
            if (!isValidJcrObject(downloaded)) {
                return onError(item, new Error(`Error processing ${item}: Not a valid JCR object`));
            }
            store(item, cacheOptions, downloaded);
            return this.visitItem(item, downloaded, onLoaded, onError);
        };
        if (defer) {
            defer(downloadAndVisit);
            return;
        }
        return downloadAndVisit();
    }

    private async visitItem(item: string, raw: unknown, onLoaded: OnLoaded, onError: OnError): Promise<unknown> {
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
    private async yieldToEventLoop(): Promise<void> {
        if (Date.now() - this.lastYieldAt >= YIELD_EVERY_MS) {
            await new Promise((resolve) => setImmediate(resolve));
            this.lastYieldAt = Date.now();
        }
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
        const missing: string[] = [];
        const taskQueue = new TaskQueue(maxParallelDisk(this.settings));
        for (const path of paths) {
            taskQueue.submit(async () => {
                try {
                    const raw = await contentCache().readItem(path);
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
    const cached = await contentCache().readItem(path, cacheOptions.maxAge);
    // Online runs retry legacy error/invalid entries, except a remembered 404 that has not expired; offline scans must
    // never fall through to a download
    if (cacheOptions.maxAge && (!isValidJcrObject(cached) || cached['_error'])) {
        return isRememberedMissing(cached) ? cached : null;
    }
    return cached;
}

function isRememberedMissing(cached: unknown): boolean {
    return isObject(cached) && cached['_status'] === 404 && typeof cached['_error'] === 'string';
}

// An expired copy of the item stays: a failed retrieval never replaces content (see readFromCache)
async function rememberMissing(path: string, cacheOptions: CacheOptions, message: string): Promise<void> {
    if (cacheOptions.enabled && !isValidJcrObject(await contentCache().readItem(path))) {
        contentCache().writeItem(path, { _error: message, _status: 404 });
    }
}

function store(path: string, cacheOptions: CacheOptions, content: unknown): void {
    if (!cacheOptions.enabled) {
        return;
    }
    contentCache().writeItem(path, content);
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
