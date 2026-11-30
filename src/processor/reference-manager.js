import { isFunction, isString } from '../utils.js';

let referenceManager;

export default function instance() {
    if (!referenceManager) {
        referenceManager = new ReferenceManager();
    }
    return referenceManager;
}

class ReferenceManager {
    constructor() {
        this.callbacks = {};
        this.storage = {};
    }

    addCallback(path, callback, methodName, options) {
        this.callbacks[path] = [callback, methodName, options];
    }

    checkIn(node) {
        if ((!node.is('page') && !node.is('asset')) || this.storage[node.path]) {
            return;
        }
        const newReferencedNode = new ReferencedNode(node);
        extractReferences(node).forEach(([link, path]) => newReferencedNode.addDownstreamReference(link, path));
        this.storage[node.path] = newReferencedNode;
    }

    finalize() {
        for (let node of Object.values(this.storage)) {
            for (let [path, via] of Object.entries(node.downstream)) {
                const referencedNode = this.storage[path];
                referencedNode && referencedNode.addUpstreamReference(node.path, via);
            }
        }
        for (let path of Object.keys(this.callbacks)) {
            const referencedNode = this.storage[path];
            const [callback, methodName, options] = this.callbacks[path];
            if (!referencedNode || !isFunction(referencedNode[methodName]) || !callback) {
                continue;
            }
            const result = referencedNode[methodName](this.storage, options);
            callback(result);
        }
        this.callbacks = {};
        this.storage = {};
    }
}

class ReferencedNode {
    constructor(node) {
        this.node = node;
        this.downstream = {};
        this.upstream = {};
    }

    addDownstreamReference(path, via) {
        this.downstream[path] = via;
    }

    addUpstreamReference(path, via) {
        this.upstream[path] = via;
    }

    get host() {
        return this.node.host;
    }

    get path() {
        return this.node.path;
    }

    get value() {
        return this.node.value;
    }

    * listReferences(storage, options) {
        yield * this.listRefs(storage, 'downstream', options);
    }

    * listReferrers(storage, options) {
        yield * this.listRefs(storage, 'upstream', options);
    }

    * listRefs(storage, collectionName, options) {
        if (Object.keys(this[collectionName]).length === 0) {
            return;
        }
        const maxDepth = options && typeof options.maxDepth === 'number' ? options.maxDepth : -1;
        const maxResults = options && typeof options.maxResults === 'number' ? options.maxResults : -1;
        const refQueue = Object.entries(this[collectionName]).map(([path, via]) => new Reference(path, via));
        const usedPaths = new Set([this.path]);
        let yieldedCount = 0;
        while (refQueue.length > 0) {
            const ref = refQueue.pop();
            if (usedPaths.has(ref.path)) {
                continue;
            }
            const refNode = storage[ref.path];
            if (!refNode) {
                continue;
            }
            if (!options.filter || options.filter(refNode.node)) {
                const newDerivedNode = new refNode.node.constructor(refNode.path, refNode.value, refNode.host);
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
    constructor(path, via) {
        this.path = path;
        this.via = via;
    }

    extendFrom(otherPath, otherVia) {
        return new Reference(
            otherPath,
            mergeViaEntries(otherVia, this.path, this.via)
        );
    }

    extendTo(otherPath, otherVia) {
        return new Reference(
            otherPath,
             mergeViaEntries(this.via, this.path, otherVia)
        );
    }

    get depth() {
        return Array.isArray(this.via) ? this.via.filter((item) => item.path).length : 0;
    }
}

class ViaEntry {
    constructor(nodePath, propertyPath) {
        this.path = nodePath;
        this.propertyPath = propertyPath;
    }
    toString() {
        return [this.path, this.propertyPath].filter(Boolean).join(' ');
    }
}

function extractReferences(node) {
    const refs = [];
    node.visit(function property(prop) {
        const regexp = /(?<!\w)\/content(?:\/(?:\w+:)?[-\w%]+)*/gi;
        let matches;
        while ((matches = regexp.exec(prop.getValue())) !== null) {
            refs.push([ matches[0], new ViaEntry(node.path, prop.path.substring(node.path.length + 1)) ]);
        }
    });
    return refs;
}

function mergeViaEntries(...args) {
    const result = [];
    for (const arg of args) {
        if (!arg) {
            continue;
        }
        if (!Array.isArray(arg)) {
            result.push(arg);
        } else {
            result.push(...arg);
        }
    }
    let i = 0;
    while (i < result.length - 1) {
        if (isString(result[i]) && result[i + 1] instanceof ViaEntry) {
            result[i + 1].path = result[i];
            result.splice(i, 1);
        }
        i++;
    }
    return result;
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
