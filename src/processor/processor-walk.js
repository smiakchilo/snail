import * as net from '../net.js';
import { Processor } from './processor.js';
import { truncate } from '../utils.js';

export class WalkingProcessor extends Processor {
    async download(path) {
        const url = net.getResourceUrl(path) + '/_jcr_content.-1.json?nojcrcontent=true';
        const response = await net.fetch(url);
        if (!response) {
            throw new Error(`Error fetching content from ${path}: No response`);
        }
        if (response.status === 300) {
            const redirectOption = selectRedirectOption(await response.text());
            if (redirectOption) {
                return this.download(redirectOption);
            }
        }
        if (!response.ok) {
            throw new Error(`Error fetching from ${path}: Response status ${response.status}`);
        }

        const text = (await response.text()).trim();
        if (!text) {
            throw new Error(`Error fetching from ${path}: Blank response`);
        }

        try {
            return JSON.parse(text);
        } catch (e) {
            throw new Error(`Error parsing ${path}: Unexpected response text: ${truncate(text, 300)}`);
        }
    }
}

function selectRedirectOption(text) {
    let options;
    try {
        options = JSON.parse(text);
    } catch (e) {
        return null;
    }
    if (!Array.isArray(options)) {
        return null;
    }
    options.sort((a, b) => {
        const aMatch = /\.(\d+)\.json$/.exec(a);
        const aSelector = aMatch ? parseInt(aMatch[1]) : 0;
        const bMatch = /\.(\d+)\.json$/.exec(b);
        const bSelector = bMatch ? parseInt(bMatch[1]) : 0;
        return aSelector - bSelector;
    });
    return options[options.length - 1];
}
