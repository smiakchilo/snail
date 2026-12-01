import { Lister, isAssetRoot } from './lister.ts';
import * as log from '../log/log.ts';
import { fetch } from '../net.ts';
import { isObject, isString, trimUrl } from '../utils.ts';

export class CrxLister extends Lister {
    override async prepareList(path: string): Promise<string[]> {
        const effectivePath = this.effectivePath(path);
        return log.withSpinner(
            async () => await prepareListInternal(trimUrl(this.settings.url), effectivePath),
            'Preparing content list',
        );
    }
}

async function prepareListInternal(server: string, path: string): Promise<string[]> {
    const statement = `SELECT * FROM [${getType(path)}] AS e WHERE ISDESCENDANTNODE(e, '${path}')`;
    const url = `${server}/crx/de/query.jsp?type=JCR-SQL2&stmt=${encodeURIComponent(statement)}&showResults=true`;
    const response = await fetch(url);
    if (!response) {
        throw new Error(`No response from ${url}`);
    }
    if (!response.ok) {
        throw new Error(`Error fetching from ${url}: Response status ${response.status}`);
    }
    const json: unknown = await response.json();
    if (
        !isObject(json) ||
        json['success'] === false ||
        json['error'] ||
        json['_error'] ||
        !Array.isArray(json['results'])
    ) {
        throw new Error(`Error listing ${path}: Unexpected query response`);
    }
    const results: string[] = [];
    for (const result of json['results']) {
        if (!isObject(result) || !isString(result['path']) || !result['path'].startsWith('/')) {
            throw new Error(`Error listing ${path}: Invalid result path`);
        }
        results.push(result['path']);
    }
    if (!results.length) {
        results.push(path);
    }
    return results.sort((a, b) => a.localeCompare(b));
}

function getType(path: string): string {
    return isAssetRoot(path) ? 'dam:Asset' : 'cq:Page';
}
