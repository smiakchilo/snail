import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspace, load, normalizeHtml } from './helpers.ts';

const log = await load<typeof import('../src/log/log.ts')>('log/log');

test('html report: table, auto-links, footnotes, plain items, console-only diagnostics', async (t) => {
    const { ConsoleAppender } = await load<typeof import('../src/log/console-appender.ts')>('log/console-appender');
    const errors = t.mock.method(ConsoleAppender.prototype, 'error', () => {});
    const warnings = t.mock.method(ConsoleAppender.prototype, 'warn', () => {});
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
    assert.doesNotMatch(html, /<div class="notifications">|careful|broken|Blank response/);
    assert.deepEqual(
        warnings.mock.calls.map((call) => call.arguments),
        [['careful']],
    );
    assert.deepEqual(
        errors.mock.calls.map((call) => call.arguments),
        [['broken'], ['Error processing /content/site/en: Blank response']],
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

test('camelCase splits without breaking acronym labels', async () => {
    const { toCaption } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    assert.equal(toCaption('pageTitle'), 'Page Title');
    assert.equal(toCaption('Size KB'), 'Size KB');
    assert.equal(toCaption('URLName'), 'URL Name');
    assert.equal(toCaption('URL'), 'URL');
    assert.equal(toCaption('  some text '), 'Some text');
});

test('image, font, audio and office-document paths are linked as assets, like .png', async () => {
    const { toHtmlString } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    const linked = (extension: string) => toHtmlString(`/content/dam/a/pic.${extension}`).replaceAll(extension, 'EXT');
    for (const extension of ['webp', 'gif', 'jpeg', 'ico', 'woff2', 'mp3', 'docx']) {
        assert.equal(linked(extension), linked('png'), extension);
    }
    assert.notEqual(linked('page'), linked('png'));
});

test('a .html or .json path outside the DAM gets the page chips, inside the DAM the asset chips', async () => {
    const { toHtmlString } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    const page = toHtmlString('/content/site/en/about.html');
    assert.match(page, /editor\.html\/content\/site\/en\/about\.html"/);
    assert.match(page, /index\.jsp#\/content\/site\/en\/about"/);
    assert.doesNotMatch(page, /assetdetails/);
    const content = toHtmlString('/content/site/en/about/jcr:content.json');
    assert.match(content, /editor\.html\/content\/site\/en\/about\.html"/);
    const damFile = toHtmlString('/content/dam/site/readme.html');
    assert.match(damFile, /assetdetails\.html\/content\/dam\/site\/readme\.html"/);
    assert.match(damFile, /index\.jsp#\/content\/dam\/site\/readme\.html"/);
    assert.match(
        toHtmlString('/content/site/files/guide.pdf'),
        /assetdetails\.html\/content\/site\/files\/guide\.pdf"/,
    );
});

test('auto-linking keeps highlighted text inside an absolute URL', async () => {
    const { toHtmlString } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    const protocol = toHtmlString('<mark>https</mark>://example.com/a');
    const domain = toHtmlString('https://<mark>example</mark>.com/a');
    const literalMarker = toHtmlString('https://example.com/[mark]');
    assert.match(
        protocol,
        /<a href="https:\/\/example\.com\/a" target="_blank"><mark>https<\/mark>:\/\/example\.com<wbr>\/a<\/a>/,
    );
    assert.match(
        domain,
        /<a href="https:\/\/example\.com\/a" target="_blank">https:\/\/<mark>example<\/mark>\.com<wbr>\/a<\/a>/,
    );
    assert.match(literalMarker, /\[mark]/);
    assert.doesNotMatch(literalMarker, /<mark>/);
});

test('CRX chip uses the configured repository browser prefix without changing other links', async () => {
    const ws = createWorkspace();
    const { readUserData } = await load<typeof import('../src/user.ts')>('user');
    const { HtmlAppender } = await load<typeof import('../src/log/html-appender.ts')>('log/html-appender');
    const { toHtmlString } = await load<typeof import('../src/log/text-utils.ts')>('log/text-utils');
    assert.match(
        toHtmlString('/content/site/page.html'),
        /href="http:\/\/localhost:4502\/crx\/de\/index\.jsp#\/content\/site\/page"/,
    );

    await readUserData(
        ws.writeScript(
            'composum.mjs',
            `export const settings = { url: 'https://author.example/', path: '/content', crxBase: '/bin/browser.html/' };`,
        ),
    );
    const file = join(ws.dir, 'report.html');
    const appender = new HtmlAppender(file);
    appender.cell('Page', '/content/site/page');
    appender.info('/content/site/page/jcr:content');
    await appender.end();
    const html = readFileSync(file, 'utf8');
    assert.match(html, /href="https:\/\/author\.example\/bin\/browser\.html\/content\/site\/page"/);
    assert.match(html, /href="https:\/\/author\.example\/bin\/browser\.html\/content\/site\/page\/jcr%3Acontent"/);
    assert.match(html, /href="https:\/\/author\.example\/editor\.html\/content\/site\/page\.html"/);
    assert.match(html, /href="https:\/\/author\.example\/content\/site\/page\.html\?wcmmode=disabled"/);
    assert.match(toHtmlString('/content/site/page.html'), /browser\.html\/content\/site\/page"/);
    assert.match(toHtmlString('/content/dam/site/image.png'), /browser\.html\/content\/dam\/site\/image\.png"/);

    await readUserData(
        ws.writeScript(
            'remote-browser.mjs',
            `export const settings = { url: 'https://author.example', path: '/content', crxBase: 'https://tools.example/browser#' };`,
        ),
    );
    assert.match(toHtmlString('/content/site/page'), /href="https:\/\/tools\.example\/browser#\/content\/site\/page"/);
});
