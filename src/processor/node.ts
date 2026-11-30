import referenceManager from './reference-manager.ts';
import type { ViaEntry } from './reference-manager.ts';
import type { GetValueOptions, JcrObject, JcrValue, NodeModel, ReferenceOptions, Visitor } from '../types.ts';
import { getFunctionName, isFunction, isNonNegativeNumber, isObject, isRegExp, isString } from '../utils.ts';

const DEFAULT_REFERENCE_DEPTH = 3;

const visitingPromises: Array<Promise<PromiseSettledResult<unknown>>> = [];
const visitorErrorHandlers = new WeakMap<Node, (error: unknown) => void>();

/**
 * Predicate used by the `find*` methods. A truthy result means "match"
 */
export type NodeFilter = (node: Node) => unknown;

export type MatchingMode = 'contains' | 'eq' | 'equals' | 'exact';

export class Node {
    path: string;
    value: JcrValue;
    host: Node | undefined;
    /**
     * Set on nodes returned by the reference methods: the chain of properties through which the node was reached
     */
    declare obtainedVia?: ViaEntry[];

    constructor(path: string, value: JcrValue, host?: Node) {
        this.path = path;
        this.value = value;
        this.host = host;
    }

    containsProperty(
        name?: string | null,
        value?: string | RegExp,
        matching: MatchingMode = 'contains',
    ): Node | undefined {
        return this.findProperty((prop) => {
            if (name && name !== '*' && prop.getName() !== name) {
                return false;
            }
            if (!value) {
                return true;
            }
            if (['eq', 'equals', 'exact'].includes(matching)) {
                return prop.getValue() === value;
            }
            return prop.containsText(value);
        });
    }

    containsText(value: string | RegExp): boolean {
        if (this.is('property')) {
            if (isString(value)) {
                return !!this.value && this.value.toString().includes(value);
            } else if (isRegExp(value)) {
                return !!this.value && value.test(this.value.toString());
            }
        }
        return this.findProperties((prop) => prop.containsText(value)).length > 0;
    }

    findAll(filter: NodeFilter): Node[] {
        if (!isFunction(filter)) {
            return [];
        }
        const target = this.searchRoot();
        const matches: Node[] = [];
        target.visit((r: Node) => {
            if (filter(r)) {
                matches.push(r);
            }
        });
        return matches;
    }

    find(filter: NodeFilter): Node | undefined {
        if (!isFunction(filter)) {
            return undefined;
        }
        const target = this.searchRoot();
        const result = target.visit((r: Node) => {
            if (filter(r)) {
                return r;
            }
        });
        // When the first match is an element of a multi-value property the traversal reports one result per element
        return (Array.isArray(result) ? result[0] : result) as Node | undefined;
    }

    findProperties(filter: NodeFilter): Node[] {
        return this.findAll((r) => r.is('property') && filter(r));
    }

    findProperty(filter: NodeFilter): Node | undefined {
        return this.find((r) => r.is('property') && filter(r));
    }

    findNode(filter: NodeFilter): Node | undefined {
        return this.find((r) => !r.is('property') && filter(r));
    }

    findNodes(filter: NodeFilter): Node[] {
        return this.findAll((r) => !r.is('property') && filter(r));
    }

    findReference(filter?: NodeFilter): Promise<Node | undefined> {
        return this.listReferences(filter).then((refs) => firstOf(refs));
    }

    findReferences(filterOrOptions?: NodeFilter | ReferenceOptions, options?: ReferenceOptions): Promise<Node[]> {
        return this.listReferences(filterOrOptions, options).then((refs) => Array.from(refs));
    }

    findReferrer(filter?: NodeFilter): Promise<Node | undefined> {
        return this.listReferrers(filter).then((refs) => firstOf(refs));
    }

    findReferrers(filterOrOptions?: NodeFilter | ReferenceOptions, options?: ReferenceOptions): Promise<Node[]> {
        return this.listReferrers(filterOrOptions, options).then((refs) => Array.from(refs));
    }

    get(key: string): JcrValue | undefined {
        let current: JcrValue | undefined = this.getContentObject() ?? undefined;
        if (!isObject(current)) {
            return null;
        }
        for (const chunk of key.split(/[.\/]/)) {
            if (!isObject(current)) {
                return null;
            }
            current = current[chunk];
        }
        return current;
    }

    getAncestor(depth = 1): Node | null {
        if (!this.host || depth < 1) {
            return null;
        }
        const relativeSegments = this.getPath()
            .substring(this.host.getPath().length)
            .replace(/^\/+|\/+$/g, '')
            .split(this.is('property') ? /[/@]/g : '/');
        let relativePath = relativeSegments.slice(0, -1 * depth).join('/');
        if (relativePath.length === 0) {
            return null;
        }
        if (this.host.is('page') || this.host.is('asset')) {
            if (relativePath.startsWith('jcr:content')) {
                relativePath = relativePath.replace(/jcr:content\/?/, '');
            }
        }
        if (!relativePath.length) {
            return null;
        }
        const contentObject = this.host.get(relativePath);
        if (!isObject(contentObject)) {
            return null;
        }
        return new Node(this.host.path + '/' + relativePath, contentObject, this.host);
    }

    getChild(path?: string): Node | null {
        const contentObject = this.getContentObject();
        if (!contentObject) {
            return null;
        }
        if (!path) {
            return this;
        }
        const firstChunk = path.split(/[\\/]/)[0] as string;
        const child = contentObject[firstChunk];
        if (!isObject(child)) {
            return null;
        }
        const restOfChunks = path.substring(firstChunk.length).replace(/^[\/\\]+/, '');
        const nextNode = new Node(this.path + '/' + firstChunk, child, this);
        if (!restOfChunks.length) {
            return nextNode;
        }
        return nextNode.getChild(restOfChunks);
    }

    getChildren(): Node[] {
        if (this.is('property')) {
            return [];
        }
        const contentObject = this.getContentObject();
        if (!contentObject) {
            return [];
        }
        const result: Node[] = [];
        for (const key of Object.keys(contentObject)) {
            const value = contentObject[key];
            if (isObject(value)) {
                result.push(new Node(this.path + '/' + key, value, this.host));
            }
        }
        return result;
    }

    /**
     * The JSON object holding the node's own properties (`jcr:content` for a page/asset); `null` for property nodes
     */
    getContentObject(): JcrObject | null {
        if (!isObject(this.value)) {
            return null;
        }
        const content = this.value['jcr:content'];
        return isObject(content) ? content : this.value;
    }

    getName(): string {
        return (this.path.includes('@') ? this.path.split('@').pop() : this.path.split('/').pop()) as string;
    }

    getNextSibling(): Node | null {
        const parent = this.getParent();
        if (!parent) {
            return null;
        }
        const siblings = parent.getChildren();
        for (let i = 0; i < siblings.length - 1; i++) {
            const sibling = siblings[i];
            const next = siblings[i + 1];
            if (sibling && next && sibling.getName() === this.getName()) {
                return next;
            }
        }
        return null;
    }

    getPage(): Node | null {
        if (this.is('page')) {
            return this;
        }
        return this.host && this.host.is('page') ? this.host : null;
    }

    getParent(): Node | null {
        return this.getAncestor(1);
    }

    getPath(): string {
        return this.path;
    }

    getPrimaryType(): string | undefined {
        return isObject(this.value) ? asString(this.value['jcr:primaryType']) : undefined;
    }

    getResourceType(): string | undefined {
        return asString(this.getContentObject()?.['sling:resourceType']);
    }

    getTemplate(): string | undefined {
        return asString(this.getContentObject()?.['cq:template']);
    }

    getTitle(): string | undefined {
        return asString(this.getContentObject()?.['jcr:title']);
    }

    /**
     * The node's value. Strings can be escaped/highlighted/wrapped via `options`; objects are JSON-stringified;
     * other values are returned as they are
     */
    getValue(options: GetValueOptions = {}): JcrValue {
        let result = this.value;
        if (isString(result)) {
            if (options.escapeHtml) {
                result = result.replace(/</g, '&lt;').replace(/>/g, '&gt;');
            }
            const highlight = isString(options.highlight) ? new RegExp(options.highlight, 'gi') : options.highlight;
            if (isRegExp(highlight)) {
                result = result.replace(highlight, (match) => `<mark>${match}</mark>`);
            }
            if (options.wrapIn) {
                if (/^<\w/.test(options.wrapIn) && /><\/\w+>$/.test(options.wrapIn)) {
                    const wrapInParts = options.wrapIn.split('><');
                    result = `${wrapInParts[0] + '>'}${result}${'<' + wrapInParts[1]}`;
                } else {
                    result = `<${options.wrapIn}>${result}</${options.wrapIn}>`;
                }
            }
        } else if (isObject(result)) {
            result = JSON.stringify(result, null, 2);
        }
        return result;
    }

    isActivated(): boolean {
        return this.getContentObject()?.['cq:lastReplicationAction'] === 'Activate';
    }

    is(type: string): boolean {
        if (!isString(type)) {
            return false;
        }
        if (type.toLowerCase() === 'asset') {
            return this.is('dam:Asset');
        }
        if (type.toLowerCase() === 'page') {
            return this.is('cq:Page');
        }
        if (type.toLowerCase() === 'node' || type.toLowerCase() === 'resource') {
            return !this.is('property');
        }
        if (type.toLowerCase() === 'property') {
            return this.path.includes('@');
        }
        return this.getPrimaryType() === type;
    }

    listReferences(
        filterOrOptions?: NodeFilter | ReferenceOptions,
        options?: ReferenceOptions,
    ): Promise<Generator<Node, void>> {
        const listingOptions = prepareListingOptions(filterOrOptions, options);
        return new Promise((resolve) => {
            referenceManager().addCallback(this.path, resolve, 'listReferences', listingOptions);
        });
    }

    listReferrers(
        filterOrOptions?: NodeFilter | ReferenceOptions,
        options?: ReferenceOptions,
    ): Promise<Generator<Node, void>> {
        const listingOptions = prepareListingOptions(filterOrOptions, options);
        return new Promise((resolve) => {
            referenceManager().addCallback(this.path, resolve, 'listReferrers', listingOptions);
        });
    }

    /**
     * Changes the in-memory JSON (nothing is written to AEM). `key` is split on `.` or `/`
     */
    set(key: string, value: JcrValue): void {
        const root = this.getContentObject();
        if (!root || !isString(key)) {
            return;
        }
        const chunks = key.split(/[.\/]/);
        const lastChunk = chunks.pop() as string;
        let current: JcrObject = root;
        for (const chunk of chunks) {
            const next = current[chunk];
            if (!isObject(next)) {
                return;
            }
            current = next;
        }
        current[lastChunk] = value;
    }

    /**
     * Low-level traversal. Processors are dispatched by function name (`page`, `asset`, `node`, `resource`,
     * `property`; inline arrows are "anonymous" and are called for every station).
     * A result other than `undefined` stops the descent and is returned
     */
    visit(...processors: Array<Visitor | undefined>): unknown {
        const visitingResult = traverse(this, this.host || this, visitorErrorHandlers.get(this), ...processors);
        return isPromise(visitingResult) ? undefined : visitingResult;
    }

    private searchRoot(): Node {
        if (this.is('page') || this.is('asset')) {
            const content = isObject(this.value) ? this.value['jcr:content'] : undefined;
            return new Node(this.path + '/jcr:content', content ?? null, this);
        }
        return this;
    }

    /* -------------------
       Static node methods
       ------------------- */

    static async completeVisitors(): Promise<unknown[]> {
        return Promise.all(
            visitingPromises.map((promise) =>
                promise.then((result) => {
                    if (result.status === 'rejected') {
                        throw result.reason;
                    }
                    return result.value;
                }),
            ),
        );
    }

    static guessType(path: string, content?: unknown): string {
        if (isObject(content)) {
            if (content['jcr:primaryType'] === 'dam:AssetContent') {
                return 'dam:Asset';
            }
            if (content['jcr:primaryType'] === 'cq:PageContent') {
                return 'cq:Page';
            }
        }
        if (path.startsWith('/content/dam') && !path.includes('/jcr:content')) {
            return 'dam:Asset';
        }
        if (path.startsWith('/content') && !path.includes('/jcr:content')) {
            return 'cq:Page';
        }
        if (path.endsWith('/jcr:content')) {
            return path.startsWith('/content/dam') ? 'dam:AssetContent' : 'cq:PageContent';
        }
        return 'nt:unstructured';
    }
}

export function visitForItem(
    node: Node,
    onError: (error: unknown) => void,
    ...processors: Array<Visitor | undefined>
): unknown {
    const previousHandler = visitorErrorHandlers.get(node);
    visitorErrorHandlers.set(node, onError);
    try {
        return node.visit(...processors);
    } finally {
        if (previousHandler) {
            visitorErrorHandlers.set(node, previousHandler);
        } else {
            visitorErrorHandlers.delete(node);
        }
    }
}

/* -----------------
   Traversal methods
   ----------------- */

function traverse(
    target: Node,
    host: Node,
    onError: ((error: unknown) => void) | undefined,
    ...processors: Array<Visitor | undefined>
): unknown {
    const matchingProcessors = getMatchingProcessors(target, processors);
    let result: unknown;
    for (const processor of matchingProcessors) {
        result = processor(target);
        if (isPromise(result)) {
            visitingPromises.push(
                Promise.resolve(result).then(
                    (value): PromiseSettledResult<unknown> => ({ status: 'fulfilled', value }),
                    (reason): PromiseSettledResult<unknown> => {
                        if (onError) {
                            onError(reason);
                            return { status: 'fulfilled', value: undefined };
                        }
                        return { status: 'rejected', reason };
                    },
                ),
            );
        }
        if (result) {
            break;
        }
    }
    const targetValue = target.value;
    if (isBreakingResult(result) || !isObject(targetValue)) {
        return result;
    }
    for (const entryKey of Object.keys(targetValue)) {
        const entryValue = targetValue[entryKey];
        if (Array.isArray(entryValue)) {
            const breakingResults: unknown[] = [];
            for (const [i, element] of entryValue.entries()) {
                const newResource = new Node(`${target.path}@${entryKey}[${i}]`, element, host);
                const newResult = traverse(newResource, host, onError, ...processors);
                isBreakingResult(newResult) && breakingResults.push(newResult);
            }
            if (breakingResults.length > 0) {
                return breakingResults;
            }
        } else if (isObject(entryValue)) {
            const newResource = new (target.constructor as NodeModel)(target.path + '/' + entryKey, entryValue, host);
            if (host && (newResource.is('page') || newResource.is('asset'))) {
                // We should not traverse pages/assets that sit inside /jcr:content of other pages/assets, or else we
                // may run into a loop or have duplicate results
                continue;
            }
            const newResult = traverse(newResource, host, onError, ...processors);
            if (isBreakingResult(newResult)) {
                return newResult;
            }
        } else if (entryValue !== undefined) {
            const newResource = new Node(target.path + '@' + entryKey, entryValue, host);
            const newResult = traverse(newResource, host, onError, ...processors);
            if (isBreakingResult(newResult)) {
                return newResult;
            }
        }
    }
}

function getMatchingProcessors(target: Node, processors: Array<Visitor | undefined>): Visitor[] {
    const processorsByName: Record<string, Visitor | undefined> = {};
    for (const processor of processors) {
        if (isVisitor(processor)) {
            processorsByName[getFunctionName(processor)] = processor;
        }
    }
    let result: Array<Visitor | undefined>;
    if (target.is('page')) {
        result = [
            processorsByName['page'],
            processorsByName['node'],
            processorsByName['resource'],
            processorsByName['anonymous'],
        ];
    } else if (target.is('asset')) {
        result = [
            processorsByName['asset'],
            processorsByName['node'],
            processorsByName['resource'],
            processorsByName['anonymous'],
        ];
    } else if (target.is('property')) {
        result = [processorsByName['property'], processorsByName['anonymous']];
    } else {
        result = [processorsByName['node'], processorsByName['resource'], processorsByName['anonymous']];
    }
    return result.filter(isVisitor);
}

function isBreakingResult(value: unknown): boolean {
    return value !== undefined;
}

/* ---------------
   Service methods
   --------------- */

// Dispatch is by function name only, so the exact parameter type is the caller's responsibility
function isVisitor(value: unknown): value is Visitor {
    return isFunction(value);
}

function isPromise(value: unknown): value is Promise<unknown> {
    return !!value && isFunction((value as { then?: unknown }).then);
}

function asString(value: JcrValue | undefined): string | undefined {
    return isString(value) ? value : undefined;
}

function firstOf(refs: Generator<Node, void>): Node | undefined {
    const first = refs.next();
    return first.done ? undefined : first.value;
}

function prepareListingOptions(
    filterOrOptions?: NodeFilter | ReferenceOptions,
    options?: ReferenceOptions,
): ReferenceOptions {
    let result: ReferenceOptions = isObject(filterOrOptions) ? filterOrOptions : isObject(options) ? options : {};
    result = { ...result };
    if (isFunction(filterOrOptions)) {
        result.filter = filterOrOptions;
    }
    if (!isNonNegativeNumber(result.maxDepth) && !isNonNegativeNumber(result.maxResults) && !result.filter) {
        result.maxDepth = DEFAULT_REFERENCE_DEPTH;
    }
    return result;
}
