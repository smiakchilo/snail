import { Lister, isAssetRoot } from './lister.ts';
import * as log from '../log/log.ts';
import { fetch } from '../net.ts';
import { Timer } from '../time.ts';
import { errorMessage, isObject, isString, trimUrl } from '../utils.ts';

const PAGE_SIZE = 1000;

export class QueryBuilderLister extends Lister {
    override async prepareList(path: string): Promise<string[]> {
        const effectivePath = this.effectivePath(path);
        const server = trimUrl(this.settings.url);
        const timer = new Timer();
        return log.withSpinner(
            async () => await prepareListInternal(server, effectivePath),
            'Preparing content list',
            timer,
        );
    }
}

async function prepareListInternal(server: string, path: string): Promise<string[]> {
    const results = new Set<string>();
    for (let offset = 0; ;) {
        const { paths, more } = await fetchPage(server, path, offset);
        paths.forEach((hit) => results.add(hit));
        if (!more) {
            break;
        }
        if (!paths.length) {
            throw new Error(`Error listing ${path}: QueryBuilder reported more results but returned an empty page`);
        }
        offset += paths.length;
    }
    // As with the other listers, the root is not a hit of a subtree query; an empty result lists the root itself
    if (!results.size) {
        results.add(path);
    }
    return [...results].sort((a, b) => a.localeCompare(b));
}

async function fetchPage(server: string, path: string, offset: number): Promise<{ paths: string[]; more: boolean }> {
    const query = new URLSearchParams({
        path,
        type: isAssetRoot(path) ? 'dam:Asset' : 'cq:Page',
        orderby: 'path',
        'p.hits': 'selective',
        'p.properties': 'jcr:path',
        'p.guessTotal': 'true',
        'p.limit': String(PAGE_SIZE),
        'p.offset': String(offset),
    });
    const url = `${server}/bin/querybuilder.json?${query}`;
    const response = await fetch(url);
    if (!response) {
        throw new Error(`No response from ${url}`);
    }
    if (!response.ok) {
        throw new Error(`Error fetching from ${url}: Response status ${response.status}`);
    }
    let json: unknown;
    try {
        json = await response.json();
    } catch (e) {
        throw new Error(`Error listing ${path}: Invalid QueryBuilder response (${errorMessage(e)})`);
    }
    if (
        !isObject(json) ||
        json['success'] === false ||
        json['error'] ||
        json['_error'] ||
        !Array.isArray(json['hits'])
    ) {
        throw new Error(`Error listing ${path}: Unexpected QueryBuilder response`);
    }
    const paths: string[] = [];
    for (const hit of json['hits']) {
        const hitPath = isObject(hit) ? (hit['jcr:path'] ?? hit['path']) : undefined;
        if (!isString(hitPath) || !hitPath.startsWith('/')) {
            throw new Error(`Error listing ${path}: Invalid QueryBuilder hit path`);
        }
        paths.push(hitPath);
    }
    return { paths, more: json['more'] === true };
}
