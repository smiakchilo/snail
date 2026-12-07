import './io-threads.ts';
import { createRequire } from 'module';
import open from 'open';
import * as os from 'os';
import * as path from 'path';
import { contentCache, selectCacheDriver } from './cache/cache.ts';
import { CrxLister } from './lister/lister-crx.ts';
import { WalkingLister } from './lister/lister-walk.ts';
import { Lister } from './lister/lister.ts';
import { parseArguments } from './cli.ts';
import * as log from './log/log.ts';
import * as net from './net.ts';
import { CacheProcessor } from './processor/processor-cache.ts';
import { CrxWalkingProcessor } from './processor/processor-crx.ts';
import { WalkingProcessor } from './processor/processor-walk.ts';
import { Processor } from './processor/processor.ts';
import type { Listing } from './types.ts';
import { readUserData, validateSettings } from './user.ts';
import { errorMessage, isString } from './utils.ts';

class LazyLister extends Lister {
    override async prepareList(path: string): Promise<string[]> {
        const capabilities = await net.ensureCapabilities();
        const lister = this.settings.sourcing !== 'walk' && capabilities.crxde ? new CrxLister() : new WalkingLister();
        return lister.prepareList(path);
    }
}

class LazyProcessor extends Processor {
    override async download(path: string): Promise<unknown> {
        const capabilities = await net.ensureCapabilities();
        const processor =
            this.settings.sourcing !== 'walk' && capabilities.crxde
                ? new CrxWalkingProcessor()
                : new WalkingProcessor();
        return processor.download(path);
    }
}

(async function app(script?: string): Promise<void> {
    const cli = parseArguments(process.argv.slice(2));
    if (cli.unknown.length > 0) {
        log.error(
            `Unknown option(s): ${cli.unknown.join(', ')}. Supported options: --no-open, --cache=db-gzip, --cache=db, --cache=file`,
        );
        process.exitCode = 1;
        return;
    }
    const userData = await readUserData(script || cli.script);
    if (!userData) {
        process.exitCode = 1;
        return;
    }
    const problems = validateSettings(userData.settings);
    if (problems.length > 0) {
        log.error(`The settings of the user script are invalid:\n- ${problems.join('\n- ')}`);
        process.exitCode = 1;
        return;
    }
    selectCacheDriver(cli.cache ?? 'db-gzip');
    const poolSize = Number(process.env['UV_THREADPOOL_SIZE']) || 4;
    const requestedDisk = userData.settings.maxParallelDisk;
    if (requestedDisk !== undefined && requestedDisk > poolSize) {
        log.warn(
            `maxParallelDisk (${requestedDisk}) is larger than the I/O thread pool (${poolSize}); ` +
                'reads do not get faster. Set the UV_THREADPOOL_SIZE environment variable to raise the pool',
        );
    }

    if (userData.settings.format === 'csv') {
        log.format('csv');
    }

    const cache = contentCache();
    const pkg = createRequire(import.meta.url)('../package.json') as { description: string; version: string };
    log.debug(`<span style="background:green">${' '.repeat(4)}</span>`, `${pkg.description} v.${pkg.version}`);
    log.debug(
        '<span style="background:green;color:black;font-weight:bold"> @ï </span>',
        `Content cache: ${cache.driver}, ${cache.location}`,
    );
    log.debug(
        `<span style="background:green">${' '.repeat(4)}</span>`,
        'Log directory is ' + path.join(os.tmpdir(), 'snail') + '\n',
    );

    const scanPath = userData.settings.path;
    const offline = userData.settings.cacheOnly === true || (isString(scanPath) && scanPath.startsWith('cache:'));

    if (!offline && (userData.settings.cacheResourceContent || userData.settings.cacheResourceList)) {
        cache.open();
    }

    net.enableLazyAuthentication();
    let contentProcessor: Processor = new LazyProcessor();

    let listing: Listing;
    if (offline) {
        contentProcessor = new CacheProcessor();
        const paths = (Array.isArray(scanPath) ? scanPath : [scanPath]).map((path) => path.replace(/^cache:/, ''));
        listing = Object.fromEntries(paths.map((path) => [path, []]));
    } else {
        listing = await new LazyLister().getListing(true);
    }

    await contentProcessor.process(
        listing,
        userData.before,
        userData.asset,
        userData.page,
        userData.node,
        userData.resource,
        userData.property,
        userData.after,
    );

    const logPath = await log.finalize();
    log.debug(`\nLog saved to ${logPath.join(', ')}`);

    if (cli.open) {
        await open(logPath[0] as string);
    } else {
        logPath.forEach((file) => console.log(file));
    }
    // Gives the browser time to start before the process exits
    if (cli.open) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    process.exit(0);
})().catch((error: unknown) => {
    console.error(`Fatal error: ${errorMessage(error)}`);
    process.exitCode = 1;
});
