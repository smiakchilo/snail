import type { Node } from './processor/node.ts';

/* ----------------------
   JSON content (from AEM)
   ---------------------- */

export type JcrPrimitive = string | number | boolean | null;
export type JcrValue = JcrPrimitive | JcrValue[] | JcrObject;
export interface JcrObject {
    [key: string]: JcrValue;
}

/* --------
   Settings
   -------- */

/**
 * Time-to-live: "500ms", "30s"/"30sec", "10m"/"10min", "2h"/"2hr", "1d", a number of milliseconds, or `true` (any existing entry is fresh)
 */
export type Span = string | number | true;

export type ReportFormat = 'html' | 'csv';

export type Preprocessor = (path: string, content: JcrObject) => JcrObject | Promise<JcrObject>;

/**
 * A class (usually extending `Node`) that is instantiated for each page/asset root
 */
export type NodeModel<N extends Node = Node> = new (path: string, value: JcrValue, host?: Node) => N;

export interface Settings {
    /**
     * AEM base URL
     */
    url: string;
    /**
     * Content root(s). `cache:/content/x` reads only from the local content cache
     */
    path: string | string[];
    /**
     * `user:password` for the form login. Without it, Adobe-hosted AEM (`*.adobeaemcloud.com`) uses the browser sign-in
     */
    auth?: string;
    proxy?: string;
    /**
     * Concurrency for probes, tree walking and item processing. Must be a positive number
     */
    maxParallel: number;
    /**
     * `walk` forces the Sling JSON endpoints even when CRXDE is available
     */
    sourcing?: 'walk' | 'crx';
    /**
     * Builds the reference graph that `findReferences`/`findReferrers` need. Turned on automatically when a processor's
     * source text contains a call such as `.findReferences(`; set it for calls made through helpers or aliases
     */
    references?: boolean;
    cacheResourceList?: Span | false;
    cacheResourceContent?: Span | false;
    storagePath?: string;
    format?: ReportFormat;
    model?: NodeModel;
    preprocessor?: Preprocessor;
    /**
     * Consumed by project setup modules only
     */
    env?: string;
}

/* ------------
   User scripts
   ------------ */

/**
 * A function passed to `Node.visit` or exported by a user script as `page`, `asset`, `node`, `resource` or `property`
 */
export type Visitor<N extends Node = Node> = (node: N) => unknown;

/**
 * `before(settings)` / `after(settings)` exported by a user script
 */
export type LifecycleHook = (settings: Settings) => unknown;

/**
 * Anything a user script exports for the runner; the runner dispatches by function *name*
 */
export type ProcessorFunction = Visitor | LifecycleHook;

/**
 * Shape of a user script module. Dispatch is by function *name*: `export { foo as page }` is not recognised
 */
export interface UserScript<N extends Node = Node> {
    settings: Settings;
    before?: LifecycleHook;
    after?: LifecycleHook;
    page?: Visitor<N>;
    asset?: Visitor<N>;
    node?: Visitor<N>;
    resource?: Visitor<N>;
    property?: Visitor<N>;
}

/* -------
   Content
   ------- */

/**
 * Item paths grouped by the root they were listed under
 */
export type Listing = Record<string, string[]>;

export interface Capabilities {
    authenticated: boolean;
    querybuilder?: boolean;
    crxde?: boolean;
}

export interface GetValueOptions {
    escapeHtml?: boolean;
    highlight?: string | RegExp;
    /**
     * A tag name (`code`) or a tag template (`<code class="x"></code>`)
     */
    wrapIn?: string;
}

export interface ReferenceOptions {
    filter?: (node: Node) => unknown;
    maxDepth?: number;
    maxResults?: number;
}

/* -------
   Logging
   ------- */

export interface ProgressOptions {
    current?: number;
    total?: number;
    time?: string;
    rate?: string;
    overall?: string;
}
