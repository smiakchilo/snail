import * as fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import * as log from './log/log.ts';
import type { Settings, UserScript } from './types.ts';
import { currentDirectory, errorMessage, isObject } from './utils.ts';

const SCRIPT_EXTENSIONS = ['.ts', '.js', '.mts', '.mjs'];

/**
 * The loaded user script (module namespace). Every other module reads the settings from here
 */
export let active: UserScript | null = null;

export function activeScript(): UserScript {
    if (!active) {
        throw new Error('No user script has been loaded');
    }
    return active;
}

export function activeSettings(): Settings {
    return activeScript().settings;
}

/**
 * Supplies the minimal settings used by the authentication worker without re-importing the user script
 */
export function setWorkerSettings(settings: Settings): void {
    active = { settings };
}

export type ScriptResolution = { found: true; path: string } | { found: false; reason: string };

/**
 * Finds a script file for a name such as `hpe/pages` (`.ts`, `.js`, `.mts`, `.mjs` are tried in this order)
 * or a name that already has one of these extensions. Several matches are reported as ambiguous
 */
export function resolveScript(basePath: string): ScriptResolution {
    const candidates = SCRIPT_EXTENSIONS.some((ext) => basePath.endsWith(ext))
        ? [basePath]
        : SCRIPT_EXTENSIONS.map((ext) => basePath + ext);
    const existing = candidates.filter((candidate) => fs.existsSync(candidate));
    if (existing.length === 0) {
        return { found: false, reason: 'not found' };
    }
    if (existing.length > 1) {
        return { found: false, reason: `ambiguous: ${existing.map((e) => path.basename(e)).join(', ')} all exist` };
    }
    return { found: true, path: existing[0] as string };
}

export async function readUserData(script?: string): Promise<UserScript | undefined> {
    const scriptDir = path.join(currentDirectory(), '../script');
    if (script) {
        let scriptUrl = script;
        if (!script.startsWith('file://')) {
            const basePath = script.includes(currentDirectory()) ? script : path.join(scriptDir, script);
            const resolution = resolveScript(basePath);
            if (!resolution.found) {
                log.error(`Script ${script} ${resolution.reason} in ${scriptDir}!`);
                return;
            }
            scriptUrl = pathToFileURL(resolution.path).href;
        }
        try {
            return activate(await import(scriptUrl), scriptUrl);
        } catch (e) {
            log.error(`Failed to import ${scriptUrl}: ${errorMessage(e)}`);
            return;
        }
    }

    const scriptNames = fs
        .readdirSync(scriptDir)
        .filter((f) => SCRIPT_EXTENSIONS.some((ext) => f.endsWith(ext)) && !f.endsWith('.d.ts') && !f.startsWith('_'))
        .filter((f) => fs.statSync(path.join(scriptDir, f)).isFile());

    if (scriptNames.length === 0) {
        log.error(`No scripts found in ${scriptDir}!`);
        return;
    } else if (scriptNames.length > 1) {
        log.error(
            `There are multiple active scripts in ${scriptDir}. Deactivate extra scripts by prepending "_" to the name.`,
        );
        return;
    }

    const scriptUrl = pathToFileURL(path.join(scriptDir, scriptNames[0] as string)).href;
    return validate(activate(await import(scriptUrl), scriptUrl));
}

function activate(module: unknown, source: string): UserScript | undefined {
    if (!isObject(module) || !isObject(module['settings'])) {
        log.error(`User script ${source} does not export "settings"!`);
        return;
    }
    active = module as unknown as UserScript;
    return active;
}

function validate(script: UserScript | undefined): UserScript | undefined {
    if (!script) {
        return;
    }
    if (!script.settings.url) {
        log.error('User script is missing the server URL!');
        return;
    }
    if (!script.settings.path) {
        log.error('User script is missing the scan path!');
        return;
    }
    return script;
}
