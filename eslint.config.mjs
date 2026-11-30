import jsdoc from 'eslint-plugin-jsdoc';
import tseslint from 'typescript-eslint';

const noFinalPeriod = '^(?:[\\s\\S]*[^.\\s])?\\s*$';

export default [
    {
        files: ['src/**/*.{js,ts}', 'test/**/*.{js,ts}'],
        plugins: { jsdoc },
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
            'no-cond-assign': ['error', 'always'],
            'no-restricted-syntax': [
                'error',
                {
                    selector:
                        'AssignmentExpression:not(ExpressionStatement > AssignmentExpression):not(ArrowFunctionExpression > AssignmentExpression):not(ForStatement > AssignmentExpression)',
                    message: 'Avoid assignments inside expressions',
                },
            ],
            'jsdoc/multiline-blocks': ['error', { noSingleLineBlocks: true, singleLineTags: [] }],
            'jsdoc/match-description': [
                'error',
                {
                    contexts: ['any'],
                    matchDescription: noFinalPeriod,
                    message: 'JSDoc descriptions must not end with a period',
                    nonemptyTags: false,
                    tags: {
                        arg: true,
                        argument: true,
                        callback: true,
                        class: true,
                        constructor: true,
                        deprecated: true,
                        event: true,
                        exception: true,
                        function: true,
                        member: true,
                        method: true,
                        module: true,
                        namespace: true,
                        note: true,
                        param: true,
                        prop: true,
                        property: true,
                        remarks: true,
                        return: true,
                        returns: true,
                        see: true,
                        throws: true,
                        todo: true,
                        typedef: true,
                        yield: true,
                        yields: true,
                    },
                },
            ],
        },
    },
    {
        files: ['src/**/*.ts', 'test/**/*.ts'],
        languageOptions: {
            parser: tseslint.parser,
            parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
        },
        plugins: { '@typescript-eslint': tseslint.plugin },
        rules: {
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': [
                'error',
                { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' },
            ],
            '@typescript-eslint/no-floating-promises': [
                'error',
                { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: 'test' }] },
            ],
        },
    },
    {
        files: ['src/**/*.ts'],
        rules: { '@typescript-eslint/no-explicit-any': 'error' },
    },
];
