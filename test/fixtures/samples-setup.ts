import { Node } from '../../src/api.ts';
import type { Settings } from '../../src/api.ts';

/*
   Pristine copy of the WKND `script/samples/_setup.ts`, used by test/samples.test.ts. The test copies the sample
   scripts next to this file (renamed `_setup.ts`) into a temporary folder two levels below the repository root, so
   the samples keep working however the real `_setup.ts` has been edited for a site. Keep it in sync with the
   shipped file when the shipped one changes in a way the samples depend on.
*/

const ENVIRONMENTS: Record<string, Partial<Settings>> = {
    local: {
        url: 'http://localhost:4502',
        auth: 'admin:admin',
    },
};

const COMMON: Partial<Settings> = {
    maxParallel: 10,
    cacheResourceList: '1d',
    cacheResourceContent: '1d',
};

export const SITE_ROOT = '/content/wknd/us/en';
export const DAM_ROOT = '/content/dam/wknd';

export const COMPONENTS = {
    button: 'wknd/components/button',
    byline: 'wknd/components/byline',
    carousel: 'wknd/components/carousel',
    container: 'wknd/components/container',
    image: 'wknd/components/image',
    page: 'wknd/components/page',
    teaser: 'wknd/components/teaser',
    text: 'wknd/components/text',
    title: 'wknd/components/title',
} as const;

export class ProjectNode extends Node {
    getPublishUrl(): string {
        if (!this.is('page')) {
            return '';
        }
        return 'https://wknd.site' + this.path.replace(/^\/content\/wknd/, '') + '.html';
    }

    isTest(): boolean {
        return ['/test/', '/sandbox/'].some((p) => this.path.includes(p));
    }

    override isPublished(): boolean {
        return super.isPublished() && !this.isTest();
    }
}

export function settings(options: Partial<Settings> & { env?: string } = {}): Settings {
    const { env = Object.keys(ENVIRONMENTS)[0], ...rest } = options;
    if (!env || !Object.hasOwn(ENVIRONMENTS, env)) {
        throw new Error(`Unknown environment "${env}"`);
    }
    return { model: ProjectNode, ...COMMON, ...ENVIRONMENTS[env], ...rest } as Settings;
}
