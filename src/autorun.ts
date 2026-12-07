import { spawn } from 'child_process';
import path from 'path';
import { currentDirectory, isExecuted } from './utils.ts';

/**
 * Lets a script be run directly (`node script.ts`): when the script is the entry point, it re-launches itself
 * through the Snail runner, passes on its command-line options (`--no-open`, `--cache=db-gzip|db|file`) and exits with the
 * runner's exit code. When the script is imported by the runner this does nothing. Place it at the top of every script
 *
 * @param url - The URL of the calling module: always pass `import.meta.url`
 */
export function autorun(url: string): void {
    if (isExecuted(url)) {
        const appPath = path.resolve(currentDirectory(), 'app.ts');
        const child = spawn(process.execPath, [appPath, url, ...process.argv.slice(2)], { stdio: 'inherit' });
        child.on('exit', (code) => process.exit(code ?? 1));
    }
}
