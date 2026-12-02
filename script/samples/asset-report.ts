import { autorun, log } from '../../src/api.ts';
import { DAM_ROOT, type ProjectNode } from './_setup.ts';

/*
   DAM report: every asset under the folder with its format, size, pixel dimensions, title and replication state.
   Oversized images are marked. CSV, for a spreadsheet.

   Shows: the `asset()` processor (called for every dam:Asset; `page()` is never called under /content/dam),
   reading asset metadata with `get('metadata/...')`, `isActivated`, numbers in a report.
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
    path: DAM_ROOT,
    format: 'csv'

});

/* -------
   Scripts
   ------- */

const LARGE_IMAGE_BYTES = 1024 * 1024;

let totalBytes = 0;

export function before(): void {
    log.table('Asset', 'Format', 'Kilobytes', 'Width', 'Height', 'Title', 'Activated', 'Note');
}

export function asset(src: ProjectNode): boolean {
    // An asset's metadata lives in jcr:content/metadata; get() starts at jcr:content
    const format = String(src.get('metadata/dc:format') ?? '');
    const bytes = Number(src.get('metadata/dam:size') ?? 0);
    totalBytes += bytes;

    log.cell('Asset', src.getPath());
    log.cell('Format', format);
    log.cell('Kilobytes', (bytes / 1024).toFixed(1));
    log.cell('Width', String(src.get('metadata/tiff:ImageWidth') ?? ''));
    log.cell('Height', String(src.get('metadata/tiff:ImageLength') ?? ''));
    log.cell('Title', String(src.get('metadata/dc:title') ?? ''));
    log.cell('Activated', src.isActivated() ? 'yes' : 'no');
    log.cell('Note', format.startsWith('image/') && bytes > LARGE_IMAGE_BYTES ? 'large image' : '');
    return true;
}

export function after(): void {
    log.info(`Total size: ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
}
