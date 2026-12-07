import { isCacheDriverName } from './cache/driver-name.ts';
import type { CacheDriverName } from './cache/driver-name.ts';

/**
 * The command-line options understood by `src/app.ts`
 */
export interface CliArguments {
    /**
     * The script to run, as given (a path under `script/`, or a file URL); the first argument that is not an option
     */
    script?: string;
    /**
     * Whether the finished report is opened in the browser; `--no-open` turns it off
     */
    open: boolean;
    /**
     * The cache driver given as `--cache=file`, `--cache=db` or `--cache=db-gzip`; absent when the option is not used
     */
    cache?: CacheDriverName;
    /**
     * Arguments that look like options (`--...`) but are not supported, including a `--cache` with another value
     */
    unknown: string[];
}

/**
 * Splits the arguments after the program name into the script and the options, in any order
 *
 * @param args - Usually `process.argv.slice(2)`
 * @returns The script, the option values and the unsupported options
 */
export function parseArguments(args: string[]): CliArguments {
    const result: CliArguments = { open: true, unknown: [] };
    for (const arg of args) {
        const driver = arg.startsWith('--cache=') ? arg.slice('--cache='.length) : undefined;
        if (arg === '--no-open') {
            result.open = false;
        } else if (isCacheDriverName(driver)) {
            result.cache = driver;
        } else if (arg.startsWith('--')) {
            result.unknown.push(arg);
        } else if (result.script === undefined) {
            result.script = arg;
        }
    }
    return result;
}
