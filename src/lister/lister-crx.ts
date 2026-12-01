import { Lister } from './lister.ts';
import * as log from '../log/log.ts';
import { fetch } from '../net.ts';
import { errorMessage, isObject, isString, trimUrl } from '../utils.ts';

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
        log.error('No response from', url);
        return [];
    }
    if (!response.ok) {
        log.error('Error fetching from ' + url + ':', response.status);
        return [];
    }
    try {
        const json = await response.json();
        if (!isObject(json) || !Array.isArray(json['results'])) {
            return [];
        }
        const results = json['results']
            .map((result: unknown) => (isObject(result) ? result['path'] : undefined))
            .filter(isString);
        if (!results.length) {
            results.push(path);
        }
        return results.sort((a, b) => a.localeCompare(b));
    } catch (e) {
        log.error('Error parsing response from ' + url + ':', errorMessage(e));
        return [];
    }
}

function getType(path: string): string {
    if (path.startsWith('/content/dam')) {
        return 'dam:Asset';
    }
    return 'cq:Page';
}
