import * as net from '../net.ts';
import { ItemNotFoundError, Processor } from './processor.ts';
import { isString, truncate } from '../utils.ts';

export class WalkingProcessor extends Processor {
    override async download(path: string): Promise<unknown> {
        const url = net.getResourceUrl(path) + '/_jcr_content.-1.json';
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
        if (response.status === 404) {
            throw new ItemNotFoundError(path);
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
        } catch {
            throw new Error(`Error parsing ${path}: Unexpected response text: ${truncate(text, 300)}`);
        }
    }
}

function selectRedirectOption(text: string): string | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed)) {
        return null;
    }
    const options: string[] = parsed.filter(isString);
    options.sort((a, b) => {
        const aMatch = /\.(\d+)\.json$/.exec(a);
        const aSelector = aMatch ? parseInt(aMatch[1] as string) : 0;
        const bMatch = /\.(\d+)\.json$/.exec(b);
        const bSelector = bMatch ? parseInt(bMatch[1] as string) : 0;
        return aSelector - bSelector;
    });
    return options[options.length - 1] ?? null;
}
