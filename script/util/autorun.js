import { spawn } from 'child_process';
import { currentDirectory, isExecuted } from '../../src/utils.js';
import path from 'path';

export function autorun(url) {
    if (isExecuted(url)) {
        const appPath = path.resolve(currentDirectory(), 'app.js');
        const child = spawn('node', [appPath, url], { stdio: 'inherit' });
        child.on('exit', (code) => process.exit(code));
    }
}
