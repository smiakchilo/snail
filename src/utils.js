import { dirname } from 'path';
import { fileURLToPath } from 'url';

function currentDirectory(url = import.meta.url) {
    return dirname(currentFile(url));
}

function currentFile(url = import.meta.url) {
    return fileURLToPath(url);
}

function getFunctionName(func) {
    if (func.name) {
        return func.name;
    }
    const match = func.toString().match(/^function\s*([^\s(]+)/);
    if (match) {
        return match[1];
    }
    return 'anonymous';
}

function isExecuted(url) {
    return (url || '').endsWith(process.argv[1].replace(/\\/g, '/'));
}

function isFunction(value) {
    return typeof value === 'function';
}

function isNonNegativeNumber(value) {
    return isNumber(value) && value >= 0;
}

function isNumber(value) {
    return typeof value === 'number';
}

function isObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function isRegExp(value) {
    return value instanceof RegExp;
}

function isString(value) {
    return typeof value === 'string' || value instanceof String;
}

function randomString(length) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    let result = '';
    for (let i = length; i > 0; --i) {
        result += chars[Math.floor(Math.random() * chars.length)];
    }
    return result;
}

function truncate(text, length, position) {
    const flattened = text.replace(/\s+/g, ' ').trim();
    if (flattened.length <= length) {
        return flattened;
    }
    if (isRegExp(position)) {
        const match = position.exec(text);
        if (match && match[0].length < length) {
            const truncatedPartLength = length - match[0].length;
            return truncate(text.substring(0, match.index), truncatedPartLength) + flattened.substring(match.index);
        }
    }
    if (position === 'middle') {
        const half = Math.floor(length / 2);
        return flattened.substring(0, half - 1).replace(/\.+$/, '') + '...' + flattened.substring(flattened.length - half + 2);
    }
    return flattened.substring(0, length - 3).replace(/\.+$/, '') + '...';
}

export {
    currentDirectory,
    currentFile,
    getFunctionName,
    isExecuted,
    isFunction,
    isNonNegativeNumber,
    isNumber,
    isObject,
    isRegExp,
    isString,
    randomString,
    truncate
}
