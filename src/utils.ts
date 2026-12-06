import { dirname } from 'path';
import { realpathSync } from 'node:fs';
import type { Writable } from 'node:stream';
import { fileURLToPath } from 'url';
import type { JcrObject, JcrValue } from './types.ts';

/**
 * Gives the directory of a module file, useful for locating files that sit next to a script
 *
 * @param url - The module URL; scripts must pass their own `import.meta.url`, otherwise the directory of the Snail
 * source is returned
 * @returns The absolute directory path
 */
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
    if (!entry || !url) {
        return false;
    }
    try {
        return realpathSync.native(entry) === realpathSync.native(fileURLToPath(url));
    } catch {
        // Not a file URL, or a file that does not exist
        return url.endsWith(entry.replace(/\\/g, '/'));
    }
}

/**
 * Tells whether the value is a function. Also usable as a type guard
 *
 * @param value - Any value
 * @returns `true` for functions, including async functions and classes
 */
function isFunction(value: unknown): value is (...args: never[]) => unknown {
    return typeof value === 'function';
}

/**
 * Tells whether the value is a number that is zero or greater
 *
 * @param value - Any value
 * @returns `true` for numbers `>= 0`; `false` for negative numbers and for anything that is not a number
 * (numeric strings included). `NaN` is not greater than or equal to zero, so it gives `false`
 */
function isNonNegativeNumber(value: unknown): value is number {
    return isNumber(value) && value >= 0;
}

/**
 * Tells whether the value is of the primitive type `number`
 *
 * @param value - Any value
 * @returns `true` for numbers, `NaN` included; `false` for numeric strings
 */
function isNumber(value: unknown): value is number {
    return typeof value === 'number';
}

/**
 * Tells whether the value is a plain JSON-like object, which is the shape of an AEM node's JSON. Also usable as a
 * type guard, for example to check what `Node.get()` returns
 *
 * @param value - Any value
 * @returns `true` for objects; `false` for `null`, `undefined`, arrays (multi-value properties) and primitives
 */
function isObject(value: JcrValue | undefined): value is JcrObject;
function isObject(value: unknown): value is Record<string, unknown>;
function isObject(value: unknown): boolean {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Tells whether the value is a regular expression. Also usable as a type guard
 *
 * @param value - Any value
 * @returns `true` for `RegExp` instances
 */
function isRegExp(value: unknown): value is RegExp {
    return value instanceof RegExp;
}

/**
 * Tells whether the value is a string, either a primitive or a `String` object. Also usable as a type guard,
 * for example to narrow a `JcrValue`
 *
 * @param value - Any value
 * @returns `true` for strings
 */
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

/**
 * Shortens a text for display in a report cell or on the console. Whitespace runs (including line breaks) are first
 * collapsed into single spaces and the ends are trimmed. A text that already fits is returned in that flattened form
 *
 * @param text - The text to shorten
 * @param length - The maximum length of the result, the ellipsis (`...`) included
 * @param position - Where to cut: omitted to keep the beginning and cut the end; `'middle'` to keep both ends and
 * replace the middle; or a RegExp whose first match (at most `length` characters long) is kept at the end of the result
 * while the text before it is shortened, which keeps for example a trailing `(note)` visible
 * @returns The (possibly shortened) text
 */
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

/**
 * Removes trailing slashes, so that a server URL can be followed by a path that starts with `/`
 *
 * @param url - The URL to trim
 */
function trimUrl(url: string): string {
    return url.replace(/\/+$/, '');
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
    trimUrl,
    truncate,
};
