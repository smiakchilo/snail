import type { Node } from './processor/node.ts';
import type { CacheDriverName } from './cache/cache.ts';

/* ----------------------
   JSON content (from AEM)
   ---------------------- */

/**
 * A JSON-compatible primitive value stored in JCR content
 */
export type JcrPrimitive = string | number | boolean | null;

/**
 * Any JSON-compatible value that can occur in a JCR content tree
 */
export type JcrValue = JcrPrimitive | JcrValue[] | JcrObject;

/**
 * A record of named JCR properties or child nodes
 */
export interface JcrObject {
    /**
     * The value of a property or child node, recursively represented as JSON-compatible data
     */
    [key: string]: JcrValue;
}

/* --------
   Settings
   -------- */

/**
 * Time-to-live: "500ms", "30s"/"30sec", "10m"/"10min", "2h"/"2hr", "1d", a number of milliseconds, or `true` (any existing entry is fresh)
 */
export type Span = string | number | true;

/**
 * A supported report output format
 */
export type ReportFormat = 'html' | 'csv';

/**
 * A synchronous or asynchronous transformation applied to downloaded or cached item content
 *
 * @param path - The path of the item whose content is being transformed
 * @param content - The item's content tree before transformation
 * @returns The transformed content tree
 */
export type Preprocessor = (path: string, content: JcrObject) => JcrObject | Promise<JcrObject>;

/**
 * A constructor used to create the model instance for each page or asset root
 *
 * @param path - The repository path of the item root
 * @param value - The root node's JCR value
 * @param host - The parent node, when the item root has one
 * @returns The constructed node model
 */
export type NodeModel<N extends Node = Node> = new (path: string, value: JcrValue, host?: Node) => N;

/**
 * Runtime and output configuration for one scan
 */
export interface Settings {
    /**
     * Base URL of the AEM instance to scan
     */
    url: string;
    /**
     * Prefix for HTML report repository links, relative to `url` or an absolute HTTP(S) URL
     */
    crxBase?: string;
    /**
     * Repository root or roots to scan; use `cacheOnly` to read only the local content cache
     */
    path: string | string[];
    /**
     * Exact repository paths or POSIX glob patterns for items to omit from processing
     */
    excludePath?: string | string[];
    /**
     * Whether to read only the local content cache instead of listing or downloading items
     */
    cacheOnly?: boolean;
    /**
     * `user:password` credentials for form login; without credentials, Adobe-hosted AEM uses browser sign-in
     */
    auth?: string;
    /**
     * Proxy URL used for network requests made through the asynchronous fetch client
     */
    proxy?: string;
    /**
     * Maximum number of concurrent network requests (capability probes, tree-walk requests, item downloads); a
     * positive integer, 16 when omitted. `maxParallel` is an older name for the same setting
     */
    maxParallelNet?: number;
    /**
     * Maximum number of concurrent reads of the local content cache, including the read-ahead of offline scans; a
     * positive integer, 16 when omitted. The reads run on Node's I/O thread pool (16 threads unless the
     * `UV_THREADPOOL_SIZE` environment variable says otherwise), so a larger value does not read faster
     */
    maxParallelDisk?: number;
    /**
     * Alias of `maxParallelNet`, which takes precedence when both are set
     */
    maxParallel?: number;
    /**
     * Content sourcing strategy; `walk` forces Sling JSON endpoints, while `crx` selects CRXDE when available
     */
    sourcing?: 'walk' | 'crx';
    /**
     * Whether to build the graph used by `findReferences` and `findReferrers` from the first item. Without it the graph
     * is switched on by the first reference query, and the items loaded before that query are re-read from the
     * content cache; an online scan without `cacheResourceContent` then stops with an error
     */
    references?: boolean;
    /**
     * List-cache lifetime; `false` disables caching of discovered item paths
     */
    cacheResourceList?: Span | false;
    /**
     * Content-cache lifetime; `false` disables caching of downloaded item content
     */
    cacheResourceContent?: Span | false;
    /**
     * Cache storage format; defaults to `db-gzip`
     */
    cacheDriver?: CacheDriverName;
    /**
     * Directory used to persist list and content caches
     */
    storagePath?: string;
    /**
     * Format used to write the scan report
     */
    format?: ReportFormat;
    /**
     * Node subclass used to construct each page or asset root
     */
    model?: NodeModel;
    /**
     * Function applied to each item's content before it is stored and visited
     */
    preprocessor?: Preprocessor;
    /**
     * Project-specific environment name consumed by setup modules
     */
    env?: string;
}

/* ------------
   User scripts
   ------------ */

/**
 * A function passed to `Node.visit` or exported as a user-script visitor
 *
 * @param node - The node or property supplied for this visit
 * @returns A visitor result, which may control further traversal
 */
export type Visitor<N extends Node = Node> = (node: N) => unknown;

/**
 * A user-script hook invoked before or after processing
 *
 * @param settings - The active scan configuration
 * @returns The hook result
 */
export type LifecycleHook = (settings: Settings) => unknown;

/**
 * A supported visitor or lifecycle function exported by a user script
 */
export type ProcessorFunction = Visitor | LifecycleHook;

/**
 * Shape of a user script module. Dispatch is by function *name*: `export { foo as page }` is not recognised
 */
export interface UserScript<N extends Node = Node> {
    /**
     * Configuration for the scan performed by this script
     */
    settings: Settings;
    /**
     * Optional hook called once before item processing begins
     */
    before?: LifecycleHook;
    /**
     * Optional hook called once after item processing finishes
     */
    after?: LifecycleHook;
    /**
     * Optional visitor called for each page item
     */
    page?: Visitor<N>;
    /**
     * Optional visitor called for each asset item
     */
    asset?: Visitor<N>;
    /**
     * Optional visitor called for each non-property node
     */
    node?: Visitor<N>;
    /**
     * Optional visitor called for each resource node
     */
    resource?: Visitor<N>;
    /**
     * Optional visitor called for each property node
     */
    property?: Visitor<N>;
}

/* -------
   Content
   ------- */

/**
 * Item paths indexed by the root path under which they were discovered
 */
export type Listing = Record<string, string[]>;

/**
 * The response of `fetchSync`: the body is already read, so `text()` and `json()` return their results directly
 */
export interface SyncResponse {
    readonly ok: boolean;
    readonly status: number;
    readonly statusText: string;
    readonly url: string;
    /**
     * Whether the request was redirected
     */
    readonly redirected: boolean;
    readonly headers: Headers;
    text(): string;
    json(): unknown;
    arrayBuffer(): ArrayBuffer;
}

/**
 * Results of the authentication and endpoint capability probes
 */
export interface Capabilities {
    /**
     * Whether the instance accepted the current authentication
     */
    authenticated: boolean;
    /**
     * Whether the QueryBuilder endpoint responded to its capability probe
     */
    querybuilder?: boolean;
    /**
     * Whether the CRXDE endpoint responded to its capability probe
     */
    crxde?: boolean;
}

/**
 * Formatting options for `Node.getValue`
 */
export interface GetValueOptions {
    /**
     * Whether to replace `<` and `>` with HTML entities in string values
     */
    escapeHtml?: boolean;
    /**
     * Pattern to highlight in string values; strings are used as case-insensitive regular-expression sources
     */
    highlight?: string | RegExp;
    /**
     * HTML tag name or opening-and-closing tag template used to wrap string values
     */
    wrapIn?: string;
}

/**
 * Filters and bounds for reference and referrer graph traversal
 */
export interface ReferenceOptions {
    /**
     * Predicate a referenced node must pass to be included in the results
     */
    filter?: (node: Node) => unknown;
    /**
     * Maximum number of link hops to traverse; direct links have depth 1, omitted or negative values are unlimited, and
     * zero excludes all references
     */
    maxDepth?: number;
    /**
     * Maximum number of matching nodes to return; omitted or non-positive values are unlimited
     */
    maxResults?: number;
}

/* -------
   Logging
   ------- */

/**
 * Optional progress values supplied to the console progress reporter
 */
export interface ProgressOptions {
    /**
     * Number of items processed so far
     */
    current?: number;
    /**
     * Total number of items, when known
     */
    total?: number;
    /**
     * Elapsed time in the reporter's display format
     */
    time?: string;
    /**
     * Processing rate in the reporter's display format
     */
    rate?: string;
    /**
     * Estimated total duration in the reporter's display format, when available
     */
    overall?: string;
}
