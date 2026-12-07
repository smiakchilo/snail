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

/**
 * How `containsProperty` compares a property value: `'contains'` (the default) is a substring or RegExp match,
 * `'eq'`, `'equals'` and `'exact'` are synonyms for strict equality
 */
export type MatchingMode = 'contains' | 'eq' | 'equals' | 'exact';

/**
 * A read-only view of one station of AEM content: an item root (page or asset), a regular JCR node or a single
 * property. This is the main object user scripts work with: the framework hands it to `page`, `asset`, `node`,
 * `resource` and `property`, and all querying, reading and navigation goes through its methods.
 *
 * Everything is computed from the downloaded JSON; nothing is ever sent to AEM.
 * Nodes derived from a node (`find*`, `getChild*`, `getParent`, `getAncestor`, and the nodes and properties met
 * during traversal) are instances of the same class, so with `settings.model` set the model methods are available on
 * them too. In TypeScript their declared type is `Node`, so cast them to the model class
 */
export class Node {
    /**
     * The JCR path of the station. Property stations use `<node path>@<property name>`, and the elements of a
     * multi-value property use `<node path>@<property name>[<index>]`
     */
    path: string;
    /**
     * The raw JSON of the station: an object for nodes and item roots, or the property value (string, number,
     * boolean or `null`) for properties
     */
    value: JcrValue;
    /**
     * The item root (page or asset) this station belongs to. It is `undefined` for the item root itself and for
     * nodes created by `getChild`/`getChildren` on an item root
     */
    host: Node | undefined;
    /**
     * Set on nodes returned by the reference methods: the chain of properties through which the node was reached
     */
    declare obtainedVia?: ViaEntry[];

    /**
     * Creates a node. User scripts normally do not call this; the framework creates nodes while traversing an item
     *
     * @param path - The JCR path of the station (`@name` suffix for properties)
     * @param value - The JSON object of the node, or the value of the property
     * @param host - The item root that contains the station; omit it for the item root itself
     */
    constructor(path: string, value: JcrValue, host?: Node) {
        this.path = path;
        this.value = value;
        this.host = host;
    }

    /**
     * Looks for a property, searched in the whole subtree, with the given name and, optionally, the given value.
     * On a page or asset the search starts at its `jcr:content`
     *
     * @param name - The property name to match exactly; `'*'`, an empty string, `null` or `undefined` match any name
     * @param value - What the property value must contain (a substring or a RegExp), or must equal when `matching` is
     * `'eq'`, `'equals'` or `'exact'`. When omitted, any value matches. Do not reuse a RegExp with the `g` flag,
     * because it keeps state between calls
     * @param matching - `'contains'` (the default) for a substring or RegExp match on the stringified value,
     * `'eq'`, `'equals'` or `'exact'` for strict equality (`===`) with `value`
     * @returns The first matching property node in traversal order, or `undefined` when nothing matches
     */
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

    /**
     * Tells whether the text is found in the value of this property, or in the value of any property in this
     * node's subtree (on a page or asset the search starts at its `jcr:content`)
     *
     * @param value - A substring (case-sensitive) or a RegExp tested against the stringified property values; the
     * `lastIndex` of a RegExp with the `g` or `y` flag is reset, so such an object can be reused
     * @returns `true` if at least one property value matches
     */
    containsText(value: string | RegExp): boolean {
        if (this.is('property')) {
            if (isString(value)) {
                return !!this.value && this.value.toString().includes(value);
            } else if (isRegExp(value)) {
                value.lastIndex = 0;
                const found = !!this.value && value.test(this.value.toString());
                value.lastIndex = 0;
                return found;
            }
        }
        return this.findProperties((prop) => prop.containsText(value)).length > 0;
    }

    /**
     * Collects every station, both nodes and properties, in the subtree for which the filter is truthy.
     * On a page or asset the search starts at its `jcr:content`; on any other node it starts at the node itself.
     * Each element of a multi-value property is a separate property node
     *
     * @param filter - A predicate called with each station; a truthy result selects it. A non-function argument
     * yields an empty array
     * @returns The matching stations in traversal order, or an empty array
     */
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

    /**
     * Finds the first station, either a node or a property, in the subtree for which the filter is truthy.
     * The search stops at the first match. On a page or asset it starts at its `jcr:content`; on any other node it
     * starts at the node itself
     *
     * @param filter - A predicate called with each station; a truthy result selects it. A non-function argument
     * yields `undefined`
     * @returns The first match in traversal order, or `undefined` when nothing matches
     */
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

    /**
     * Collects every property in the subtree for which the filter is truthy. Nodes are never passed to the filter.
     * Multi-value properties produce one property node per element (`@tags[0]`, `@tags[1]`)
     *
     * @param filter - A predicate called with each property node; a truthy result selects it
     * @returns The matching property nodes in traversal order, or an empty array
     */
    findProperties(filter: NodeFilter): Node[] {
        return this.findAll((r) => r.is('property') && filter(r));
    }

    /**
     * Finds the first property in the subtree for which the filter is truthy. Nodes are never passed to the filter.
     * For a multi-value property the match is a single element (`@tags[0]`), not the whole array
     *
     * @param filter - A predicate called with each property node; a truthy result selects it
     * @returns The first matching property node in traversal order, or `undefined` when nothing matches
     */
    findProperty(filter: NodeFilter): Node | undefined {
        return this.find((r) => r.is('property') && filter(r));
    }

    /**
     * Finds the first non-property node in the subtree for which the filter is truthy. On a page or asset the
     * search starts at its `jcr:content`, which is itself a candidate
     *
     * @param filter - A predicate called with each node (properties are skipped); a truthy result selects it
     * @returns The first matching node in traversal order, or `undefined` when nothing matches
     */
    findNode(filter: NodeFilter): Node | undefined {
        return this.find((r) => !r.is('property') && filter(r));
    }

    /**
     * Collects every non-property node in the subtree for which the filter is truthy. On a page or asset the
     * search starts at its `jcr:content`, which is itself a candidate
     *
     * @param filter - A predicate called with each node (properties are skipped); a truthy result selects it
     * @returns The matching nodes in traversal order, or an empty array
     */
    findNodes(filter: NodeFilter): Node[] {
        return this.findAll((r) => !r.is('property') && filter(r));
    }

    /**
     * Finds the first page or asset that this item links to (through `/content/...` strings in its properties).
     * The promise settles only after the whole scan has finished, so rows written after the `await` appear after
     * the rows of all items.
     * Several reference calls per item are allowed. On anything but a page or asset the result is empty. Without
     * `settings.references` the first reference query of an online scan needs the content cache
     * (`cacheResourceContent`); otherwise the promise is rejected and the scan stops
     *
     * @param filterOrOptions - An optional predicate called with each candidate (a model instance), or a
     * `ReferenceOptions` object. Without a filter the search follows links up to the default depth of 3 hops;
     * with a filter the depth is unlimited
     * @param options - A `ReferenceOptions` object, used when the first argument is a predicate; it is not modified
     * @returns The nearest match, or `undefined` when there is none. The node carries `obtainedVia`, the chain of
     * properties through which it was reached
     */
    findReference(
        filterOrOptions?: NodeFilter | ReferenceOptions,
        options?: ReferenceOptions,
    ): Promise<Node | undefined> {
        return this.listReferences(filterOrOptions, options).then((refs) => firstOf(refs));
    }

    /**
     * Finds the pages and assets that this item links to (through `/content/...` strings in its properties),
     * directly or through other items. Only items scanned in the current run are known.
     * The promise settles only after the whole scan has finished, so rows written after the `await` appear after
     * the rows of all items.
     * Several reference calls per item are allowed. On anything but a page or asset the result is empty. Without
     * `settings.references` the first reference query of an online scan needs the content cache
     * (`cacheResourceContent`); otherwise the promise is rejected and the scan stops
     *
     * @param filterOrOptions - Either a predicate called with each candidate (a model instance), or a
     * `ReferenceOptions` object with `filter`, `maxDepth` (hops to follow; direct links are depth 1) and
     * `maxResults`. When nothing limits the search, `maxDepth` defaults to 3; when only a filter is given the depth
     * is unlimited
     * @param options - A `ReferenceOptions` object, used when the first argument is a predicate; it is not modified
     * @returns The linked items, each with `obtainedVia` (the chain of properties through which it was reached);
     * an empty array when there are none
     */
    findReferences(filterOrOptions?: NodeFilter | ReferenceOptions, options?: ReferenceOptions): Promise<Node[]> {
        return this.listReferences(filterOrOptions, options).then((refs) => Array.from(refs));
    }

    /**
     * Finds the first page or asset that links to this item (through `/content/...` strings in its properties).
     * The promise settles only after the whole scan has finished, so rows written after the `await` appear after
     * the rows of all items.
     * Several reference calls per item are allowed. On anything but a page or asset the result is empty. Without
     * `settings.references` the first reference query of an online scan needs the content cache
     * (`cacheResourceContent`); otherwise the promise is rejected and the scan stops
     *
     * @param filterOrOptions - An optional predicate called with each candidate (a model instance), or a
     * `ReferenceOptions` object. Without a filter the search follows links up to the default depth of 3 hops;
     * with a filter the depth is unlimited
     * @param options - A `ReferenceOptions` object, used when the first argument is a predicate; it is not modified
     * @returns The nearest referrer, or `undefined` when there is none. The node carries `obtainedVia`, the chain of
     * properties through which it links to this item
     */
    findReferrer(
        filterOrOptions?: NodeFilter | ReferenceOptions,
        options?: ReferenceOptions,
    ): Promise<Node | undefined> {
        return this.listReferrers(filterOrOptions, options).then((refs) => firstOf(refs));
    }

    /**
     * Finds the pages and assets that link to this item (through `/content/...` strings in their properties),
     * directly or through other items. Only items scanned in the current run are known.
     * The promise settles only after the whole scan has finished, so rows written after the `await` appear after
     * the rows of all items.
     * Several reference calls per item are allowed. On anything but a page or asset the result is empty. Without
     * `settings.references` the first reference query of an online scan needs the content cache
     * (`cacheResourceContent`); otherwise the promise is rejected and the scan stops
     *
     * @param filterOrOptions - Either a predicate called with each candidate (a model instance), or a
     * `ReferenceOptions` object with `filter`, `maxDepth` (hops to follow; direct links are depth 1) and
     * `maxResults`. When nothing limits the search, `maxDepth` defaults to 3; when only a filter is given the depth
     * is unlimited
     * @param options - A `ReferenceOptions` object, used when the first argument is a predicate; it is not modified
     * @returns The referring items, each with `obtainedVia` (the chain of properties through which it links);
     * an empty array when there are none
     */
    findReferrers(filterOrOptions?: NodeFilter | ReferenceOptions, options?: ReferenceOptions): Promise<Node[]> {
        return this.listReferrers(filterOrOptions, options).then((refs) => Array.from(refs));
    }

    /**
     * Reads a value from the node's content object (`jcr:content` for a page or asset), walking nested objects
     *
     * @param key - A property name or a nested path whose segments are separated by `.` or `/`
     * (`'jcr:title'`, `'par/text/text'`). Property names that themselves contain a dot cannot be reached
     * @returns The raw JSON value (a string, number, boolean, object or array for multi-value properties),
     * `undefined` when the last segment does not exist, or `null` when the path cannot be walked or this is a
     * property node
     */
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

    /**
     * Reconstructs an ancestor of this station. It works only for stations inside an item (those that have a
     * `host`); the item root itself has no ancestors
     *
     * @param depth - How many levels to go up: 1 (the default) is the parent, 2 the grandparent, and so on.
     * For a property node 1 is the node that owns the property
     * @returns A new base `Node` whose path does not include `/jcr:content`, or `null` when the station has no host,
     * `depth` is below 1, or the ancestor would be the item root or higher
     */
    getAncestor(depth = 1): Node | null {
        if (!this.host || depth < 1) {
            return null;
        }
        let relativePath = this.getPath()
            .substring(this.host.getPath().length)
            .replace(/^\/+|\/+$/g, '');
        if (this.is('property')) {
            // The last `@` separates the property name; an `@` inside a node name belongs to that name
            const at = relativePath.lastIndexOf('@');
            relativePath = relativePath.slice(0, at) + '/' + relativePath.slice(at + 1);
        }
        relativePath = relativePath
            .split('/')
            .slice(0, -1 * depth)
            .join('/');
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
        return deriveNode(this, this.host.path + '/' + relativePath, contentObject, this.host);
    }

    /**
     * Gets a direct or nested child node. For a page or asset the lookup is done inside its `jcr:content`.
     * The child's `host` is this node, so on children of an item root `getPage()` and `getParent()` return `null`
     *
     * @param path - A child name or a nested path of names separated by `/` or `\`
     * (`'root/responsivegrid/text'`). When omitted or empty, the node itself is returned
     * @returns A new node of this node's class, or `null` when any segment is missing or is not an object
     */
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
        const nextNode = deriveNode(this, this.path + '/' + firstChunk, child, this);
        if (!restOfChunks.length) {
            return nextNode;
        }
        return nextNode.getChild(restOfChunks);
    }

    /**
     * Lists the direct child nodes, meaning the object-valued entries of the content object (`jcr:content` for a
     * page or asset). Properties and arrays are not included.
     * The children share this node's `host`, so children of an item root have no host and their `getPage()` and
     * `getParent()` return `null`
     *
     * @returns New nodes of this node's class in the order of the JSON, or an empty array for a property node or a
     * node without children
     */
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
                result.push(deriveNode(this, this.path + '/' + key, value, this.host));
            }
        }
        return result;
    }

    /**
     * Gives the JSON object that holds the node's own properties and children: `jcr:content` for a page or asset,
     * the node's value for any other node. The object is live, so changes made through `set` are visible in it
     *
     * @returns The JSON object, or `null` for property nodes
     */
    getContentObject(): JcrObject | null {
        if (!isObject(this.value)) {
            return null;
        }
        const content = this.value['jcr:content'];
        return isObject(content) ? content : this.value;
    }

    /**
     * Gives the short name of the station
     *
     * @returns The last path segment; for a property node the part after `@` (`'jcr:title'`, or `'tags[1]'` for an
     * element of a multi-value property)
     */
    getName(): string {
        return (
            this.is('property') ? this.path.slice(this.path.lastIndexOf('@') + 1) : this.path.split('/').pop()
        ) as string;
    }

    /**
     * Gets the sibling node that follows this one among the parent's children. It is meaningful only for nodes that
     * have a host, because it relies on `getParent()`
     *
     * @returns The next sibling node, or `null` when this is the last child or the parent cannot be determined
     */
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

    /**
     * Gets the page this station belongs to
     *
     * @returns This node if it is a page, the host if the host is a page, otherwise `null` (for example for assets
     * and for children of an item root, which have no host)
     */
    getPage(): Node | null {
        if (this.is('page')) {
            return this;
        }
        return this.host && this.host.is('page') ? this.host : null;
    }

    /**
     * Gets the parent of this station; a shortcut for `getAncestor(1)`
     *
     * @returns A new base `Node` whose path does not include `/jcr:content`, or `null` when there is no host or the
     * parent would be the item root or higher
     */
    getParent(): Node | null {
        return this.getAncestor(1);
    }

    /**
     * Gets the full JCR path of the station
     *
     * @returns The path, with an `@name` suffix for properties (`@name[i]` for elements of a multi-value property)
     */
    getPath(): string {
        return this.path;
    }

    /**
     * Gets the node's `jcr:primaryType`. It is read from the node itself (the item root keeps the guessed
     * `cq:Page` or `dam:Asset`), not from `jcr:content`
     *
     * @returns The primary type, or `undefined` for property nodes and when the type is missing or not a string
     */
    getPrimaryType(): string | undefined {
        return isObject(this.value) ? asString(this.value['jcr:primaryType']) : undefined;
    }

    /**
     * Gets the `sling:resourceType` of the node (for a page or asset, of its `jcr:content`)
     *
     * @returns The resource type, or `undefined` when it is missing or not a string
     */
    getResourceType(): string | undefined {
        return asString(this.getContentObject()?.['sling:resourceType']);
    }

    /**
     * Gets the `cq:template` of the node (for a page, of its `jcr:content`)
     *
     * @returns The template path, or `undefined` when it is missing or not a string
     */
    getTemplate(): string | undefined {
        return asString(this.getContentObject()?.['cq:template']);
    }

    /**
     * Gets the `jcr:title` of the node (for a page or asset, of its `jcr:content`)
     *
     * @returns The title, or `undefined` when it is missing or not a string
     */
    getTitle(): string | undefined {
        return asString(this.getContentObject()?.['jcr:title']);
    }

    /**
     * Gets the station's value, prepared for output. Strings can be HTML-escaped, highlighted and wrapped (in this
     * order) via `options`, which is useful because report cells are raw HTML. Objects are returned as indented JSON
     * text, unescaped; other values (numbers, booleans, `null`) are returned as they are
     *
     * @param options - Formatting of string values; ignored for other kinds of values
     * @param options.escapeHtml - Replace `<` and `>` with HTML entities
     * @param options.highlight - A RegExp, or a string used as the source of a case-insensitive global RegExp (its
     * special characters are not escaped), whose matches are wrapped in `<mark>` tags
     * @param options.wrapIn - A tag name (`'code'`) or a tag template (`'<code class="x"></code>'`) to wrap the
     * result in
     * @returns The (possibly formatted) string, the JSON text for an object, or the raw primitive value
     */
    getValue(options: GetValueOptions = {}): JcrValue {
        let result = this.value;
        if (isString(result)) {
            const highlight = isString(options.highlight) ? new RegExp(options.highlight, 'gi') : options.highlight;
            if (options.escapeHtml) {
                result = escapeAndMark(result, isRegExp(highlight) ? highlight : undefined);
            } else if (isRegExp(highlight)) {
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
            if (options.escapeHtml) {
                result = escapeHtml(result);
            }
        }
        return result;
    }

    /**
     * Tells whether the last replication action of the node (for a page or asset, of its `jcr:content`) was an
     * activation. This is not a complete "is published" check, as it ignores deactivation dates, publishing
     * schedules and other project-specific rules; domain models can build a stricter check on top of it
     *
     * @returns `true` if `cq:lastReplicationAction` equals `'Activate'`
     */
    isActivated(): boolean {
        return this.getContentObject()?.['cq:lastReplicationAction'] === 'Activate';
    }

    /**
     * Tells whether the page redirects to another location (page properties > Advanced > Redirect). Domain models
     * override it for projects that keep redirects in other properties
     *
     * @returns `true` if the content object has a non-empty `cq:redirectTarget`
     */
    isRedirected(): boolean {
        return !!this.get('cq:redirectTarget');
    }

    /**
     * Tells whether the station is a live page: activated and not a redirect. Domain models extend it with
     * project rules (such as excluding test content) by overriding it and calling `super.isPublished()`.
     * Redirects are checked through `isRedirected()`, so overriding that method changes the result here as well
     *
     * @returns `true` for a page for which `isActivated()` is `true` and `isRedirected()` is `false`
     */
    isPublished(): boolean {
        return this.is('page') && this.isActivated() && !this.isRedirected();
    }

    /**
     * Tells whether the station is of the given kind. The type is matched case-insensitively for the keywords
     * below, and exactly for primary types
     *
     * @param type - One of `'page'` (`cq:Page`), `'asset'` (`dam:Asset`), `'node'` or `'resource'` (anything that is
     * not a property), `'property'` (a station whose path contains `@` and whose value is not an object), or a JCR
     * primary type such as `'nt:unstructured'`
     * @returns `true` if the station matches; `false` otherwise, including when `type` is not a string
     */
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
            // A property is a scalar below a node, so an `@` in the name of an item or node (`logo@2x.png`) does not
            // make that node a property
            return this.path.includes('@') && !isObject(this.value);
        }
        return this.getPrimaryType() === type;
    }

    /**
     * Lazy variant of `findReferences`: yields the linked pages and assets one by one, so the caller can stop early.
     * The same restrictions apply: the promise settles after the whole scan, and the result is empty for anything
     * but a page or asset
     *
     * @param filterOrOptions - Either a predicate called with each candidate, or a `ReferenceOptions` object with
     * `filter`, `maxDepth` and `maxResults`. When nothing limits the search, `maxDepth` defaults to 3
     * @param options - A `ReferenceOptions` object, used when the first argument is a predicate
     * @returns A promise of a generator of the linked items, each with `obtainedVia`
     */
    listReferences(
        filterOrOptions?: NodeFilter | ReferenceOptions,
        options?: ReferenceOptions,
    ): Promise<Generator<Node, void>> {
        const listingOptions = prepareListingOptions(filterOrOptions, options);
        return new Promise((resolve) => {
            referenceManager().addCallback(this.path, resolve, 'listReferences', listingOptions);
        });
    }

    /**
     * Lazy variant of `findReferrers`: yields the pages and assets that link to this item one by one, so the caller
     * can stop early. The same restrictions apply: the promise settles after the whole scan, and the result is empty
     * for anything but a page or asset
     *
     * @param filterOrOptions - Either a predicate called with each candidate, or a `ReferenceOptions` object with
     * `filter`, `maxDepth` and `maxResults`. When nothing limits the search, `maxDepth` defaults to 3
     * @param options - A `ReferenceOptions` object, used when the first argument is a predicate
     * @returns A promise of a generator of the referring items, each with `obtainedVia`
     */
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
     * Changes the in-memory JSON of the node's content object (`jcr:content` for a page or asset). Nothing is
     * written to AEM, and the change lasts only for the current run. It does nothing for property nodes or when an
     * intermediate segment is missing
     *
     * @param key - A property name or a nested path whose segments are separated by `.` or `/`
     * (`'jcr:title'`, `'par/text/text'`); every segment except the last must already be an object
     * @param value - The new value for the last segment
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
     * Low-level depth-first traversal of this station and everything below it. Processors are dispatched by
     * function name: `page`, `asset`, `node`, `resource` and `property` are called only for matching stations,
     * and an anonymous function (an inline arrow) is called for every station. For a page the chain is
     * `page`, `node`, `resource`, then anonymous; a truthy result stops the chain.
     * A result other than `undefined` stops the descent into the station and is returned.
     * Pages and assets nested inside an item are not entered
     *
     * @param processors - The functions to call with each station; `undefined` entries are ignored
     * @returns The first result other than `undefined` (for a multi-value property, an array of such results), or
     * `undefined` when the traversal completed or the result is a Promise (promises are tracked and awaited by the
     * framework before `after()`)
     */
    visit(...processors: Array<Visitor | undefined>): unknown {
        const visitingResult = traverse(this, this.host || this, visitorErrorHandlers.get(this), ...processors);
        return isPromise(visitingResult) ? undefined : visitingResult;
    }

    /**
     * Gives the node where the `find*` methods start looking
     *
     * @returns A node for `jcr:content` when this is a page or asset, otherwise this node
     */
    private searchRoot(): Node {
        if (this.is('page') || this.is('asset')) {
            const content = isObject(this.value) ? this.value['jcr:content'] : undefined;
            return deriveNode(this, this.path + '/jcr:content', content ?? null, this);
        }
        return this;
    }

    /* -------------------
       Static node methods
       ------------------- */

    /**
     * Waits for all asynchronous processor results collected during traversal. Used by the framework before
     * `after()`; scripts do not need to call it
     *
     * @returns The resolved values of the processors
     * @throws The reason of the first rejected processor promise that had no item-level error handler
     */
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

    /**
     * Guesses the JCR primary type of an item or node from its path and, when available, its content
     *
     * @param path - The JCR path (`/content/dam/...` is DAM, other `/content/...` is pages)
     * @param content - The JSON of the item, whose `jcr:primaryType` (`dam:AssetContent`, `cq:PageContent`) wins
     * over the path
     * @returns `'dam:Asset'`, `'cq:Page'`, `'dam:AssetContent'`, `'cq:PageContent'` (for paths ending in
     * `/jcr:content`) or `'nt:unstructured'`
     */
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

/**
 * Runs `node.visit` with an item-level error handler, so that a rejected asynchronous processor is reported for the
 * item instead of aborting the whole scan. The previous handler is restored afterwards
 *
 * @param node - The item root to traverse
 * @param onError - Called with the reason of every rejected processor promise
 * @param processors - The processor functions, as for `Node.visit`
 * @returns The result of `node.visit`
 */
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

/**
 * Creates a node of the same class as `from`, so that `settings.model` methods stay available on derived nodes
 *
 * @param from - The node whose class (the model or `Node`) is used
 * @param path - The path of the new node
 * @param value - The JSON value of the new node
 * @param host - The item root of the new node
 * @returns The new node
 */
function deriveNode(from: Node, path: string, value: JcrValue, host?: Node): Node {
    return new (from.constructor as NodeModel)(path, value, host);
}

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
                const newResource = deriveNode(target, `${target.path}@${entryKey}[${i}]`, element, host);
                const newResult = traverse(newResource, host, onError, ...processors);
                isBreakingResult(newResult) && breakingResults.push(newResult);
            }
            if (breakingResults.length > 0) {
                return breakingResults;
            }
        } else if (isObject(entryValue)) {
            const newResource = deriveNode(target, target.path + '/' + entryKey, entryValue, host);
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
            const newResource = deriveNode(target, target.path + '@' + entryKey, entryValue, host);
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

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Escapes the text for HTML and wraps the matches of the pattern in `<mark>`. The pattern is matched against the text
 * as it is, not against its escaped form. Like `String.replace`, a pattern without the `g` flag marks only the first
 * match
 */
function escapeAndMark(text: string, pattern: RegExp | undefined): string {
    if (!pattern) {
        return escapeHtml(text);
    }
    const global = pattern.global ? pattern : new RegExp(pattern.source, pattern.flags + 'g');
    let result = '';
    let end = 0;
    for (const match of text.matchAll(global)) {
        result += escapeHtml(text.slice(end, match.index)) + `<mark>${escapeHtml(match[0])}</mark>`;
        end = match.index + match[0].length;
        if (!pattern.global) {
            break;
        }
    }
    return result + escapeHtml(text.slice(end));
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
