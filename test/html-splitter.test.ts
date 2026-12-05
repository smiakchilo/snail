import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');
const { split } = await load<typeof import('../src/log/html-splitter.ts')>('log/html-splitter');

test('KI-30: every part of a split report is complete when split() returns, the last one included', async () => {
    log.format('html');
    const rows = 3000;
    for (let i = 0; i < rows; i++) {
        log.cell('Page', `/content/site/page-${i}`);
        log.cell('Notes', 'x'.repeat(80));
    }
    const [report] = await log.finalize();
    const parts = await split(report as string, 400_000);
    assert.equal(parts.pop(), report);
    assert.ok(parts.length >= 3, `the report was split (${parts.length} parts)`);

    const pages = new Set<string>();
    for (const part of parts) {
        const html = readFileSync(part, 'utf8');
        const body = html.slice(html.indexOf('<body>'));
        assert.equal(html.match(/<body>/g)?.length, 1, part);
        assert.match(html.trimEnd(), /<\/body>\s*<\/html>$/, part);
        assert.equal(body.match(/<table/g)?.length, body.match(/<\/table>/g)?.length, part);
        html.match(/\/content\/site\/page-\d+/g)?.forEach((page) => pages.add(page));
    }
    assert.equal(pages.size, rows);
});
