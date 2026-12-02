import { autorun, log } from '../../src/api.ts';
import { DAM_ROOT, SITE_ROOT, type ProjectNode } from './_setup.ts';

/*
   Offline analysis: counts pages per template and assets per format using only the content that earlier runs saved
   in the local cache. No listing, no downloads, no sign-in (unless the script itself calls fetch). Run any other
   sample over the same paths first to fill the cache.

   Shows: `cacheOnly` (several roots allowed; `path: 'cache:/content/...'` does the same for a single root),
   `excludePath` with exact paths and globs, `page()` and `asset()` in one script.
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
    path: [SITE_ROOT, DAM_ROOT],
    cacheOnly: true,
    // Items to skip: an exact path, or a glob ('/**' at the end also skips the folder or page itself)
    excludePath: ['**/sandbox/**', `${SITE_ROOT}/test/**`]

});

/* -------
   Scripts
   ------- */

const templates = new Map<string, number>();
const formats = new Map<string, number>();

export function page(src: ProjectNode): boolean {
    increment(templates, src.getTemplate() ?? '(no template)');
    return true;
}

export function asset(src: ProjectNode): boolean {
    increment(formats, String(src.get('metadata/dc:format') ?? '(unknown)'));
    return true;
}

export function after(): void {
    report('Template', templates);
    report('Format', formats);
}

function increment(counter: Map<string, number>, key: string): void {
    counter.set(key, (counter.get(key) ?? 0) + 1);
}

function report(label: string, counter: Map<string, number>): void {
    // A log.info line closes the current table, so each report() call produces a table of its own
    log.info(`${label}s: ${counter.size}`);
    for (const [key, count] of [...counter].sort((a, b) => b[1] - a[1])) {
        log.cell(label, key);
        log.cell('Items', String(count));
    }
}
