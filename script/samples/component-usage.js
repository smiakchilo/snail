import { autorun, log } from '../../src/api.ts';
import { SITE_ROOT } from './_setup.ts';

/*
   Which components does the site use, and how often?
   Counts every `sling:resourceType` on every page, then prints one sorted row per resource type.

   Shows: aggregating in module-level variables, `before()`/`after()` hooks, `log.title`, `findNodes`,
   HTML report (the default format).
*/

/* -------
   Autorun
   ------- */

// Do not remove this section. This is used to run the script directly from the command line or from an IDE

autorun(import.meta.url);

/* --------
   Settings
   -------- */

// Do not remove this section. Add custom settings for this particular script inside curly braces.
// You will at least need "env" (an environment from _setup.ts) and "path" (the search path)

export const settings = (await import('./_setup.ts')).settings({

    env: 'local',
    path: SITE_ROOT

});

/* -------
   Scripts
   ------- */

const usage = new Map(); // resource type -> { count, pages: Set }
let pageCount = 0;

export function before() {
    log.title('Component usage under ' + SITE_ROOT);
}

// page() searches the page itself with findNodes, so it returns a value: any result other than `undefined` stops
// the framework from walking the page's nodes and properties afterwards, which this script does not need
export function page(src) {
    pageCount++;
    for (const n of src.findNodes((n) => !!n.getResourceType())) {
        const type = n.getResourceType();
        const entry = usage.get(type) ?? { count: 0, pages: new Set() };
        entry.count++;
        entry.pages.add(src.getPath());
        usage.set(type, entry);
    }
    return true;
}

export function after() {
    log.info(`${pageCount} pages, ${usage.size} resource types`);
    [...usage.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .forEach(([type, entry]) => {
            log.cell('Resource type', type);
            // HTML renders 0 as an empty cell, so pass numbers as strings
            log.cell('Instances', String(entry.count));
            log.cell('Pages', String(entry.pages.size));
        });
}
