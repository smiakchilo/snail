import { autorun, log, type Node } from '../../src/api.ts';
import { COMPONENTS, SITE_ROOT, type ProjectNode } from './_setup.ts';

/*
   Accessibility check: image components that have no alternative text and are not marked as decorative.
   One CSV row per image, ready for a spreadsheet or a ticket.

   Shows: a typed script (`ProjectNode` from _setup.ts), `findNodes` by resource type, reading properties with `get`,
   CSV format with `log.table`, one complete row per finding.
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

export function before(): void {
    // A CSV header is written with the first row: declare all columns before it
    log.table('Page', 'Component', 'Image', 'Live');
}

export function page(src: ProjectNode): boolean {
    const images = src.findNodes((n) => n.getResourceType() === COMPONENTS.image && !hasAlternativeText(n));
    for (const image of images) {
        // The first label of the row ('Page') starts a new row each time it is written
        log.cell('Page', src.getPath());
        log.cell('Component', image.getPath());
        log.cell('Image', String(image.get('fileReference') ?? '(none)'));
        log.cell('Live', src.isPublished() ? 'yes' : 'no');
    }
    return true;
}

function hasAlternativeText(image: Node): boolean {
    // `get` returns raw JSON values: booleans may be stored as strings, so compare as text. With altValueFromDAM the
    // text comes from the asset's metadata, which this check does not open
    if (String(image.get('isDecorative')) === 'true' || String(image.get('altValueFromDAM')) === 'true') {
        return true;
    }
    const alt = image.get('alt');
    return typeof alt === 'string' && alt.trim().length > 0;
}
