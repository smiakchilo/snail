import * as net from '../net.js';
import { Processor } from './processor.js';
import { isObject } from '../utils.js';

export class CrxWalkingProcessor extends Processor {
    async download(path) {
        const url = this.settings.url + '/crx/server/crx.default/jcr%3aroot' + path + '/jcr%3Acontent.-1.json';
        const response = await net.fetch(url);
        if (!response) {
            throw new Error(`Error fetching content from ${path}: No response`);
        }
        if (!response.ok) {
            throw new Error(`Error fetching from ${path}: Response status ${response.status}`);
        }
        try {
            const json = await response.json();
            sanitize(json);
            return json;
        } catch (e) {
            throw new Error(`Error parsing ${path}`);
        }
    }
}

function sanitize(json) {
    if (!isObject(json)) {
        return;
    }
    const keysToRemove = Object.keys(json)
        .filter((key) => key.startsWith(':') || ['jcr:mixinTypes', 'jcr:predecessors'].some((prefix) => key === prefix));
    keysToRemove.forEach((key) => delete json[key]);
    Object.values(json).forEach((value) => sanitize(value));
}