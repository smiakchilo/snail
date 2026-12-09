import { ASSETS, PAGES, fetchChildren } from './lister-walk.ts';
import type { Strategy } from './lister-walk.ts';
import { Lister, ListingProgress, isAssetRoot } from './lister.ts';
import * as log from '../log/log.ts';
import { fetch } from '../net.ts';
import { Timer } from '../time.ts';
import { maxParallelNet } from '../user.ts';
import { errorMessage, isObject, isString, trimUrl } from '../utils.ts';

const PAGE_SIZE = 1000;
// The top of the tree is read until this many subtrees are known; each is then listed by its own query
const SUBTREE_BUDGET = 200;
// A level wider than this is not queried node by node: the nodes of the level above it are queried instead
const MAX_SUBTREES = 2000;
// Failed queries that may be split into smaller ones in one listing, before the listing gives up
const MAX_SPLITS = 20;
const SPLITTABLE_STATUSES = [500, 502, 503, 504];

/**
 * A QueryBuilder request failed. Splittable failures are those that a smaller query can avoid: a timeout, a server
 * error such as an exceeded query limit; a rejection or a non-JSON answer (a login or firewall page) is not
 */
class QueryFailure extends Error {
    readonly splittable: boolean;

    constructor(message: string, splittable: boolean) {
        super(message);
        this.name = 'QueryFailure';
        this.splittable = splittable;
    }
}

interface ListingState {
    server: string;
    type: string;
    strategy: Strategy;
    items: Set<string>;
    requests: number;
    queries: number;
    splits: number;
    progress: ListingProgress;
}

/**
 * Lists the pages or assets under a root with the QueryBuilder endpoint. Offset paging gets slower with every page
 * and is stopped by the query read limit of a large repository, and QueryBuilder cannot continue a result "after a
 * path". So the top of the tree is first read with cheap `.1.json` requests until it is split into many subtrees,
 * and each subtree is paged through on its own, in parallel. A subtree whose query fails is split into its children
 */
export class QueryBuilderLister extends Lister {
    override async prepareList(path: string): Promise<string[]> {
        const root = this.effectivePath(path);
        const asset = isAssetRoot(root);
        const state: ListingState = {
            server: trimUrl(this.settings.url),
            type: asset ? 'dam:Asset' : 'cq:Page',
            strategy: withOpaqueNodes(asset ? ASSETS : PAGES),
            items: new Set(),
            requests: 0,
            queries: 0,
            splits: 0,
            progress: new ListingProgress(),
        };
        const concurrency = maxParallelNet(this.settings);
        const timer = new Timer();
        return log.withSpinner(
            async () => {
                const subtrees = await readTopOfTree(state, root, concurrency);
                await runPool(subtrees, concurrency, (subtree) => querySubtree(state, subtree));
                log.debug(
                    `QueryBuilder listing of ${root}: ${state.requests} resource(-s) read, ${subtrees.length} ` +
                        `subtree(-s), ${state.queries} queries, ${state.splits} split(-s), ${timer.elapsed()}`,
                );
                return [...state.items].sort((a, b) => a.localeCompare(b));
            },
            () => state.progress.message(),
            timer,
        );
    }
}

/**
 * Besides the items and folders the strategy recognises, plain-named child nodes of another type may hold items
 * below them (a page below a node that is not a page); they are queried like subtrees. System children such as
 * `jcr:content` have a prefixed name and are skipped
 */
function withOpaqueNodes(strategy: Strategy): Strategy {
    return {
        rootIsItem: strategy.rootIsItem,
        classify: (child, key) =>
            strategy.classify(child, key) ??
            (isObject(child) && !key.includes(':') && isString(child['jcr:primaryType'])
                ? { item: false, descend: false }
                : undefined),
    };
}

/**
 * Reads the tree level by level until there are enough subtrees. Items met on the way are collected; the subtrees
 * to query are returned. A node that cannot be read is queried as a whole, because QueryBuilder does not need it
 */
async function readTopOfTree(state: ListingState, root: string, concurrency: number): Promise<string[]> {
    if (state.strategy.rootIsItem) {
        state.items.add(root);
    }
    const subtrees: string[] = [];
    let level = [root];
    while (level.length) {
        const next: string[] = [];
        const expanded: string[] = [];
        await runPool(level, concurrency, async (path) => {
            state.requests++;
            state.progress.request(path);
            let result: Awaited<ReturnType<typeof fetchChildren>>;
            try {
                result = await fetchChildren(path, state.strategy);
            } catch (e) {
                log.debug(`Reading ${path} failed (${errorMessage(e)}); it is queried as a whole`);
                subtrees.push(path);
                return;
            }
            expanded.push(path);
            if (path === root && result.type === 'dam:Asset') {
                state.items.add(root);
            }
            for (const child of result.children) {
                if (child.item) {
                    state.items.add(child.path);
                }
                if (child.descend) {
                    next.push(child.path);
                } else if (!child.item) {
                    subtrees.push(child.path);
                }
            }
        });
        if (next.length >= SUBTREE_BUDGET) {
            subtrees.push(...(next.length > MAX_SUBTREES ? expanded : next));
            break;
        }
        level = next;
    }
    return subtrees;
}

/**
 * Pages through a subtree; when the query fails in a way a smaller query can avoid, lists the children one by one
 */
async function querySubtree(state: ListingState, path: string): Promise<void> {
    try {
        await queryPages(state, path);
    } catch (error) {
        if (!(error instanceof QueryFailure) || !error.splittable || ++state.splits > MAX_SPLITS) {
            throw error;
        }
        log.debug(`QueryBuilder query of ${path} failed (${error.message}); splitting it into its children`);
        let children: Awaited<ReturnType<typeof fetchChildren>>['children'];
        try {
            state.requests++;
            children = (await fetchChildren(path, state.strategy)).children;
        } catch {
            throw error;
        }
        if (!children.length) {
            throw error;
        }
        for (const child of children) {
            if (child.item) {
                state.items.add(child.path);
            }
            if (child.descend || !child.item) {
                await querySubtree(state, child.path);
            }
        }
    }
}

async function queryPages(state: ListingState, path: string): Promise<void> {
    for (let offset = 0; ;) {
        const { paths, more } = await fetchPage(state, path, offset);
        paths.forEach((hit) => state.items.add(hit));
        if (more && !paths.length) {
            throw new QueryFailure('QueryBuilder reported more results but returned an empty page', false);
        }
        // A full page is followed by another request even when the answer does not say there is more
        if (!more && paths.length < PAGE_SIZE) {
            return;
        }
        offset += paths.length;
    }
}

async function fetchPage(
    state: ListingState,
    path: string,
    offset: number,
): Promise<{ paths: string[]; more: boolean }> {
    const query = new URLSearchParams({
        path,
        type: state.type,
        'p.hits': 'selective',
        'p.properties': 'jcr:path',
        'p.guessTotal': 'true',
        'p.limit': String(PAGE_SIZE),
        'p.offset': String(offset),
    });
    const url = `${state.server}/bin/querybuilder.json?${query}`;
    state.queries++;
    state.progress.request(path);
    const response = await fetch(url);
    if (!response) {
        throw new QueryFailure(`No response from ${url}`, true);
    }
    if (!response.ok) {
        throw new QueryFailure(
            `Error fetching from ${url}: Response status ${response.status}`,
            SPLITTABLE_STATUSES.includes(response.status),
        );
    }
    let json: unknown;
    try {
        json = await response.json();
    } catch (e) {
        throw new QueryFailure(`Invalid QueryBuilder response from ${url} (${errorMessage(e)})`, false);
    }
    if (
        !isObject(json) ||
        json['success'] === false ||
        json['error'] ||
        json['_error'] ||
        !Array.isArray(json['hits'])
    ) {
        throw new QueryFailure(`Unexpected QueryBuilder response from ${url}`, isObject(json) && !json['hits']);
    }
    const paths: string[] = [];
    for (const hit of json['hits']) {
        const hitPath = isObject(hit) ? (hit['jcr:path'] ?? hit['path']) : undefined;
        if (!isString(hitPath) || !hitPath.startsWith('/')) {
            throw new QueryFailure(`Invalid QueryBuilder hit path in the answer of ${url}`, false);
        }
        paths.push(hitPath);
    }
    return { paths, more: json['more'] === true };
}

/**
 * Runs the worker over the items with limited parallelism; after the first failure no further item is started, and
 * the failure is thrown once the running ones are done
 */
async function runPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
    let index = 0;
    let failed = false;
    let failure: unknown;
    await Promise.all(
        Array.from({ length: Math.min(concurrency, items.length) }, async () => {
            while (!failed && index < items.length) {
                try {
                    await worker(items[index++] as T);
                } catch (e) {
                    if (!failed) {
                        failed = true;
                        failure = e;
                    }
                }
            }
        }),
    );
    if (failed) {
        throw failure;
    }
}
