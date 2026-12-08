import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

await load<typeof import('../src/log/log.ts')>('log/log');
const { HtmlAppender } = await load<typeof import('../src/log/html-appender.ts')>('log/html-appender');
const { CsvAppender } = await load<typeof import('../src/log/csv-appender.ts')>('log/csv-appender');

for (const [format, Appender] of [
    ['html', HtmlAppender],
    ['csv', CsvAppender],
] as const) {
    test(`${format} reports 0 results only when no report content was emitted`, async () => {
        const ws = createWorkspace();
        for (const scenario of ['empty', 'title and columns', 'empty values', 'cell', 'info'] as const) {
            const file = join(ws.dir, `${scenario}.${format}`);
            const appender = new Appender(file);
            if (scenario === 'title and columns') {
                appender.title('Findings');
                appender.table('Page', 'Count');
            } else if (scenario === 'empty values') {
                appender.cell([]);
                appender.info('');
            } else if (scenario === 'cell') {
                appender.cell('Page', '');
            } else if (scenario === 'info') {
                appender.info('Found something');
            }
            await appender.end();
            const report = readFileSync(file, 'utf8');
            if (scenario === 'cell' || scenario === 'info') {
                assert.doesNotMatch(report, /0 results/);
            } else {
                assert.match(report, /0 results/);
                if (format === 'csv' && scenario === 'title and columns') {
                    assert.equal(report, '# Findings\n0 results');
                }
            }
        }
    });
}
