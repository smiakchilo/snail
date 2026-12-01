import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { load, normalizeHtml } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');

test('html report: table, auto-links, footnotes, plain items, notifications', async () => {
    log.title('Findings');
    log.info('# first');
    log.info('# second');
    log.table('Page', 'Notes');
    log.cell('Page', '/content/site/en');
    log.footnote('www', 'https://example.com/en');
    log.cell('Notes', 'plain');
    log.cell('Page', '/content/site/fr');
    log.cell('Notes', ['a', 'b']);
    log.footnote('why', 'because');
    log.warn('careful');
    log.error('broken');
    log.error('Error processing /content/site/en: Blank response');
    const [file] = await log.finalize();
    const html = normalizeHtml(readFileSync(file as string, 'utf8'));

    assert.match(html, /<title>Findings<\/title>/);
    assert.match(html, /<h1>Findings<\/h1>/);
    assert.match(html, /<ol>\n<li> first<\/li>/);
    assert.match(html, /<th class="col1">Page</);
    assert.match(html, /<th class="col2">Notes</);
    assert.match(
        html,
        /<td class="col1"><a href="http:\/\/localhost:4502\/content\/site\/en\.html\?wcmmode=disabled" target="_blank">/,
    );
    assert.match(html, /<note><a href="https:\/\/example\.com\/en" target="_blank">www<\/a><\/note>/);
    assert.match(html, /<note>why<\/note><note-content><h5>why<\/h5>because/);
    assert.match(html, /1\. a/);
    assert.match(html, /2\. b/);
    assert.match(html, /<p class="warn">careful<\/p>/);
    assert.match(html, /<p class="error">broken<\/p>/);
    assert.match(
        html,
        /<p class="error">Error processing <a href="http:\/\/localhost:4502\/content\/site\/en\.html\?wcmmode=disabled"[^>]*>\/content<wbr>\/site<wbr>\/en<\/a><wbr><note><a href="http:\/\/localhost:4502\/editor\.html\/content\/site\/en\.html"[^>]*>edit<\/a><\/note><note><a href="http:\/\/localhost:4502\/crx\/de\/index\.jsp#\/content\/site\/en"[^>]*>crx<\/a><\/note><wbr>: Blank response<\/p>/,
    );
    assert.equal((html.match(/<tr><th class="ord">/g) ?? []).length, 1);
    assert.equal((html.match(/<td class="ord">/g) ?? []).length, 2);
});

test('auto-linking keeps namespace colons and does not change absolute URLs', async () => {
    const { toHtmlString } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    const html = toHtmlString('/content/site/jcr:content: failed https://example.com/a:');
    assert.match(html, /href="http:\/\/localhost:4502\/content\/site\/jcr:content\.json"/);
    assert.match(html, /#\/content\/site\/jcr%3Acontent"/);
    assert.match(html, /<\/note><wbr>: failed/);
    assert.match(html, /href="https:\/\/example\.com\/a:"/);
});

test('toCaption splits camelCase', async () => {
    const { toCaption } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    assert.equal(toCaption('pageTitle'), 'Page Title');
    assert.equal(toCaption('URL'), 'URL');
    assert.equal(toCaption('  some text '), 'Some text');
});
