import * as fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { isCacheDriverName } from './cache/cache.ts';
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

export const DEFAULT_PARALLELISM = 16;

/**
 * The limit of concurrent network requests: `maxParallelNet`, else its older name `maxParallel`, else 16
 */
export function maxParallelNet(settings: Settings = activeSettings()): number {
    return settings.maxParallelNet ?? settings.maxParallel ?? DEFAULT_PARALLELISM;
}

/**
 * The limit of concurrent content-cache reads: `maxParallelDisk`, else the older single `maxParallel` (so a script
 * that only sets that one keeps its behaviour), else 16
 */
export function maxParallelDisk(settings: Settings = activeSettings()): number {
    return settings.maxParallelDisk ?? settings.maxParallel ?? DEFAULT_PARALLELISM;
}

/**
 * Checks the settings every scan needs
 *
 * @param settings - The settings exported by a user script
 * @returns One message per problem; empty when the settings are usable
 */
export function validateSettings(settings: Settings): string[] {
    const problems: string[] = [];
    if (typeof settings.url !== 'string' || !settings.url.trim()) {
        problems.push('`url` (the server URL) is missing or not a string');
    }
    const crxBase: unknown = settings.crxBase;
    if (
        crxBase !== undefined &&
        (typeof crxBase !== 'string' ||
            /[\s"<>]/.test(crxBase) ||
            !(
                (crxBase.startsWith('/') && !crxBase.startsWith('//')) ||
                (/^https?:\/\//i.test(crxBase) && URL.canParse(crxBase))
            ))
    ) {
        problems.push('`crxBase` must be a root-relative path or an absolute HTTP(S) URL');
    }
    const paths = Array.isArray(settings.path) ? settings.path : [settings.path];
    const pathsValid = paths.length > 0 && paths.every((p) => typeof p === 'string' && p.trim() !== '');
    if (!pathsValid) {
        problems.push('`path` (the scan path) must be a non-empty string or a non-empty array of strings');
    }
    if (settings.cacheDriver !== undefined && !isCacheDriverName(settings.cacheDriver)) {
        problems.push('`cacheDriver` must be `db-gzip`, `db` or `file`');
    }
    for (const name of ['maxParallelNet', 'maxParallel', 'maxParallelDisk'] as const) {
        const value: unknown = settings[name];
        if (value !== undefined && !(typeof value === 'number' && Number.isInteger(value) && value > 0)) {
            problems.push(`\`${name}\` must be a positive integer`);
        }
    }
    return problems;
}

export type ScriptResolution = { found: true; path: string } | { found: false; reason: string };

/**
 * Finds a script file for a name such as `project/pages` (`.ts`, `.js`, `.mts`, `.mjs` are tried in this order)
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
            // A name is looked up under `script/` first; an absolute path, or a path relative to the current folder, also works
            const bases = path.isAbsolute(script) ? [script] : [path.join(scriptDir, script), path.resolve(script)];
            const resolutions = bases.map(resolveScript);
            const resolution =
                resolutions.find((r) => r.found) ?? resolutions.find((r) => !r.found && r.reason !== 'not found');
            if (!resolution) {
                log.error(`Script ${script} not found (looked in ${bases.map((b) => path.dirname(b)).join(' and ')})!`);
                return;
            }
            if (!resolution.found) {
                log.error(`Script ${script} ${resolution.reason}!`);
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
    return activate(await import(scriptUrl), scriptUrl);
}

function activate(module: unknown, source: string): UserScript | undefined {
    if (!isObject(module) || !isObject(module['settings'])) {
        log.error(`User script ${source} does not export "settings"!`);
        return;
    }
    active = module as unknown as UserScript;
    return active;
}
