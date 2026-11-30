import { createRequire } from 'module';
import open from 'open';
import * as os from 'os';
import * as path from 'path';
import { CrxLister } from './lister/lister-crx.js';
import { WalkingLister } from './lister/lister-walk.js';
import * as log from './log/log.js';
import * as net from './net.js';
import { CacheProcessor } from './processor/processor-cache.js';
import { CrxWalkingProcessor } from './processor/processor-crx.js';
import { WalkingProcessor } from './processor/processor-walk.js';
import * as storage from './storage.js';
import { readUserData } from './user.js';
import { isString } from './utils.js';

(async function app(script) {
    const userData = await readUserData(script || process.argv[2]);
    if (!userData) {
        return;
    }

    if (userData.settings.format === 'csv') {
        log.format('csv');
    }

    const pkg = createRequire(import.meta.url)('../package.json');
    log.debug(
        `<span style="background:green">${' '.repeat(4)}</span>`,
        `${pkg.description} v.${pkg.version}`);
    log.debug(
        '<span style="background:green;color:black;font-weight:bold"> @ï </span>',
        'Content directory is ' + storage.instance().dir);
    log.debug(
        `<span style="background:green">${' '.repeat(4)}</span>`,
        'Log directory is ' + path.join(os.tmpdir(), 'snail') + '\n');

    const capabilities = await log.withSpinner(
        async () => net.init(),
        'Authenticating at ' + userData.settings.url);
    if (capabilities.authenticated) {
        log.debug(`Authenticated at ${userData.settings.url} (crx: ${capabilities.crxde ? 'yes' : 'no'})`);
    } else {
        log.debug('Authentication failed. Will attempt to use cached data, or else exit ');
    }

    let contentProcessor = userData.settings.sourcing !== 'walk' && capabilities.crxde ?
        new CrxWalkingProcessor() :
        new WalkingProcessor();

    let listing;
    if (isString(userData.settings.path) && userData.settings.path.startsWith('cache:')) {
        contentProcessor = new CacheProcessor();
        listing = {};
        listing[userData.settings.path.replace(/^cache:/, '')] = [];
    } else {
        const contentLister = userData.settings.sourcing !== 'walk' && capabilities.crxde ?
            new CrxLister() :
            new WalkingLister();
        listing = await contentLister.getListing(capabilities.authenticated);
    }

    await contentProcessor.process(
        listing,
        userData['before'],
        userData['asset'], userData['page'], userData['node'], userData['resource'], userData['property'],
        userData['after']);

    const logPath = await log.finalize();
    log.debug(`\nLog saved to ${Array.isArray(logPath) ? logPath.join(', ') : logPath}`);

    await open(Array.isArray(logPath) ? logPath[0] : logPath);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    process.exit(0);
})();

