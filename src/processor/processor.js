import * as log from '../log/log.js';
import { Node } from './node.js';
import referenceManager from './reference-manager.js';
import * as storage from '../storage.js';
import { TaskQueue } from '../task.js';
import { isNewerThan, Timer } from '../time.js';
import { active as user } from '../user.js';
import { getFunctionName, isFunction, isObject } from '../utils.js';

const REFERENCE_MANAGER_METHODS = [
    'findReference',
    'findReferences',
    'findReferrer',
    'findReferrers',
    'listReferences',
    'listReferrers'
];

export class Processor {
    constructor() {
        this.settings = user.settings;
    }

    async process(listing, ...processors) {
        if (!isObject(listing)) {
            return;
        }

        const beforeProcessor = getBeforeProcessor(processors);
        if (beforeProcessor) {
            await beforeProcessor(this.settings);
        }

        const timer = new Timer();
        const usesRefManager = needsReferenceManager(processors);

        let traversedCount = 0;
        let failedCount = 0;
        let index = 1;
        const total = Object.values(listing).reduce((acc, list) => acc + list.length, 0);

        const onStart = (path) => {
            const progressOptions = {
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
        const onLoaded = (path, content) => {
            traversedCount++;
            const node = new (this.settings.model || Node)(
                path, {
                    'jcr:primaryType': Node.guessType(path.replace(/\/jcr:content$/i, ''), content),
                    'jcr:content': content
                });
            if (usesRefManager) {
                referenceManager().checkIn(node);
            }
            return node.visit(...processors);
        };
        const onError = (path, e) => {
            log.error(e.message || e);
            failedCount++;
        };

        const listingEntries = Object.entries(listing);
        for (let [root, list] of listingEntries) {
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

        const afterProcessor = getAfterProcessor(processors);
        if (afterProcessor) {
            await afterProcessor(this.settings);
        }

        log.screen(`\nScanning took ${timer.elapsed()}`);
        log.screen(`${traversedCount} item(-s) traversed`);
        if (failedCount > 0) {
            log.screen(`Of them ${failedCount} item(-s) failed`);
        }
    }

    async processItems(itemSet, onStart, onLoaded, onError) {
        const cacheOptions = {
            enabled: !!this.settings.cacheResourceContent,
            root: 'cache/' + new URL(this.settings.url).hostname,
        };
        let cacheWasVoided = false;
        const scanningRoot = cacheOptions.root + itemSet.root;
        const storageInstance = storage.instance();

        if (cacheOptions.enabled) {
            const cacheIsFresh = isNewerThan(storageInstance.getTimestamp(scanningRoot), this.settings.cacheResourceContent);
            if (cacheIsFresh) {
                log.debug(`Using cached content from ${storageInstance.getName(cacheOptions.root)}`);
            } else {
                await log.withSpinner(
                    async () => await storageInstance.removeAsync(scanningRoot),
                    `Cache at ${storageInstance.getName(scanningRoot)} is outdated. Cleaning up...`);
                log.debug(`Cleaned up cache at ${storageInstance.getName(scanningRoot)}`);
                cacheWasVoided = true;
            }
        }

        const taskQueue = new TaskQueue(this.settings.maxParallel);
        for (let item of itemSet.list) {
            taskQueue.submit(async () => {
                await this.processItem(item, cacheOptions, onStart, onLoaded, onError);
            });
        }
        await taskQueue.completed();

        if (cacheOptions.enabled && cacheWasVoided) {
            // Update timestamp in the '%USERFOLDER%/.snail/cache/<hostname>/<scan>/<root>' folder
            storage.instance().updateTimestamp(scanningRoot);
        }
    }

    async processItem(item, cacheOptions, onStart, onLoaded, onError) {
        onStart(item);
        let content = readFromCache(item, cacheOptions);
        if (content) {
            if (this.settings.preprocessor) {
                content = await this.settings.preprocessor(item, content);
            }
            if (content._error) {
                return onError(item, content._error);
            } else if (!isValidJcrObject(content)) {
                return onError(item, 'Not a valid JCR object');
            } else {
                return onLoaded(item, content);
            }
        }
        try {
            content = await this.download(item);
            if (!isValidJcrObject(content)) {
                content = null;
                // noinspection ExceptionCaughtLocallyJS
                throw new Error(`Error processing ${item}: Not a valid JCR object`);
            }
            if (this.settings.preprocessor) {
                content = await this.settings.preprocessor(item, content);
            }
            store(item, cacheOptions, content);
        } catch (e) {
            onError(item, e);
            store(item, cacheOptions, { _error: e.message || e });
        }
        if (content) {
            return onLoaded(item, content);
        }
    }

    async download(){
        throw new Error('Must implement in a subclass');
    };
}

/* ---------------
   Storage methods
   --------------- */

function isValidJcrObject(content) {
    return isObject(content) && content['jcr:primaryType'];
}

function readFromCache(path, cacheOptions) {
    if (!cacheOptions.enabled) {
        return null;
    }
    const cacheKey = cacheOptions.root + path + '/content.json';
    return storage.instance().get(cacheKey, cacheOptions.condition);
}

function store(path, cacheOptions, content) {
    if (!cacheOptions.enabled) {
        return;
    }
    const cacheKey = cacheOptions.root + path + '/content.json';
    storage.instance().set(cacheKey, content || '{}');
}

/* ------------------
   Reflection methods
   ------------------ */

function getAfterProcessor(processors) {
    return processors.find((processor) => isFunction(processor) && getFunctionName(processor) === 'after');
}

function getBeforeProcessor(processors) {
    return processors.find((processor) => isFunction(processor) && getFunctionName(processor) === 'before');
}

function needsReferenceManager(processors) {
    return processors.some((processor) => processor && REFERENCE_MANAGER_METHODS.some((method) => processor.toString().includes(`.${method}(`)));
}