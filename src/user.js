import * as fs from 'fs';
import path from 'path';
import * as log from './log/log.js';
import { pathToFileURL } from 'url';
import { currentDirectory } from './utils.js';

export let active = null;

export async function readUserData(script) {
    const scriptDir = path.join(currentDirectory(), '../script');
    if (script) {
        let scriptPath = script || '';
        if (!scriptPath.startsWith('file://')) {
            if (!script.includes(currentDirectory())) {
                scriptPath = path.join(scriptDir, script + (script.endsWith('.js') ? '' : '.js'));
            }
            if (!fs.existsSync(scriptPath)) {
                log.error(`Script ${script} not found in ${scriptDir}!`);
                return;
            }
            scriptPath = pathToFileURL(scriptPath).href;
        }
        try {
            active = await import(scriptPath);
            return active;
        } catch (e) {
            log.error(`Failed to import ${scriptPath}: ${e}`);
            return;
        }
    }

    const scriptPaths = fs.readdirSync(scriptDir)
        .filter((f) => f.endsWith('.js') && !f.startsWith('_'))
        .map((f) => '../script/' + f);

    if (scriptPaths.length === 0) {
        log.error(`No scripts found in ${scriptDir}!`);
        return;
    } else if (scriptPaths.length > 1) {
        log.error(`There are multiple active scripts in ${scriptDir}. Deactivate extra scripts by prepending "_" to the name.`);
        return;
    }

    active = await import(scriptPaths[0]);
    return validate(active);
}

function validate(script) {
    if (!script) {
        return null;
    }
    if (!script.settings.url) {
        log.error('User script is missing the server URL!');
        return null;
    }
    if (!script.settings.path) {
        log.error('User script is missing the scan path!');
        return null;
    }
    return script;
}