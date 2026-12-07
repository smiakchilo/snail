import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers.ts';

const { Node } = await load<typeof import('../src/processor/node.ts')>('processor/node');
const rm = await load<typeof import('../src/processor/reference-manager.ts')>('processor/reference-manager');

function page(path: string, content: Record<string, unknown>) {
    return new Node(path, {
        'jcr:primaryType': 'cq:Page',
        'jcr:content': { 'jcr:primaryType': 'cq:PageContent', ...content },
    });
}

// n1 -> n2 -> n3 -> n4 -> (n1, n5); n5 -> n5; n6 has no links
const n1 = page('/content/n1', { link: '/content/n2' });
const n2 = page('/content/n2', { link: '/content/n3' });
const n3 = page('/content/n3', { link: '/content/n4' });
const n4 = page('/content/n4', { link: '/content/n1 /content/n5' });
const n5 = page('/content/n5', { link: '/content/n5' });
const n6 = page('/content/n6', { text: 'no links' });
rm.default().begin(true);
[n1, n2, n3, n4, n5, n6].forEach((p) => rm.default().checkIn(p));

const component = new Node('/content/n2/jcr:content/par', { 'jcr:primaryType': 'nt:unstructured' });
const unscanned = page('/content/unscanned', { link: '/content/n2' });
const directRefs = n2.findReferences({ maxDepth: 0 });
const sameReferences = n2.findReferences({ maxDepth: 0 });
const sameReferrers = n2.findReferrers({ maxDepth: 0 });
const componentRefs = component.findReferences();
const componentReferrer = component.findReferrer();
const unscannedRefs = unscanned.findReferences();
const referrers = n3.findReferrers();
const firstReferrer = n1.findReferrer();
const noRefs = n6.findReferences();
const filtered = n4.findReferences((r) => r.getPath() === '/content/n5');
rm.default().finalize();

test('direct references (maxDepth 0)', async () => {
    assert.deepEqual(
        (await directRefs).map((r) => r.getPath()),
        ['/content/n3'],
    );
});

test('every call for the same page settles', async () => {
    assert.deepEqual(
        (await sameReferences).map((r) => r.getPath()),
        ['/content/n3'],
    );
    assert.deepEqual(
        (await sameReferrers).map((r) => r.getPath()),
        ['/content/n1'],
    );
});

test('components and unscanned pages resolve with an empty result', async () => {
    assert.deepEqual(await componentRefs, []);
    assert.equal(await componentReferrer, undefined);
    assert.deepEqual(await unscannedRefs, []);
});

test('a call after finalize() resolves with an empty result', async () => {
    assert.deepEqual(await n2.findReferences(), []);
    assert.equal(await n2.findReferrer(), undefined);
    rm.default().begin(true);
    const x = page('/content/x', { link: '/content/y' });
    rm.default().checkIn(x);
    rm.default().checkIn(page('/content/y', { text: 'end' }));
    const next = x.findReferences();
    rm.default().finalize();
    assert.deepEqual(
        (await next).map((r) => r.getPath()),
        ['/content/y'],
    );
});

test('a call while the graph is off is rejected with a clear error', async () => {
    rm.default().begin(false);
    await assert.rejects(n2.findReferences(), /not enabled.*references: true/);
    await assert.rejects(n2.findReferrer(), /not enabled/);
});

test('referrers are found transitively with the default depth', async () => {
    const paths = (await referrers).map((r) => r.getPath());
    assert.equal(paths[0], '/content/n2');
    assert.ok(paths.includes('/content/n1'));
    assert.ok(!paths.includes('/content/n3'));
});

test('findReferrer returns the first referrer', async () => {
    assert.equal((await firstReferrer)?.getPath(), '/content/n4');
});

test('a page without links has no references', async () => {
    assert.deepEqual(await noRefs, []);
});

test('obtainedVia names the page holding each link, and repeated deep queries give the same chains', async () => {
    rm.default().begin(true);
    [n1, n2, n3, n4, n5, n6].forEach((p) => rm.default().checkIn(p));
    const first = n1.findReferences();
    const second = n1.findReferences();
    const upstream = n4.findReferrers();
    rm.default().finalize();
    const chains = async (found: Promise<Array<InstanceType<typeof Node>>>) =>
        (await found).map((r) => [r.getPath(), (r.obtainedVia ?? []).map(String)]);

    assert.deepEqual(await chains(first), await chains(second));
    const toN4 = (await chains(first)).find(([path]) => path === '/content/n4');
    assert.deepEqual(toN4?.[1], [
        '/content/n1 jcr:content@link',
        '/content/n2 jcr:content@link',
        '/content/n3 jcr:content@link',
    ]);
    const fromN1 = (await chains(upstream)).find(([path]) => path === '/content/n1');
    assert.deepEqual(fromN1?.[1], [
        '/content/n1 jcr:content@link',
        '/content/n2 jcr:content@link',
        '/content/n3 jcr:content@link',
    ]);
});

test('link extraction keeps dots in names, strips page suffixes only, and ignores trailing punctuation', async () => {
    rm.default().begin(true);
    const home = page('/content/o/home', {
        links: [
            '/content/dam/o/b.pdf',
            '/content/o/about.html?x=1',
            '/content/o/en.model.json',
            '/content/o/about.2.json',
            '/content/o/v1.5',
            'see /content/dam/o/c.png.',
            '/content/dam/o/data.json',
            '/content/dam/o/d.html',
        ].join(' '),
    });
    const asset = (path: string) =>
        new Node(path, {
            'jcr:primaryType': 'dam:Asset',
            'jcr:content': { 'jcr:primaryType': 'dam:AssetContent' },
        });
    const known = [
        ...['/content/o/about', '/content/o/en', '/content/o/v1.5', '/content/dam/o/d'].map((p) => page(p, {})),
        ...['/content/dam/o/b.pdf', '/content/dam/o/c.png', '/content/dam/o/data.json'].map(asset),
    ];
    [home, ...known].forEach((p) => rm.default().checkIn(p));
    const found = home.findReferences({ maxDepth: 0 });
    rm.default().finalize();
    assert.deepEqual(
        (await found).map((r) => r.getPath()),
        [
            '/content/dam/o/b.pdf',
            '/content/o/about',
            '/content/o/en',
            '/content/o/v1.5',
            '/content/dam/o/c.png',
            '/content/dam/o/data.json',
            '/content/dam/o/d',
        ],
    );
});

test('references and referrers come nearest first, in document order within a level', async () => {
    rm.default().begin(true);
    const a = page('/content/o/a', { links: '/content/o/b /content/o/e' });
    const b = page('/content/o/b', { links: '/content/o/d' });
    const d = page('/content/o/d', { links: '/content/o/f' });
    const e = page('/content/o/e', {});
    const f = page('/content/o/f', {});
    [a, b, d, e, f].forEach((p) => rm.default().checkIn(p));
    const references = a.findReferences();
    const first = a.findReference();
    const referrers = f.findReferrers();
    rm.default().finalize();
    assert.deepEqual(
        (await references).map((r) => r.getPath()),
        ['/content/o/b', '/content/o/e', '/content/o/d', '/content/o/f'],
    );
    assert.equal((await first)?.getPath(), '/content/o/b');
    assert.deepEqual(
        (await referrers).map((r) => r.getPath()),
        ['/content/o/d', '/content/o/b', '/content/o/a'],
    );
});

test('findReference and findReferrer accept options after the filter', async () => {
    rm.default().begin(true);
    const p = page('/content/o/p', { links: '/content/o/q' });
    const q = page('/content/o/q', { links: '/content/o/r' });
    const r = page('/content/o/r', {});
    [p, q, r].forEach((n) => rm.default().checkIn(n));
    const isR = (n: InstanceType<typeof Node>) => n.getPath() === '/content/o/r';
    const unlimited = p.findReference(isR);
    const limited = p.findReference(isR, { maxDepth: 1 });
    const referrerUnlimited = r.findReferrer((n) => n.getPath() === '/content/o/p');
    const referrerLimited = r.findReferrer((n) => n.getPath() === '/content/o/p', { maxDepth: 1 });
    rm.default().finalize();
    assert.equal((await unlimited)?.getPath(), '/content/o/r');
    assert.equal(await limited, undefined);
    assert.equal((await referrerUnlimited)?.getPath(), '/content/o/p');
    assert.equal(await referrerLimited, undefined);
});

test('filter and obtainedVia', async () => {
    const [found] = await filtered;
    assert.ok(found);
    assert.equal(found.getPath(), '/content/n5');
    assert.ok(Array.isArray(found.obtainedVia) && found.obtainedVia.length > 0);
    assert.match(String(found.obtainedVia[0]), /\/content\/n4.*link/);
});
