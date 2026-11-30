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
[n1, n2, n3, n4, n5, n6].forEach((p) => rm.default().checkIn(p));

// Only one reference query per page: a second call for the same path orphans the first (KI-02)
const directRefs = n2.findReferences({ maxDepth: 0 });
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

test('filter and obtainedVia', async () => {
    const [found] = await filtered;
    assert.ok(found);
    assert.equal(found.getPath(), '/content/n5');
    assert.ok(Array.isArray(found.obtainedVia) && found.obtainedVia.length > 0);
    assert.match(String(found.obtainedVia[0]), /\/content\/n4.*link/);
});
