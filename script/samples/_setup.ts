import { Node } from '../../src/api.ts';
import type { Settings } from '../../src/api.ts';

/*
   The one setup file of this folder: every script here imports its site constants and calls `settings()` from it.
   Edit sections 1 and 2 for your own site; section 3 (the node model) is where the site's own rules go.
   The defaults describe a local AEM SDK author with the WKND demo site (https://github.com/adobe/aem-guides-wknd).
   Do not commit real credentials: see "Credentials" in script/AGENTS.md.
*/

/* -------------------------------------
   1. Connection: environments, defaults
   ------------------------------------- */

// A script picks one with `env: '<name>'`; without `env` the first one is used
export const ENVIRONMENTS: Record<string, Partial<Settings>> = {
    // Local AEM SDK author with the default credentials
    local: {
        url: 'http://localhost:4502',
        auth: 'admin:admin',
    },
    // AEM as a Cloud Service: without `auth`, a browser window opens for single sign-on
    // "cloud.dev": {
    //     url: 'https://author-p00000-e000000.adobeaemcloud.com',
    //     cacheResourceList: '1d',
    //     cacheResourceContent: '7d',
    //     crxBase: '/bin/browser.html', // use Composum Nodes for the HTML report's crx links
    // },
};

// Settings shared by every environment (a script's own options override them)
const COMMON: Partial<Settings> = {
    maxParallel: 10,
    // Keep downloaded lists and content for a day: re-runs are fast and do not load the server
    cacheResourceList: '1d',
    cacheResourceContent: '1d',
    // proxy: 'http://proxy.example.com:8080',
    // storagePath: 'D:\\snail-cache',
    // cacheDriver: 'db-gzip', // 'file' is easier to inspect, 'db' is faster, 'db-gzip' is reasonably fast and smallest
};

/* ------------
   2. Site data
   ------------ */

// Search roots. You will most probably use them in scripts
export const SITE_ROOT = '/content/wknd';
export const DAM_ROOT = '/content/dam/wknd';

// Resource types of the site's components. You might not need them all unless want to scan every component type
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

/* -------------
   3. Node model
   ------------- */

/**
 * The class of every node the scripts receive (`settings.model`). Methods added here are available on the page or
 * asset passed to `page()`/`asset()` and on every node derived from it: `find*` results, children, parents,
 * property nodes and reference results. In TypeScript those are typed `Node`, so cast them: `n as ProjectNode`.
 * Keep the methods safe to call on any node, property nodes included.
 *
 * `Node` already provides `isActivated()`, `isRedirected()` and `isPublished()`. Override them here when the site
 * differs, for example `isRedirected()` for redirects kept in other properties
 */
export class ProjectNode extends Node {
    /** The public URL of a page, or `''` for anything else */
    getPublishUrl(): string {
        if (!this.is('page')) {
            return '';
        }
        return 'https://wknd.site' + this.path.replace(/^\/content\/wknd/, '') + '.html';
    }

    /** Pages under these paths are test content and do not count as live pages */
    isTest(): boolean {
        return ['/test/', '/sandbox/'].some((p) => this.path.includes(p));
    }

    override isPublished(): boolean {
        return super.isPublished() && !this.isTest();
    }
}

/* ---------------------------
   4. Settings (do not modify)
   --------------------------- */

/**
 * Builds a script's settings: `model` and `COMMON` ← the selected environment ← `options`
 */
export function settings(options: Partial<Settings> & { env?: string } = {}): Settings {
    const { env = Object.keys(ENVIRONMENTS)[0], ...rest } = options;
    if (!env || !Object.hasOwn(ENVIRONMENTS, env)) {
        throw new Error(`Unknown environment "${env}". Known: ${Object.keys(ENVIRONMENTS).join(', ')} (see _setup.ts)`);
    }
    return { model: ProjectNode, ...COMMON, ...ENVIRONMENTS[env], ...rest } as Settings;
}
