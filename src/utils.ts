import { dirname } from 'path';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'url';
import type { JcrObject, JcrValue } from './types.ts';

function currentDirectory(url: string = import.meta.url): string {
    return dirname(currentFile(url));
}

function currentFile(url: string = import.meta.url): string {
    return fileURLToPath(url);
}

/**
 * Includes the underlying `cause` (undici reports every network failure as a bare "fetch failed")
 */
function errorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
        const cause: unknown = error.cause;
        if (cause instanceof Error) {
            const code = (cause as { code?: unknown }).code;
            const detail =
                typeof code === 'string' && !cause.message.includes(code) ? `${code}: ${cause.message}` : cause.message;
            if (detail && detail !== error.message) {
                return `${error.message} (${detail})`;
            }
        }
        return error.message;
    }
    return String(error);
}

/**
 * Ends a stream and settles when it has finished flushing (rejects if the stream fails)
 */
function endStream(stream: Writable): Promise<void> {
    return new Promise((resolve, reject) => {
        stream.end((error?: Error | null) => (error ? reject(error) : resolve()));
    });
}

function getFunctionName(func: { name: string; toString(): string }): string {
    if (func.name) {
        return func.name;
    }
    const match = func.toString().match(/^function\s*([^\s(]+)/);
    if (match && match[1]) {
        return match[1];
    }
    return 'anonymous';
}

function isExecuted(url: string | undefined): boolean {
    const entry = process.argv[1];
    if (!entry) {
        return false;
    }
    return (url || '').endsWith(entry.replace(/\\/g, '/'));
}

function isFunction(value: unknown): value is (...args: never[]) => unknown {
    return typeof value === 'function';
}

function isNonNegativeNumber(value: unknown): value is number {
    return isNumber(value) && value >= 0;
}

function isNumber(value: unknown): value is number {
    return typeof value === 'number';
}

function isObject(value: JcrValue | undefined): value is JcrObject;
function isObject(value: unknown): value is Record<string, unknown>;
function isObject(value: unknown): boolean {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isRegExp(value: unknown): value is RegExp {
    return value instanceof RegExp;
}

function isString(value: unknown): value is string {
    return typeof value === 'string' || value instanceof String;
}

function randomString(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    let result = '';
    for (let i = length; i > 0; --i) {
        result += chars[Math.floor(Math.random() * chars.length)];
    }
    return result;
}

function truncate(text: string, length: number, position?: RegExp | 'middle'): string {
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
        return (
            flattened.substring(0, half - 1).replace(/\.+$/, '') +
            '...' +
            flattened.substring(flattened.length - half + 2)
        );
    }
    return flattened.substring(0, length - 3).replace(/\.+$/, '') + '...';
}

export {
    currentDirectory,
    currentFile,
    endStream,
    errorMessage,
    getFunctionName,
    isExecuted,
    isFunction,
    isNonNegativeNumber,
    isNumber,
    isObject,
    isRegExp,
    isString,
    randomString,
    truncate,
};
