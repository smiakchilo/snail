import { spawn } from 'child_process';
import path from 'path';
import { currentDirectory, isExecuted } from './utils.ts';

/**
 * Lets a script be run directly (`node script.ts`): re-launches it through the Snail runner
 */
export function autorun(url: string): void {
    if (isExecuted(url)) {
        const appPath = path.resolve(currentDirectory(), 'app.ts');
        const child = spawn(process.execPath, [appPath, url], { stdio: 'inherit' });
        child.on('exit', (code) => process.exit(code ?? 1));
    }
}
