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

test('T-REFS-MULTI-CALL-SAME-PATH: every call for the same page settles', async () => {
    assert.deepEqual(
        (await sameReferences).map((r) => r.getPath()),
        ['/content/n3'],
    );
    assert.deepEqual(
        (await sameReferrers).map((r) => r.getPath()),
        ['/content/n1'],
    );
});

test('T-REFS-NON-PAGE-NODE: components and unscanned pages resolve with an empty result', async () => {
    assert.deepEqual(await componentRefs, []);
    assert.equal(await componentReferrer, undefined);
    assert.deepEqual(await unscannedRefs, []);
});

test('T-REFS-LATE-CALL: a call after finalize() resolves with an empty result', async () => {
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

test('T-REFS-NOT-ENABLED: a call while the graph is off is rejected with a clear error', async () => {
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

test('KI-35: obtainedVia names the page holding each link, and repeated deep queries give the same chains', async () => {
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

test('filter and obtainedVia', async () => {
    const [found] = await filtered;
    assert.ok(found);
    assert.equal(found.getPath(), '/content/n5');
    assert.ok(Array.isArray(found.obtainedVia) && found.obtainedVia.length > 0);
    assert.match(String(found.obtainedVia[0]), /\/content\/n4.*link/);
});
