// noinspection HtmlUnknownTarget

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWorkspace } from './helpers.ts';

// Runs every script in script/samples through the real runner (src/app.ts --no-open), offline, against a small
// WKND-like content cache. A local mock server stands in for AEM: it answers the login and the asset checks of
// broken-asset-links, and records every request so the other samples can be shown to make none.
// The scripts run from a temporary copy that has the pristine WKND setup (test/fixtures/samples-setup.ts) instead of
// script/samples/_setup.ts, which users edit for their own site. The copy sits two levels below the repository
// root, like script/samples, so the scripts' relative `../../src/api.ts` imports still resolve.

const SAMPLES_DIR = new URL('./.samples-run/', import.meta.url);
rmSync(SAMPLES_DIR, { recursive: true, force: true });
mkdirSync(SAMPLES_DIR);
cpSync(new URL('../script/samples/', import.meta.url), SAMPLES_DIR, {
    recursive: true,
    filter: (source) => !source.endsWith('_setup.ts'),
});
cpSync(new URL('./fixtures/samples-setup.ts', import.meta.url), new URL('_setup.ts', SAMPLES_DIR));
after(() => rmSync(SAMPLES_DIR, { recursive: true, force: true }));
const HOST = '127.0.0.1';

const C = {
    button: 'wknd/components/button',
    byline: 'wknd/components/byline',
    carousel: 'wknd/components/carousel',
    container: 'wknd/components/container',
    image: 'wknd/components/image',
    page: 'wknd/components/page',
    teaser: 'wknd/components/teaser',
    text: 'wknd/components/text',
    title: 'wknd/components/title',
};
const LANDING = '/conf/wknd/settings/wcm/templates/landing-page-template';
const ARTICLE = '/conf/wknd/settings/wcm/templates/article-page-template';

const ws = createWorkspace();
const page = (props: Record<string, unknown>) => ({
    'jcr:primaryType': 'cq:PageContent',
    'sling:resourceType': C.page,
    'cq:lastModified': 'Mon Jan 06 2025 10:00:00 GMT+0000',
    ...props,
});
const asset = (format: string, size: number, props: Record<string, unknown> = {}) => ({
    'jcr:primaryType': 'dam:AssetContent',
    'cq:lastReplicationAction': 'Activate',
    metadata: { 'dc:format': format, 'dam:size': size, ...props },
});

ws.putContent(
    HOST,
    'content/wknd/us/en',
    page({
        'jcr:title': 'WKND Adventures',
        'cq:template': LANDING,
        'cq:lastReplicationAction': 'Activate',
        'cq:featuredimage': { fileReference: '/content/dam/wknd/en/home.jpg' },
        root: {
            'sling:resourceType': C.container,
            container: {
                'sling:resourceType': C.container,
                title: { 'sling:resourceType': C.title, 'jcr:title': 'Welcome' },
                button: {
                    'sling:resourceType': C.button,
                    'jcr:title': 'Explore',
                    linkURL: '/content/wknd/us/en/magazine/ski-touring',
                },
                image: { 'sling:resourceType': C.image, fileReference: '/content/dam/wknd/en/home.jpg', alt: 'Peaks' },
                text: {
                    'sling:resourceType': C.text,
                    text: '<p>Partner: <a href="http://partner.example.com">site</a>, <a href="/content/dam/wknd/en/missing.pdf">guide</a></p>',
                },
                carousel: { 'sling:resourceType': C.carousel, item1: { 'sling:resourceType': C.teaser } },
            },
        },
    }),
);
ws.putContent(
    HOST,
    'content/wknd/us/en/magazine',
    page({
        'jcr:title': 'Magazine',
        'cq:template': LANDING,
        'cq:lastReplicationAction': 'Activate',
        'cq:featuredimage': { fileReference: '/content/dam/wknd/en/ski.jpg' },
        root: {
            'sling:resourceType': C.container,
            container: {
                'sling:resourceType': C.container,
                par: {
                    'sling:resourceType': 'wcm/foundation/components/parsys',
                    title: { 'sling:resourceType': C.title, 'jcr:title': 'Latest' },
                    button: {
                        'sling:resourceType': C.button,
                        'jcr:title': 'Read more',
                        linkURL: '/content/wknd/us/en/magazine/ski-touring',
                    },
                },
            },
        },
    }),
);
ws.putContent(
    HOST,
    'content/wknd/us/en/magazine/ski-touring',
    page({
        'jcr:title': 'Ski Touring',
        'cq:template': ARTICLE,
        'cq:lastReplicationAction': 'Activate',
        'cq:featuredimage': { fileReference: '/content/dam/wknd/en/ski.jpg' },
        root: {
            'sling:resourceType': 'wcm/foundation/components/responsivegrid',
            title: { 'sling:resourceType': C.title, 'jcr:title': 'Ski touring' },
            button: { 'sling:resourceType': C.button, 'jcr:title': 'Not in a container' },
            byline: { 'sling:resourceType': C.byline, name: 'Jane Doe' },
            text: {
                'sling:resourceType': C.text,
                text: '<p>Climb up and ski down</p>',
                'cq:responsive': { default: { width: '12' } },
            },
            image: { 'sling:resourceType': C.image, fileReference: '/content/dam/wknd/en/ski.jpg' },
            decorative: {
                'sling:resourceType': C.image,
                fileReference: '/content/dam/wknd/en/ski.jpg',
                isDecorative: 'true',
            },
            l1: {
                'sling:resourceType': C.container,
                l2: {
                    'sling:resourceType': C.container,
                    l3: {
                        'sling:resourceType': C.container,
                        l4: {
                            'sling:resourceType': C.container,
                            deep: { 'sling:resourceType': C.text, text: 'Deep' },
                        },
                    },
                },
            },
            empty: { 'sling:resourceType': C.container },
        },
    }),
);
ws.putContent(
    HOST,
    'content/wknd/us/en/about',
    page({
        'jcr:title': 'About us',
        'cq:template': LANDING,
        'cq:lastReplicationAction': 'Deactivate',
        root: {
            'sling:resourceType': C.container,
            container: {
                'sling:resourceType': C.container,
                text: { 'sling:resourceType': C.text, text: '<p>Lorem ipsum dolor, see http://localhost:4502</p>' },
                title: { 'sling:resourceType': C.title, 'jcr:title': 'Last one' },
            },
        },
    }),
);
ws.putContent(
    HOST,
    'content/wknd/us/en/old-page',
    page({
        'jcr:title': 'Old page',
        'cq:template': LANDING,
        'cq:lastReplicationAction': 'Activate',
        'cq:redirectTarget': '/content/wknd/us/en/magazine',
    }),
);
ws.putContent(
    HOST,
    'content/wknd/us/en/sandbox/draft',
    page({ 'jcr:title': 'Draft', 'cq:template': '/conf/wknd/settings/wcm/templates/sandbox-template' }),
);
ws.putContent(
    HOST,
    'content/dam/wknd/en/home.jpg',
    asset('image/jpeg', 2 * 1024 * 1024, { 'tiff:ImageWidth': 3000, 'tiff:ImageLength': 2000, 'dc:title': 'Home' }),
);
ws.putContent(HOST, 'content/dam/wknd/en/ski.jpg', asset('image/jpeg', 300 * 1024));
ws.putContent(HOST, 'content/dam/wknd/en/guide.pdf', asset('application/pdf', 50 * 1024));

const requests: Array<{ method: string; url: string }> = [];
const server = createServer((req, res) => {
    requests.push({ method: req.method ?? '', url: req.url ?? '' });
    if (req.method === 'POST') {
        res.setHeader('Set-Cookie', 'login-token=test; Path=/');
    } else if (req.url?.startsWith('/content/dam/') && req.url.endsWith('.json')) {
        res.statusCode = req.url.includes('missing') ? 404 : 200;
    }
    res.end('{}');
});
await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
const url = `http://${HOST}:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

async function runSample(file: string): Promise<{ report: string; requests: typeof requests }> {
    requests.length = 0;
    const sample = new URL(file, SAMPLES_DIR).href;
    // Re-exports the sample unchanged and points its settings at the fixture cache and the mock server
    const wrapper = ws.writeScript(
        `run-${file.replace(/\W/g, '-')}.mjs`,
        `import { settings } from ${JSON.stringify(sample)};
Object.assign(settings, ${JSON.stringify({ url, auth: 'test:test', storagePath: ws.dir, cacheOnly: true, maxParallel: 4 })});
delete settings.proxy;
export * from ${JSON.stringify(sample)};
`,
    );
    const child = spawn(process.execPath, [
        fileURLToPath(new URL('../src/app.ts', import.meta.url)),
        wrapper,
        '--no-open',
    ]);
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
    assert.equal(code, 0, output);
    const reportFile = /^(.+\.(?:html|csv))\s*$/m.exec(output)?.[1];
    assert.ok(reportFile, output);
    assert.doesNotMatch(output, /error/i, output);
    return { report: readFileSync(reportFile.trim(), 'utf8'), requests: [...requests] };
}

function assertOffline(result: { requests: typeof requests }): void {
    assert.deepEqual(result.requests, [], 'the sample made network requests');
}

test('T-SAMPLE-COMPONENT-USAGE: counts resource types over all pages', async () => {
    const result = await runSample('component-usage.js');
    assertOffline(result);
    assert.match(result.report, /6 pages/);
    assert.match(result.report, /wknd\/components\/title/);
});

test('T-SAMPLE-TEXT-SEARCH: highlights placeholder text in escaped property values', async () => {
    const result = await runSample('text-search.js');
    assertOffline(result);
    assert.match(result.report, /<code>&lt;p&gt;<mark>Lorem ipsum<\/mark> dolor/);
    assert.doesNotMatch(result.report, /partner\.example\.com/);
});

test('T-SAMPLE-PAGE-INVENTORY: classifies pages in a CSV table', async () => {
    const result = await runSample('page-inventory.js');
    assertOffline(result);
    assert.match(result.report, /^Page,Title,Template,Last modified,State,Public link/m);
    assert.match(result.report, /^\/content\/wknd\/us\/en,WKND Adventures,.*,live,https:\/\/wknd\.site\/us\/en\.html/m);
    assert.match(result.report, /^\/content\/wknd\/us\/en\/about,.*,unpublished,/m);
    assert.match(result.report, /^\/content\/wknd\/us\/en\/old-page,.*,redirect,/m);
    assert.match(result.report, /^\/content\/wknd\/us\/en\/sandbox\/draft,.*,test content,/m);
    assert.match(result.report, /Pages that are not live: 3/);
});

test('T-SAMPLE-LINK-GRAPH: lists referrers with routes and marks orphans', async () => {
    const result = await runSample('link-graph.js');
    assertOffline(result);
    assert.match(result.report, /orphan: no live page links here/);
    assert.match(result.report, /route/);
});

test('T-SAMPLE-PROPERTY-VISITOR: builds a property dictionary per resource type', async () => {
    const result = await runSample('property-visitor.js');
    assertOffline(result);
    assert.match(result.report, /wknd\/components\/image/);
    assert.match(result.report, /fileReference \(3\)/);
    assert.match(result.report, /isDecorative \(1\)/);
});

test('T-SAMPLE-BROKEN-ASSET-LINKS: reports only missing assets, using GET requests', async () => {
    const result = await runSample('broken-asset-links.js');
    assert.match(result.report, /Checking 3 distinct assets/);
    assert.match(result.report, /\/content\/dam\/wknd\/en\/missing\.pdf/);
    assert.match(result.report, /404/);
    assert.doesNotMatch(result.report, /home\.jpg/);
    assert.deepEqual(
        result.requests.filter((r) => r.method !== 'GET').map((r) => r.url),
        ['/libs/granite/core/content/login.html/j_security_check'],
    );
    assert.equal(result.requests.filter((r) => r.method === 'GET').length, 3);
});

test('T-SAMPLE-IMAGES-WITHOUT-ALT: one CSV row per image without alternative text', async () => {
    const result = await runSample('images-without-alt.ts');
    assertOffline(result);
    const rows = result.report.split(/\r?\n/).filter((line) => line.startsWith('/content/'));
    assert.deepEqual(rows, [
        '/content/wknd/us/en/magazine/ski-touring,/content/wknd/us/en/magazine/ski-touring/jcr:content/root/image,/content/dam/wknd/en/ski.jpg,yes',
    ]);
});

test('T-SAMPLE-STRUCTURE-CHECKS: reports every structure rule', async () => {
    const result = await runSample('structure-checks.ts');
    assertOffline(result);
    for (const rule of [
        'No featured image',
        'Carousel with fewer than 2 slides',
        'Empty container',
        'Title with nothing after it',
        'More than 3 nested containers',
    ]) {
        assert.ok(result.report.includes(rule), rule);
    }
});

test('T-SAMPLE-ASSET-REPORT: lists assets with metadata', async () => {
    const result = await runSample('asset-report.ts');
    assertOffline(result);
    assert.match(
        result.report,
        /^\/content\/dam\/wknd\/en\/home\.jpg,image\/jpeg,2048\.0,3000,2000,Home,yes,large image/m,
    );
    assert.match(result.report, /^\/content\/dam\/wknd\/en\/guide\.pdf,application\/pdf,50\.0,/m);
    assert.match(result.report, /Total size: 2\.3 MB/);
});

test('T-SAMPLE-OFFLINE-SCAN: counts templates and formats, honouring excludePath', async () => {
    const result = await runSample('offline-scan.ts');
    assertOffline(result);
    assert.match(result.report, /Templates: 2/);
    assert.match(result.report, /application\/pdf/);
    assert.doesNotMatch(result.report, /sandbox-template/);
});

test('T-SAMPLE-CUSTOM-MODEL: reads articles through the model class', async () => {
    const result = await runSample('custom-model-and-preprocessor.ts');
    assertOffline(result);
    assert.match(result.report, /Jane Doe/);
    assert.match(result.report, /1 min/);
    assert.doesNotMatch(result.report, /About us/);
});

test('T-SAMPLE-COMPONENT-AFTER-COMPONENT: finds a button after a title inside a container', async () => {
    const result = await runSample('component-after-component.ts');
    assertOffline(result);
    assert.match(result.report, /\/content\/wknd\/us\/en\/jcr:content\/root\/container\/button/);
    assert.match(result.report, /\/content\/wknd\/us\/en\/magazine\/jcr:content\/root\/container\/par\/button/);
    assert.doesNotMatch(result.report, /ski-touring\/jcr:content\/root\/button/);
});
