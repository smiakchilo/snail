import { autorun, log } from '../../src/api.ts';
import { SITE_ROOT } from './_setup.ts';

/*
   Full-text search over every property of every page.
   Finds placeholder text left on pages and shows each matching property with the match highlighted.

   Shows: `findProperties`, `containsText` with a RegExp, `getValue({ escapeHtml, highlight })`,
   one report row per page with several stacked values.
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

// Case-insensitive text to look for. Prefer a plain string or a RegExp without the `g` flag: a global RegExp
// remembers its last position and would skip matches when reused
const PHRASE = 'lorem ipsum';
const SEARCH = new RegExp(PHRASE, 'i');

export function page(src) {
    const matches = src.findProperties((p) => p.containsText(SEARCH));
    if (matches.length === 0) {
        return true;
    }
    // One row per page: the first label ('Page') starts a row, repeated labels stack values inside it
    log.cell('Page', src.getPath());
    for (const p of matches) {
        log.cell('Property', p.getPath());
        // Report cells are HTML: escape the value, then mark every match (a string highlight is case-insensitive).
        // Avoid highlighting inside URLs: the report turns URLs into links, which breaks the marks
        log.cell('Value', p.getValue({ escapeHtml: true, highlight: PHRASE, wrapIn: 'code' }));
    }
    return true;
}
