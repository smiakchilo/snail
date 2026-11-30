import referenceManager from './reference-manager.js';
import { getFunctionName, isFunction, isNonNegativeNumber, isObject, isRegExp, isString } from '../utils.js';

const DEFAULT_REFERENCE_DEPTH = 3;

const visitingPromises = [];

export class Node {
    constructor(path, value, host) {
        this.path = path;
        this.value = value;
        this.host = host;
    }

    containsProperty(name, value, matching = 'contains') {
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

    containsText(value) {
        if (this.is('property')) {
            if (isString(value)) {
                return this.value && this.value.toString().includes(value);
            } else if (isRegExp(value)) {
                return this.value && value.test(this.value.toString());
            }
        }
        return this.findProperties((prop) => prop.containsText(value)).length > 0;
    }

    findAll(filter) {
        if (!isFunction(filter)) {
            return [];
        }
        const target = (this.is('page') || this.is('asset')) ?
            new Node(this.path + '/jcr:content', this.value['jcr:content'], this) :
            this;
        const matches = [];
        target.visit((r) => {
            if (filter(r)) {
                matches.push(r);
            }
        });
        return matches;
    }

    find(filter) {
        if (!isFunction(filter)) {
            return null;
        }
        const target = (this.is('page') || this.is('asset')) ?
            new Node(this.path + '/jcr:content', this.value['jcr:content'], this) :
            this;
        return target.visit((r) => {
            if (filter(r)) {
                return r;
            }
        });
    }

    findProperties(filter) {
        return this.findAll((r) => r.is('property') && filter(r));
    }

    findProperty(filter) {
        return this.find((r) => r.is('property') && filter(r));
    }

    findNode(filter) {
        return this.find((r) => !r.is('property') && filter(r));
    }

    findNodes(filter) {
        return this.findAll((r) => !r.is('property') && filter(r));
    }

    findReference(filter) {
        return this.listReferences(filter).then((refs) => refs.next().value);
    }

    findReferences(filterOrOptions, options) {
        return this.listReferences(filterOrOptions, options).then((refs) => Array.from(refs));
    }

    findReferrer(filter) {
        return this.listReferrers(filter).then((refs) => refs.next().value);
    }

    findReferrers(filterOrOptions, options) {
        return this.listReferrers(filterOrOptions, options).then((refs) => Array.from(refs));
    }

    get(key) {
        let contentObject = this.getContentObject();
        if (!isObject(contentObject)) {
            return null;
        }
        const chunks = key.split(/[.\/]/);
        for (const chunk of chunks) {
            if (!isObject(contentObject)) {
                return null;
            }
            contentObject = contentObject[chunk];
        }
        return contentObject;
    }

    getAncestor(depth = 1) {
        if (!this.host || depth < 1) {
            return null;
        }
        let relativePath = this.getPath().substring(this.host.getPath().length).replace(/^\/+|\/+$/g, '');
        relativePath = this.is('property') ? relativePath.split(/[/@]/g) : relativePath.split('/');
        relativePath = relativePath.slice(0, -1 * depth).join('/');
        if (relativePath.length === 0) {
            return null;
        }
        if ((this.host.is('page') || relativePath.is('asset'))) {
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

    getChild(path) {
        const contentObject = this.getContentObject();
        if (!isObject(contentObject)) {
            return null;
        }
        if (!path) {
            return this;
        }
        const firstChunk = path.split(/[\\/]g/)[0];
        if (!isObject(contentObject[firstChunk])) {
            return null;
        }
        const restOfChunks = path.substring(firstChunk.length).replace(/^[\/\\]+/, '');
        const nextNode = new Node(this.path + '/' + firstChunk, contentObject[firstChunk], this);
        if (!restOfChunks.length) {
            return nextNode;
        }
        return nextNode.getChild(restOfChunks);
    }

    getChildren() {
        if (this.is('property')) {
            return [];
        }
        const result = [];
        for (const key of Object.keys(this.getContentObject())) {
            const value = this.getContentObject()[key];
            if (isObject(value)) {
                result.push(new Node(this.path + '/' + key, value, this.host));
            }
        }
        return result;
    }

    getContentObject() {
        if (isObject(this.value['jcr:content'])) {
            return this.value['jcr:content'];
        }
        return isObject(this.value) ? this.value : this;
    }

    getName() {
        return this.path.includes('@') ? this.path.split('@').pop() : this.path.split('/').pop();
    }

    getNextSibling() {
        const parent = this.getParent();
        if (!parent) {
            return null;
        }
        const siblings = parent.getChildren();
        for (let i = 0; i < siblings.length - 1; i++) {
            if (siblings[i].getName() === this.getName()) {
                return siblings[i + 1];
            }
        }
        return null;
    }

    getPage() {
        if (this.is('page')) {
            return this;
        }
        return this.host && this.host.is('page') ? this.host : null;
    }

    getParent() {
        return this.getAncestor(1);
    }

    getPath() {
        return this.path;
    }

    getPrimaryType() {
        return isObject(this.value) ? this.value['jcr:primaryType'] : undefined;
    }

    getResourceType() {
        return this.getContentObject()['sling:resourceType'];
    }

    getTemplate() {
        return this.getContentObject()['cq:template'];
    }

    getTitle() {
        return this.getContentObject()['jcr:title'];
    }

    getValue(options = {}) {
        let result = this.value;
        if (isString(result)) {
            if (options.escapeHtml) {
                result = result.replace(/</g, '&lt;').replace(/>/g, '&gt;');
            }
            const highlight = isString(options.highlight) ?
                new RegExp(options.highlight, 'gi') :
                options.highlight;
            if (isRegExp(highlight)) {
                result = result.replace(options.highlight, match => `<mark>${match}</mark>`);
            }
            if (options.wrapIn) {
                if  (/^<\w/.test(options.wrapIn) && /><\/\w+>$/.test(options.wrapIn)) {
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

    isActivated() {
        return this.getContentObject()['cq:lastReplicationAction'] === 'Activate';
    }

    is(type) {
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

    listReferences(filterOrOptions, options) {
        const listingOptions = prepareListingOptions(filterOrOptions, options);
        return new Promise((resolve) => {
            referenceManager().addCallback(this.path, resolve, 'listReferences', listingOptions);
        });
    }

    listReferrers(filterOrOptions, options) {
        const listingOptions = prepareListingOptions(filterOrOptions, options);
        return new Promise((resolve) => {
            referenceManager().addCallback(this.path, resolve, 'listReferrers', listingOptions);
        });
    }

    set(key, value) {
        let contentObject = this.getContentObject();
        if (!isObject(contentObject) && !isString(key)) {
            return;
        }
        const chunks = key.split(/[.\/]/);
        for (let i = 0; i < chunks.length - 1; i++) {
            contentObject = contentObject[chunks[i]];
            if (!isObject(contentObject)) {
                return;
            }
        }
        contentObject[chunks.at(-1)] = value;
    }

    visit(...processors) {
        const visitingResult = traverse(this, this.host || this, ...processors);
        if (!isPromise(visitingResult)) {
            return visitingResult;
        }
        visitingPromises.push(visitingResult);
    }

    /* -------------------
       Static node methods
       ------------------- */

    static completeVisitors() {
        return Promise.all(visitingPromises);
    }

    static guessType(path, content) {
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

/* -----------------
   Traversal methods
   ----------------- */

function traverse(target, host, ...processors) {
    const matchingProcessors = getMatchingProcessors(target, processors);
    let result;
    for (const processor of matchingProcessors) {
        result = processor(target);
        if (result) {
            break;
        }
    }
    if (isBreakingResult(result) || !isObject(target.value)) {
        return result;
    }
    for (const entryKey of Object.keys(target.value)) {
        const entryValue = target.value[entryKey];
        if (Array.isArray(entryValue)) {
            const breakingResults = [];
            for (let i = 0; i < entryValue.length; i++) {
                const newResource = new Node(`${target.path}@${entryKey}[${i}]`, entryValue[i], host);
                const newResult = traverse(newResource, host, ...processors);
                isBreakingResult(newResult) && breakingResults.push(newResult);
            }
            if (breakingResults.length > 0) {
                return breakingResults;
            }
        } else if (isObject(entryValue)) {
            const newResource = new target.constructor(target.path + '/' + entryKey, entryValue, host);
            if (host && (newResource.is('page') || newResource.is('asset'))) {
                // We should not traverse pages/assets that sit inside /jcr:content of other pages/assets, or else we
                // may run into a loop or have duplicate results
                continue;
            }
            const newResult = traverse(newResource, host, ...processors);
            if (isBreakingResult(newResult)) {
                return newResult;
            }
        } else {
            const newResource = new Node(target.path + '@' + entryKey, entryValue, host);
            const newResult = traverse(newResource, host, ...processors);
            if (isBreakingResult(newResult)) {
                return newResult;
            }
        }
    }
}

function getMatchingProcessors(target, processors) {
    const processorsByName = processors.filter(isFunction).reduce((map, processor) => {
        map[getFunctionName(processor)] = processor;
        return map;
    }, {});
    let result;
    if (target.is('page')) {
        result = [processorsByName['page'], processorsByName['node'], processorsByName['resource'], processorsByName['anonymous']];
    } else if (target.is('asset')) {
        result = [processorsByName['asset'], processorsByName['node'], processorsByName['resource'], processorsByName['anonymous']];
    } else if (target.is('property')) {
        result = [processorsByName['property'], processorsByName['anonymous']];
    } else {
        result = [processorsByName['node'], processorsByName['resource'], processorsByName['anonymous']];
    }
    return result.filter(isFunction);
}

function isBreakingResult(value) {
    return value !== undefined;
}

/* ---------------
   Service methods
   --------------- */

function isPromise(value) {
    return value && isFunction(value.then);
}

function prepareListingOptions(filterOrOptions, options) {
    let result = options;
    if (isObject(filterOrOptions)) {
        result = filterOrOptions;
    }
    result = isObject(result) ? result : {};
    if (isFunction(filterOrOptions)) {
        result.filter = filterOrOptions;
    }
    if (!isNonNegativeNumber(result.maxDepth) && !isNonNegativeNumber(result.maxResults) && !result.filter) {
        result.maxDepth = DEFAULT_REFERENCE_DEPTH;
    }
    return result;
}