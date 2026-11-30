import { Lister } from './lister.js';
import * as log from '../log/log.js';
import { fetch } from '../net.js';

export class CrxLister extends Lister {
    async prepareList(path) {
        let effectivePath = path || this.settings.path;
        if (Array.isArray(effectivePath)) {
            effectivePath = effectivePath[0];
        }
        return log.withSpinner(
            async () => await prepareListInternal(this.settings.url, effectivePath),
            'Preparing content list');
    }
}

async function prepareListInternal(server, path) {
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
        if (!Array.isArray(json['results'])) {
            return [];
        }
        const results = json['results'].map((result) => result.path);
        if (!results.length) {
            results.push(path);
        }
        return results.sort((a,b) => a.localeCompare(b));
    } catch (e) {
        log.error('Error parsing response from ' + url + ':', e.message || e);
        return [];
    }
}

function getType(path) {
    if (path.startsWith('/content/dam')) {
        return 'dam:Asset';
    }
    return 'cq:Page';
}
