import { createRequire } from 'module';
import open from 'open';
import * as os from 'os';
import * as path from 'path';
import { CrxLister } from './lister/lister-crx.ts';
import { WalkingLister } from './lister/lister-walk.ts';
import type { Lister } from './lister/lister.ts';
import { parseArguments } from './cli.ts';
import * as log from './log/log.ts';
import * as net from './net.ts';
import { CacheProcessor } from './processor/processor-cache.ts';
import { CrxWalkingProcessor } from './processor/processor-crx.ts';
import { WalkingProcessor } from './processor/processor-walk.ts';
import type { Processor } from './processor/processor.ts';
import * as storage from './storage.ts';
import type { Capabilities, Listing } from './types.ts';
import { readUserData } from './user.ts';
import { errorMessage, isString } from './utils.ts';

(async function app(script?: string): Promise<void> {
    const cli = parseArguments(process.argv.slice(2));
    if (cli.unknown.length > 0) {
        log.error(`Unknown option(s): ${cli.unknown.join(', ')}. The only supported option is --no-open`);
        process.exitCode = 1;
        return;
    }
    const userData = await readUserData(script || cli.script);
    if (!userData) {
        return;
    }

    if (userData.settings.format === 'csv') {
        log.format('csv');
    }

    const pkg = createRequire(import.meta.url)('../package.json') as { description: string; version: string };
    log.debug(`<span style="background:green">${' '.repeat(4)}</span>`, `${pkg.description} v.${pkg.version}`);
    log.debug(
        '<span style="background:green;color:black;font-weight:bold"> @ï </span>',
        'Content directory is ' + storage.instance().dir,
    );
    log.debug(
        `<span style="background:green">${' '.repeat(4)}</span>`,
        'Log directory is ' + path.join(os.tmpdir(), 'snail') + '\n',
    );

    const scanPath = userData.settings.path;
    const offline = isString(scanPath) && scanPath.startsWith('cache:');

    let capabilities: Capabilities = { authenticated: false };
    if (!offline) {
        capabilities = await log.withSpinner(async () => net.init(), 'Authenticating at ' + userData.settings.url);
        if (!capabilities.authenticated) {
            // Scanning without access would only cache empty lists and error stubs
            log.error('Authentication failed. Exiting');
            process.exit(1);
        }
        log.debug(`Authenticated at ${userData.settings.url} (crx: ${capabilities.crxde ? 'yes' : 'no'})`);
    }

    let contentProcessor: Processor =
        userData.settings.sourcing !== 'walk' && capabilities.crxde
            ? new CrxWalkingProcessor()
            : new WalkingProcessor();

    let listing: Listing;
    if (isString(scanPath) && offline) {
        contentProcessor = new CacheProcessor();
        listing = { [scanPath.replace(/^cache:/, '')]: [] };
    } else {
        const contentLister: Lister =
            userData.settings.sourcing !== 'walk' && capabilities.crxde ? new CrxLister() : new WalkingLister();
        listing = await contentLister.getListing(capabilities.authenticated);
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
    // A split HTML report has write streams that are not awaited (KI-30), so a run that produced one still waits
    if (cli.open || logPath.length > 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    process.exit(0);
})().catch((error: unknown) => {
    console.error(`Fatal error: ${errorMessage(error)}`);
    process.exitCode = 1;
});
