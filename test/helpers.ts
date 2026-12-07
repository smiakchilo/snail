import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SRC_DIR = process.env['SNAIL_TEST_SRC']
    ? resolve(process.env['SNAIL_TEST_SRC'])
    : resolve(import.meta.dirname, '..', 'src');

/**
 * File URL of a core module given without extension, e.g. `log/log`. Prefers `.ts`, falls back to `.js`
 */
export function srcUrl(module: string): string {
    for (const ext of ['.ts', '.js']) {
        const file = join(SRC_DIR, module + ext);
        if (existsSync(file)) {
            return pathToFileURL(file).href;
        }
    }
    throw new Error(`Core module not found: ${module}`);
}

/**
 * Dynamically imports a core module; callers supply the module type (`typeof import('../src/x.ts')`)
 */
export function load<T>(module: string): Promise<T> {
    return import(srcUrl(module)) as Promise<T>;
}

/**
 * Pins the file cache driver, for tests that seed or inspect content.json files; call it before the first cache access
 */
export async function useFileCache(): Promise<void> {
    const { selectCacheDriver } = await load<typeof import('../src/cache/cache.ts')>('cache/cache');
    selectCacheDriver('file');
}

export interface Workspace {
    dir: string;
    /**
     * Writes `<dir>/cache/<host>/<aem path>/content.json`
     */
    putContent(host: string, aemPath: string, json: unknown): void;
    /**
     * Writes a user script module and returns its file URL
     */
    writeScript(fileName: string, source: string): string;
}

export function createWorkspace(): Workspace {
    const dir = mkdtempSync(join(tmpdir(), 'snail-test-'));
    return {
        dir,
        putContent(host, aemPath, json) {
            const target = join(dir, 'cache', host, aemPath);
            mkdirSync(target, { recursive: true });
            writeFileSync(join(target, 'content.json'), JSON.stringify(json));
        },
        writeScript(fileName, source) {
            const file = join(dir, fileName);
            writeFileSync(file, source);
            return pathToFileURL(file).href;
        },
    };
}

/**
 * Table ids in HTML reports are random; make reports comparable
 */
export function normalizeHtml(html: string): string {
    return html.replace(/table#\w{10}/g, 'table#ID').replace(/id="\w{10}"/g, 'id="ID"');
}

export const FIXTURE_HOST = 'fixture.local';

/**
 * The name of a server's folder in the cache: its host, with the port after an underscore
 */
export function cacheHost(url: string): string {
    return new URL(url).host.replace(':', '_');
}

/**
 * Seeds the offline content cache used by the `test/fixtures/scan-*` scripts
 */
export function seedFixtureCache(ws: Workspace): void {
    for (const [path, json] of FIXTURE_ITEMS) {
        ws.putContent(FIXTURE_HOST, path.slice(1), json);
    }
}

/**
 * The same items as seedFixtureCache, stored in the db driver's database
 */
export async function seedFixtureDb(ws: Workspace, driver: 'db' | 'db-gzip' = 'db-gzip'): Promise<void> {
    const { SqliteCache } = await load<typeof import('../src/cache/sqlite-cache.ts')>('cache/sqlite-cache');
    const cache = new SqliteCache(ws.dir, 'http://' + FIXTURE_HOST, driver === 'db-gzip');
    for (const [path, json] of FIXTURE_ITEMS) {
        cache.writeItem(path, json);
    }
    cache.close();
}

const FIXTURE_ITEMS: Array<[string, unknown]> = [
    [
        '/content/test/home',
        {
            'jcr:primaryType': 'cq:PageContent',
            root: { 'sling:resourceType': 'x/teaser', link: '/content/test/about' },
        },
    ],
    [
        '/content/test/about',
        {
            'jcr:primaryType': 'cq:PageContent',
            root: { 'sling:resourceType': 'x/teaser' },
        },
    ],
];

/**
 * What the `scan-*` scripts report for the seeded cache, whatever the script language
 */
export const FIXTURE_REPORT = [
    'Page,Teasers,Referenced',
    '/content/test/about,1,',
    '/content/test/home,1,/content/test/about',
];

/**
 * Runs a user script through the runner pipeline against the offline cache and returns the sorted CSV lines
 */
export async function runCacheScan(scriptUrl: string, driver: 'file' | 'db' | 'db-gzip' = 'file'): Promise<string[]> {
    const log = await load<typeof import('../src/log/log.ts')>('log/log');
    const { readUserData } = await load<typeof import('../src/user.ts')>('user');
    const { CacheProcessor } =
        await load<typeof import('../src/processor/processor-cache.ts')>('processor/processor-cache');
    (await load<typeof import('../src/cache/cache.ts')>('cache/cache')).selectCacheDriver(driver);
    const user = await readUserData(scriptUrl);
    if (!user) {
        throw new Error(`Script was not loaded: ${scriptUrl}`);
    }
    log.format('csv');
    await new CacheProcessor().process(
        { '/content/test': [] },
        user.before,
        user.asset,
        user.page,
        user.node,
        user.resource,
        user.property,
        user.after,
    );
    const [file] = await log.finalize();
    return readFileSync(file as string, 'utf8')
        .split('\n')
        .sort();
}
