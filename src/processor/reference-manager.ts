import type { Node } from './node.ts';
import type { NodeModel, ReferenceOptions } from '../types.ts';

type ReferenceMethod = 'listReferences' | 'listReferrers';
type ReferenceCallback = [
    resolve: (refs: Generator<Node, void>) => void,
    method: ReferenceMethod,
    options: ReferenceOptions,
];

let referenceManager: ReferenceManager | undefined;

export default function instance(): ReferenceManager {
    if (!referenceManager) {
        referenceManager = new ReferenceManager();
    }
    return referenceManager;
}

/**
 * Called on the first reference query of a scan that started with the graph off. It throws to refuse the switch
 */
export type ActivationHook = (path: string) => void;

class ReferenceManager {
    callbacks: Record<string, ReferenceCallback[]> = {};
    storage: Record<string, ReferencedNode> = {};
    private finalized = false;
    private enabled = false;
    private activate: ActivationHook | undefined;

    /**
     * Starts a new scan
     *
     * @param enabled - Whether the graph is built from the start of this scan
     * @param activate - When the graph is off, the first reference query calls this hook and then switches the graph
     * on; the caller must check in the items loaded before that moment. Without a hook, reference queries throw
     */
    begin(enabled: boolean, activate?: ActivationHook): void {
        this.enabled = enabled;
        this.activate = activate;
        this.finalized = false;
    }

    /**
     * Whether the graph is being built, so that loaded items must be checked in
     */
    isEnabled(): boolean {
        return this.enabled;
    }

    addCallback(
        path: string,
        callback: ReferenceCallback[0],
        methodName: ReferenceMethod,
        options: ReferenceOptions,
    ): void {
        if (!this.enabled && this.activate) {
            this.activate(path);
            this.enabled = true;
            this.activate = undefined;
        }
        if (!this.enabled) {
            throw new Error(`Reference queries are not enabled (${path}): set \`references: true\` in the settings`);
        }
        if (this.finalized) {
            // The graph is gone, so a late call (e.g. from `after()`) can only be answered with an empty result
            callback(emptyReferences());
            return;
        }
        const entries = this.callbacks[path] ?? [];
        entries.push([callback, methodName, options]);
        this.callbacks[path] = entries;
    }

    checkIn(node: Node): void {
        if ((!node.is('page') && !node.is('asset')) || this.storage[node.path]) {
            return;
        }
        const newReferencedNode = new ReferencedNode(node);
        extractReferences(node).forEach(([link, path]) => newReferencedNode.addDownstreamReference(link, path));
        this.storage[node.path] = newReferencedNode;
    }

    finalize(): void {
        // A graph that was never switched on stays off: later queries (e.g. from `after()`) are rejected
        this.activate = undefined;
        if (!this.enabled) {
            return;
        }
        for (const node of Object.values(this.storage)) {
            for (const [path, via] of Object.entries(node.downstream)) {
                const referencedNode = this.storage[path];
                referencedNode && referencedNode.addUpstreamReference(node.path, via);
            }
        }
        for (const [path, entries] of Object.entries(this.callbacks)) {
            // Nodes that are not pages/assets, or were not scanned, are not in the graph: they have no references
            const referencedNode = this.storage[path];
            for (const [callback, methodName, options] of entries) {
                callback(referencedNode ? referencedNode[methodName](this.storage, options) : emptyReferences());
            }
        }
        this.callbacks = {};
        this.storage = {};
        this.finalized = true;
    }
}

function* emptyReferences(): Generator<Node, void> {}

class ReferencedNode {
    readonly node: Node;
    readonly downstream: Record<string, ViaEntry> = {};
    readonly upstream: Record<string, ViaEntry> = {};

    constructor(node: Node) {
        this.node = node;
    }

    addDownstreamReference(path: string, via: ViaEntry): void {
        this.downstream[path] = via;
    }

    addUpstreamReference(path: string, via: ViaEntry): void {
        this.upstream[path] = via;
    }

    get host(): Node | undefined {
        return this.node.host;
    }

    get path(): string {
        return this.node.path;
    }

    get value(): Node['value'] {
        return this.node.value;
    }

    *listReferences(storage: Record<string, ReferencedNode>, options: ReferenceOptions): Generator<Node, void> {
        yield* this.listRefs(storage, 'downstream', options);
    }

    *listReferrers(storage: Record<string, ReferencedNode>, options: ReferenceOptions): Generator<Node, void> {
        yield* this.listRefs(storage, 'upstream', options);
    }

    private *listRefs(
        storage: Record<string, ReferencedNode>,
        collectionName: 'downstream' | 'upstream',
        options: ReferenceOptions,
    ): Generator<Node, void> {
        if (Object.keys(this[collectionName]).length === 0) {
            return;
        }
        const maxDepth = options && typeof options.maxDepth === 'number' ? options.maxDepth : -1;
        const maxResults = options && typeof options.maxResults === 'number' ? options.maxResults : -1;
        const refQueue = Object.entries(this[collectionName]).map(([path, via]) => new Reference(path, via));
        const usedPaths = new Set([this.path]);
        let yieldedCount = 0;
        // First in, first out: the nearest items come first, and links keep their document order within a level
        for (let head = 0; head < refQueue.length; head++) {
            const ref = refQueue[head] as Reference;
            if (usedPaths.has(ref.path)) {
                continue;
            }
            const refNode = storage[ref.path];
            if (!refNode) {
                continue;
            }
            if (!options.filter || options.filter(refNode.node)) {
                const newDerivedNode = new (refNode.node.constructor as NodeModel)(
                    refNode.path,
                    refNode.value,
                    refNode.host,
                );
                newDerivedNode.obtainedVia = Array.isArray(ref.via) ? ref.via : [ref.via];
                yield newDerivedNode;
                yieldedCount++;
            }
            usedPaths.add(ref.path);
            if (maxResults > 0 && yieldedCount >= maxResults) {
                break;
            }
            for (const [path, via] of Object.entries(refNode[collectionName])) {
                const newRef = collectionName === 'downstream' ? ref.extendTo(path, via) : ref.extendFrom(path, via);
                if (maxDepth > -1 && newRef.depth > maxDepth) {
                    continue;
                }
                refQueue.push(newRef);
            }
        }
    }
}

class Reference {
    readonly path: string;
    readonly via: ViaEntry | ViaEntry[];

    constructor(path: string, via: ViaEntry | ViaEntry[]) {
        this.path = path;
        this.via = via;
    }

    extendFrom(otherPath: string, otherVia: ViaEntry): Reference {
        return new Reference(otherPath, mergeViaEntries(otherVia, this.via));
    }

    extendTo(otherPath: string, otherVia: ViaEntry): Reference {
        return new Reference(otherPath, mergeViaEntries(this.via, otherVia));
    }

    get depth(): number {
        return Array.isArray(this.via) ? this.via.filter((item) => item.path).length : 0;
    }
}

export class ViaEntry {
    readonly path: string;
    readonly propertyPath: string;

    constructor(nodePath: string, propertyPath: string) {
        this.path = nodePath;
        this.propertyPath = propertyPath;
    }
    toString(): string {
        return [this.path, this.propertyPath].filter(Boolean).join(' ');
    }
}

function extractReferences(node: Node): Array<[string, ViaEntry]> {
    const refs: Array<[string, ViaEntry]> = [];
    node.visit(function property(prop: Node) {
        const regexp = /(?<!\w)\/content(?:\/(?:\w+:)?[-\w%]+(?:\.[-\w%]+)*)*/gi;
        const text = String(prop.getValue());
        let matches = regexp.exec(text);
        while (matches !== null) {
            refs.push([toItemPath(matches[0]), new ViaEntry(node.path, prop.path.substring(node.path.length + 1))]);
            matches = regexp.exec(text);
        }
    });
    return refs;
}

// Dots belong to names (`logo.png`, `v1.5`), but a link to a page usually ends in `.html` or `.<selectors>.json`, which
// is not part of the page's path. In the DAM only `.html` is stripped, because a `.json` there is an asset
function toItemPath(link: string): string {
    const suffix = link.startsWith('/content/dam/') ? /\.html?$/i : /\.(?:[-\w]+\.)*(?:html?|json|xml)$/i;
    return link.replace(suffix, '');
}

// The stored ViaEntry objects are shared by every chain, so they are only collected here, never modified
function mergeViaEntries(...args: Array<ViaEntry | ViaEntry[]>): ViaEntry[] {
    return args.flat();
}

/*
import { Node } from './node.js';
instance().checkIn(new Node('/content/node1', { 'jcr:primaryType': 'cq:Page', 'jcr:content': {'node1Url': '/content/node2'} }));
instance().checkIn(new Node('/content/node2', { 'jcr:primaryType': 'cq:Page', 'jcr:content': {'node2Url': '/content/node3'} }));
instance().checkIn(new Node('/content/node3', { 'jcr:primaryType': 'cq:Page', 'jcr:content': {'node3Url': '/content/node4'} }));
instance().checkIn(new Node('/content/node4', { 'jcr:primaryType': 'cq:Page', 'jcr:content': {'node4Url': '/content/node1 /content/node5'} }));
instance().checkIn(new Node('/content/node5', { 'jcr:primaryType': 'cq:Page', 'jcr:content': {'node5Url': '/content/node5'} }));
instance().checkIn(new Node('/content/node6', { 'jcr:primaryType': 'cq:Page', 'jcr:content': {'foo': 'bar'} }));
instance().finalize();

const storage = instance().storage;
const currentNode = storage['/content/node2'];
console.log('Current node is', currentNode.path);
// console.log('\nReferences (downstream):');
// for (let reference of currentNode.listReferences(storage)) {
//     console.log(reference.path, 'via', reference.obtainedVia.join(' --> ') || '');
// }
console.log('\nReferrers (upstream):');
for (let referrer of currentNode.listReferrers(storage)) {
    console.log(referrer.path, referrer.obtainedVia.length ? 'via' : '', referrer.obtainedVia.join(' --> ') || '');
}
console.log('\nReferences (downstream; synchronous):');
currentNode.getReferences(storage).forEach((reference) => {
    console.log(reference.path, 'via', reference.obtainedVia.join(' --> ') || '');
});
*/
