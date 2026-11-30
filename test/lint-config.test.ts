import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ESLint } from 'eslint';

const eslint = new ESLint();

async function jsdocErrors(source: string): Promise<string[]> {
    const [result] = await eslint.lintText(source, { filePath: 'test/lint-probe.js' });
    assert.ok(result);
    assert.equal(result.fatalErrorCount, 0);
    return result.messages.filter((message) => message.ruleId?.startsWith('jsdoc/')).map((message) => message.ruleId!);
}

test('JSDoc must be multiline without a final period in prose descriptions', async () => {
    assert.deepEqual(await jsdocErrors('/** Brief */\nfunction f() {}'), ['jsdoc/multiline-blocks']);
    assert.deepEqual(await jsdocErrors('/** @type {number} */\nlet x;'), ['jsdoc/multiline-blocks']);
    assert.deepEqual(await jsdocErrors('void 0; /** Trailing */'), ['jsdoc/multiline-blocks']);
    assert.deepEqual(await jsdocErrors('/** End of file */'), ['jsdoc/multiline-blocks']);
    assert.deepEqual(await jsdocErrors('/**\n * First sentence. Last sentence.\n */\nfunction f() {}'), [
        'jsdoc/match-description',
    ]);
    assert.deepEqual(
        await jsdocErrors(
            '/**\n * @param {string} value - Input.\n * @returns {boolean} Result.\n */\nfunction f() {}',
        ),
        ['jsdoc/match-description', 'jsdoc/match-description'],
    );
    assert.deepEqual(
        await jsdocErrors('/**\n * @remarks Extra detail.\n * @note Another note.\n */\nfunction f() {}'),
        ['jsdoc/match-description', 'jsdoc/match-description'],
    );
    assert.deepEqual(await jsdocErrors('/**\n * @typedef {object} Thing A thing.\n */\nvoid 0;'), [
        'jsdoc/match-description',
    ]);
});

test('JSDoc accepts internal periods, empty tag descriptions, and code examples', async () => {
    assert.deepEqual(
        await jsdocErrors(
            '/**\n * First sentence. Last sentence\n * @param {string} value - Value e.g. text\n * @returns {boolean}\n * @example\n * console.log("example.");\n */\nfunction f() {}',
        ),
        [],
    );
    assert.deepEqual(await jsdocErrors('const text = "/** Not a comment. */";'), []);
});

test('type-aware checks flag floating promises and source any without flagging node:test registrations', async () => {
    const [source] = await eslint.lintText('export function f(value: any): void {};\nPromise.resolve();', {
        filePath: 'src/api.ts',
    });
    assert.ok(source);
    assert.deepEqual(
        source.messages.map((message) => message.ruleId),
        ['@typescript-eslint/no-explicit-any', '@typescript-eslint/no-floating-promises'],
    );

    const [tests] = await eslint.lintText(
        "import { test } from 'node:test';\ntest('safe', () => {});\nPromise.resolve();",
        { filePath: 'test/api.test.ts' },
    );
    assert.ok(tests);
    assert.deepEqual(
        tests.messages.map((message) => message.ruleId),
        ['@typescript-eslint/no-floating-promises'],
    );
});
