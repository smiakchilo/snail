import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as log from './log/log.js';
import { isNewerThan } from './time.js';
import { active as user } from './user.js';
import { isString } from './utils.js';

class Storage {

    constructor() {
        this.dir = user.settings.storagePath || path.join(os.homedir(), '.snail');
    }

    get(key, span) {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return null;
        }
        if (span) {
            const timestamp = getTimestamp(fileName, this.dir);
            if (!isNewerThan(timestamp, span)) {
                // The value is outdated
                return null;
            }
        }
        if (fs.lstatSync(fileName).isDirectory()) {
            log.warn(`"${key}" is a directory. A file is expected`);
            return null;
        }
        let content;
        try {
            content = fs.readFileSync(fileName, { encoding: 'utf8' });
        } catch (e) {
            log.error(`Could not read data for "${key}"`, e.message || e);
            return null;
        }
        if (!content.length) {
            return content;
        }
        try {
            return JSON.parse(content);
        } catch (e) {
            return content;
        }
    }

    getName(key) {
        const escapedKey = escape(key);
        return path.join(this.dir, escapedKey);
    }

    getTimestamp(key) {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            return null;
        }
        return getTimestamp(fileName, this.dir);
    }

    remove(key) {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return;
        }
        try {
            fs.rmSync(fileName, { recursive: true });
        } catch (e) {
            log.error(`Could not remove data for "${key}"`, e.message || e);
            return;
        }
        let parentName = path.dirname(fileName);
        while (parentName !== this.dir) {
            try {
                fs.rmSync(parentName);
                parentName = path.dirname(parentName);
            } catch (e) {
                // The directory is not empty
                return;
            }
        }
    }

    async removeAsync(key) {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return;
        }
        try {
            await fs.promises.rm(fileName, { recursive: true });
        } catch (e) {
            log.error(`Could not remove data for "${key}"`, e.message || e);
            return;
        }
        let parentName = path.dirname(fileName);
        while (parentName !== this.dir) {
            try {
                await fs.promises.rm(parentName);
                parentName = path.dirname(parentName);
            } catch (e) {
                // The directory is not empty
                return;
            }
        }
    }

    set(key, value) {
        const fileName = this.getName(key);
        const dirName = path.dirname(fileName);
        try {
            if (!fs.existsSync(dirName)) {
                fs.mkdirSync(dirName, { recursive: true });
            }
            const effectiveValue = isString(value) ? value : JSON.stringify(value);
            fs.writeFileSync(fileName, effectiveValue, { encoding: 'utf8' });
        } catch (e) {
            log.error(`Could not set data for "${key}"`, e.message || e);
        }
    }

    updateTimestamp(key, timestamp = Date.now()) {
        const fileName = this.getName(key);
        if (!fs.existsSync(fileName)) {
            // log.warn(`Storage for "${key}" is not found`);
            return;
        }
        if (!fs.lstatSync(fileName).isDirectory()) {
            log.warn(`"${key}" is a file. A directory is expected`);
            return;
        }
        const metaFileName = path.join(fileName, '.updated');
        try {
            fs.writeFileSync(metaFileName, timestamp.toString(), { encoding: 'utf8' });
        } catch (e) {
            log.error(`Could not set timestamp for ${fileName}`, e.message || e);
        }
    }
}

let storage;
export function instance() {
    if (!storage) {
        storage = new Storage();
    }
    return storage;
}

/* ---------------
   Service methods
   --------------- */

function getTimestamp(fileName, rootDir) {
    if (!fs.existsSync(fileName)) {
        return null;
    }
    const stat = fs.lstatSync(fileName);
    if (!stat.isDirectory()) {
        return stat.mtimeMs;
    }
    let effectiveFileName = fileName;
    let metaFileName = path.join(effectiveFileName, '.updated');
    while (!fs.existsSync(metaFileName)) {
        if (effectiveFileName === rootDir) {
            return null;
        }
        effectiveFileName = path.resolve(effectiveFileName, '..');
        metaFileName = path.join(effectiveFileName, '.updated');
    }
    try {
        const metaFileContent = fs.readFileSync(metaFileName, { encoding: 'utf8' }).trim();
        const timestamp = parseInt(metaFileContent, 10);
        if (isNaN(timestamp)) {
            return null;
        }
        return timestamp;
    } catch (e) {
        log.error(`Could not retrieve timestamp for ${fileName}`, e.message || e);
        return null;
    }
}

function escape(value) {
    return (value || '_')
        .replace(/[\\/]+/g, '/')
        .replace(/[^A-Za-z0-9-_./]+/g, '-');
}
