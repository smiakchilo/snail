import { autorun, log } from '../../src/api.ts';
import { SITE_ROOT } from './_setup.ts';

/*
   Inventory of pages: title, template, last modification and publication state, as a CSV table for a spreadsheet,
   followed by a list of pages that are not live.

   Shows: page metadata readers (`getTitle`, `getTemplate`, `get`, `isActivated`), the built-in `isRedirected` and
   `isPublished` (extended with the project's `isTest` in _setup.ts), the project's `getPublishUrl`, `log.table` for
   a fixed column order, CSV format, `log.info` lines after the table.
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
    format: 'csv'

});

/* -------
   Scripts
   ------- */

const notLive = [];

export function before() {
    // CSV writes its header with the first row: declare every column up front
    log.table('Page', 'Title', 'Template', 'Last modified', 'State', 'Public link');
}

export function page(src) {
    const state = getState(src);
    log.cell('Page', src.getPath());
    log.cell('Title', src.getTitle() ?? '');
    log.cell('Template', src.getTemplate() ?? '');
    // Any property of jcr:content can be read with get(); nested ones with 'child/property'
    log.cell('Last modified', String(src.get('cq:lastModified') ?? ''));
    log.cell('State', state);
    log.cell('Public link', state === 'live' ? src.getPublishUrl() : '');
    if (state !== 'live') {
        notLive.push(`${src.getPath()} (${state})`);
    }
    return true;
}

export function after() {
    log.info(`Pages that are not live: ${notLive.length}`);
    notLive.forEach((line) => log.info(line));
}

function getState(src) {
    if (src.isPublished()) {
        return 'live';
    }
    if (src.isRedirected()) {
        return 'redirect';
    }
    if (src.isTest()) {
        return 'test content';
    }
    // cq:lastReplicationAction is 'Activate', 'Deactivate' or missing (never published)
    return src.get('cq:lastReplicationAction') === 'Deactivate' ? 'unpublished' : 'never published';
}
