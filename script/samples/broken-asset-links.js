import { autorun, fetch, log } from '../../src/api.ts';
import { SITE_ROOT } from './_setup.ts';

/*
   Broken asset links: collects every DAM path used on the pages (image references, links, paths inside rich
   text), then checks once per asset that it still exists in AEM.

   Shows: extracting values with a RegExp from all properties, collecting across pages, `fetch` (GET only, with
   the session of the run) in `after()`, reading the HTTP status, footnotes listing where a broken asset is used.
   Snail CLI is read-only: never send anything other than GET requests from a script.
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

const usages = new Map(); // DAM path -> Set of properties using it

export function page(src) {
    for (const prop of src.findProperties((p) => p.containsText('/content/dam/'))) {
        // matchAll on a literal creates a fresh RegExp each time, so the `g` flag is safe here
        for (const [damPath] of String(prop.getValue()).matchAll(/\/content\/dam\/[^"'\s<>?#]+/g)) {
            const used = usages.get(damPath) ?? new Set();
            used.add(prop.getPath());
            usages.set(damPath, used);
        }
    }
    return true;
}

export async function after(settings) {
    log.info(`Checking ${usages.size} distinct assets`);
    // Sequential on purpose: one request at a time is gentle with the server. Parallelise with care
    for (const [damPath, used] of usages) {
        // The asset's own JSON is small and exists exactly when the asset does
        const url = new URL(encodeURI(damPath) + '.json', settings.url).href;
        const response = await fetch(url);
        await response?.body?.cancel();
        const status = response ? response.status : 'unreachable';
        if (status === 200) {
            continue;
        }
        log.cell('Asset', damPath);
        log.cell('Status', String(status));
        log.cell('Used in', `${used.size} properties`);
        log.footnote('where', [...used].join('\n'));
    }
}
