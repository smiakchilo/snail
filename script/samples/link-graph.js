import { autorun, log } from '../../src/api.ts';
import { SITE_ROOT } from './_setup.ts';

/*
   The site's link graph: for every page, which pages link to it (with the chain of links that leads there) and
   how many pages it links to. Pages that nothing links to ("orphans") are marked.

   Shows: the reference graph (`settings.references`, `findReferrers`, `findReferences`, `obtainedVia`),
   `async` processors, `log.footnote` for an expandable note on a cell.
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
    path: SITE_ROOT,
    // Build the graph from the first page on. Only pages scanned in this run are known to the graph, and a link is
    // any '/content/...' string in any property
    references: true

});

/* -------
   Scripts
   ------- */

export async function page(src) {
    // The graph is complete only after the scan: these promises settle then, so rows appear after all pages
    const [referrers, references] = await Promise.all([
        // Pages linking here, directly or through up to 2 intermediate pages, live pages only
        src.findReferrers((r) => r.isPublished(), { maxDepth: 3, maxResults: 5 }),
        // Pages this page links to directly
        src.findReferences({ maxDepth: 1 }),
    ]);

    log.cell('Page', src.getPath());
    log.cell('Links to', String(references.length));
    if (referrers.length === 0) {
        log.cell('Linked from', 'orphan: no live page links here');
        return;
    }
    for (const r of referrers) {
        log.cell('Linked from', r.getPath());
        // obtainedVia lists the hops ("<path> <property>") from the referrer to this page
        log.footnote('route', r.obtainedVia.join('\n&darr;\n'));
    }
}
