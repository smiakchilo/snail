import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// The walking lister lists DAM assets. A local mock server stands in for AEM
const folder = (extra: Record<string, unknown> = {}) => ({ 'jcr:primaryType': 'sling:Folder', ...extra });
const asset = { 'jcr:primaryType': 'dam:Asset' };
const page = (extra: Record<string, unknown> = {}) => ({ 'jcr:primaryType': 'cq:Page', ...extra });
const tree: Record<string, unknown> = {
    '/content/dam': folder({
        a: folder({ 'x.png': asset, deep: { 'jcr:primaryType': 'sling:OrderedFolder', 'y.pdf': asset } }),
        'top.jpg': asset,
        stray: page(),
        'jcr:content': { 'jcr:primaryType': 'nt:unstructured' },
    }),
    '/content/dam/a': folder({ 'x.png': asset, deep: { 'jcr:primaryType': 'sling:OrderedFolder', 'y.pdf': asset } }),
    '/content/dam/a/deep': { 'jcr:primaryType': 'sling:OrderedFolder', 'y.pdf': asset },
    '/content/dam/top.jpg': asset,
    '/content/site': page({ en: page({ home: page() }), 'jcr:content': { 'jcr:primaryType': 'cq:PageContent' } }),
    '/content/site/en': page({ home: page() }),
    '/content/site/en/home': page(),
    '/content/broken': page({ gone: page(), ok: page() }),
    '/content/broken/ok': page({ leaf: page() }),
    '/content/broken/ok/leaf': { _error: 'denied' },
};
const requested: string[] = [];
const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]?.replace(/\.1\.json$/, '') ?? '';
    requested.push(path);
    const json = tree[path];
    res.statusCode = json ? 200 : 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(json ? JSON.stringify(json) : '');
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
    server.closeAllConnections();
    server.close();
});

const ws = createWorkspace();
const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const { WalkingLister } = await load<typeof import('../src/lister/lister-walk.ts')>('lister/lister-walk');
await readUserData(
    ws.writeScript(
        'walk.mjs',
        `export const settings = ${JSON.stringify({ url: baseUrl, path: ['/content/dam', '/content/site', '/content/broken'], maxParallel: 2, storagePath: ws.dir })};`,
    ),
);

test('under /content/dam assets are listed, folders are traversed but not listed', async () => {
    requested.length = 0;
    assert.deepEqual(await new WalkingLister().prepareList('/content/dam'), [
        '/content/dam/a/deep/y.pdf',
        '/content/dam/a/x.png',
        '/content/dam/top.jpg',
    ]);
    assert.ok(
        !requested.some((p) => p.endsWith('.png') || p.endsWith('.pdf') || p.endsWith('.jpg')),
        'no request per asset',
    );
});

test('a root that is itself an asset is listed; a missing root rejects the listing', async () => {
    assert.deepEqual(await new WalkingLister().prepareList('/content/dam/top.jpg'), ['/content/dam/top.jpg']);
    await assert.rejects(
        new WalkingLister().prepareList('/content/dam/missing'),
        /Error listing.*root could not be read/,
    );
});

test('an unreadable branch is skipped with a warning naming each path and reason', async (t) => {
    const output: string[] = [];
    // Pass writes through: the test runner reports results over this stream too
    const write = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array, ...rest: never[]) => {
        output.push(String(chunk));
        return write(chunk, ...rest);
    });
    const list = await new WalkingLister().prepareList('/content/broken');
    t.mock.restoreAll();
    assert.deepEqual(list, [
        '/content/broken',
        '/content/broken/gone',
        '/content/broken/ok',
        '/content/broken/ok/leaf',
    ]);
    const text = output.join('');
    assert.match(text, /Listing \/content\/broken: 2 resource\(-s\) could not be read/);
    assert.match(text, /Response status 404: \/content\/broken\/gone/);
    assert.match(text, /Unexpected response: \/content\/broken\/ok\/leaf/);
});

test('pages outside the DAM are listed as before: the root and every nested cq:Page', async () => {
    assert.deepEqual(await new WalkingLister().prepareList('/content/site'), [
        '/content/site',
        '/content/site/en',
        '/content/site/en/home',
    ]);
});

test('the listing spinner names the requested path, changing it at most once per interval', async () => {
    const { ListingProgress } = await load<typeof import('../src/lister/lister.ts')>('lister/lister');
    const progress = new ListingProgress(100);
    assert.equal(progress.message(), 'Listing content');
    progress.request('/content/a');
    assert.equal(progress.message(), 'Listing content');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(progress.message(), 'Listing /content/a');
    progress.request('/content/b');
    assert.equal(progress.message(), 'Listing /content/a');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(progress.message(), 'Listing /content/b');
});
