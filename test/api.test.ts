import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Keep the package self-reference working for existing consumers.
const api = await import('snail-cli');

test('relative imports expose the same public API as the package self-reference', async () => {
    const relativeApi = await import('../src/api.ts');
    assert.equal(relativeApi, api);
});

test('public API exposes the script-facing surface', () => {
    for (const name of [
        'autorun',
        'log',
        'Node',
        'fetch',
        'fetchSync',
        'getResourceUrl',
        'isObject',
        'isString',
        'currentDirectory',
    ]) {
        assert.ok(name in api, `missing export ${name}`);
    }
    for (const name of [
        'cell',
        'table',
        'footnote',
        'info',
        'file',
        'title',
        'warn',
        'error',
        'format',
        'withSpinner',
    ]) {
        assert.equal(typeof (api.log as Record<string, unknown>)[name], 'function', `log.${name}`);
    }
});

test('the public Node is the same class the runner uses', async () => {
    const { Node } = await import(
        pathToFileURL(resolve(import.meta.dirname, '..', 'src', 'processor', 'node.ts')).href
    );
    assert.equal(api.Node, Node);
});
