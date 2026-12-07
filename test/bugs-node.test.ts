import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers.ts';

// Defects that the type checker exposed during the TypeScript migration (see docs/BACKLOG.md)
const { Node } = await load<typeof import('../src/processor/node.ts')>('processor/node');
const rm = await load<typeof import('../src/processor/reference-manager.ts')>('processor/reference-manager');
const asset = new Node('/content/dam/a.png', {
    'jcr:primaryType': 'dam:Asset',
    'jcr:content': {
        'jcr:primaryType': 'dam:AssetContent',
        metadata: { 'dc:title': 'x', nested: { deep: 'y' } },
    },
});

test('getChild accepts nested paths', () => {
    const tree = new Node('/x', { a: { good: { 'jcr:primaryType': 'nt:unstructured' }, b: { c: {} } } });
    assert.equal(tree.getChild('a/good')?.getPath(), '/x/a/good');
    assert.equal(tree.getChild('a/b/c')?.getPath(), '/x/a/b/c');
    assert.equal(tree.getChild('a\\b')?.getPath(), '/x/a/b');
    assert.equal(tree.getChild('a/missing'), null);
});

test('containsText does not depend on the state of a reused g-flag RegExp', () => {
    const page = new Node('/content/p', { 'jcr:primaryType': 'cq:Page', 'jcr:content': { text: 'foo' } });
    const pattern = /foo/g;
    assert.equal(page.containsText(pattern), true);
    assert.equal(page.containsText(pattern), true);
    assert.equal(page.findProperty((prop) => prop.containsText(pattern))?.getName(), 'text');
});

test('an @ in an item or node name does not turn it into a property', () => {
    const logo = new Node('/content/dam/logo@2x.png', {
        'jcr:primaryType': 'dam:Asset',
        'jcr:content': {
            'jcr:primaryType': 'dam:AssetContent',
            metadata: { 'dc:title': 'Logo' },
            renditions: { 'img@2x': { 'jcr:title': 'Retina', tags: ['a', 'b'] } },
        },
    });
    assert.equal(logo.is('property'), false);
    assert.equal(logo.is('asset'), true);
    assert.equal(logo.getName(), 'logo@2x.png');
    assert.deepEqual(
        logo.getChildren().map((child) => child.getPath()),
        ['/content/dam/logo@2x.png/metadata', '/content/dam/logo@2x.png/renditions'],
    );
    assert.deepEqual(
        logo.findNodes(() => true).map((n) => n.getName()),
        ['jcr:content', 'metadata', 'renditions', 'img@2x'],
    );

    const retina = logo.findNode((n) => n.getName() === 'img@2x');
    assert.ok(retina);
    assert.equal(retina.is('property'), false);
    assert.equal(retina.getParent()?.getPath(), '/content/dam/logo@2x.png/renditions');

    const title = retina.findProperty((p) => p.getName() === 'jcr:title');
    assert.ok(title);
    assert.equal(title.is('property'), true);
    assert.equal(title.getParent()?.getName(), 'img@2x');
    assert.equal(title.getAncestor(2)?.getName(), 'renditions');
    const tags = retina.findProperties((p) => p.getName().startsWith('tags'));
    assert.deepEqual(
        tags.map((p) => p.getName()),
        ['tags[0]', 'tags[1]'],
    );

    const seen: string[] = [];
    logo.visit(
        function node(n) {
            seen.push('node:' + n.getName());
        },
        function property(p) {
            seen.push('property:' + p.getName());
        },
    );
    assert.ok(seen.includes('node:img@2x') && seen.includes('property:jcr:title'));
    assert.ok(!seen.includes('property:2x.png') && !seen.includes('node:2x'));
});

test('a property node built by hand is still recognised by its @ path', () => {
    assert.equal(new Node('/p@a', 'x').is('property'), true);
    assert.equal(new Node('/p@a', 'x').getName(), 'a');
    assert.equal(new Node('/p@a', 0).is('property'), true);
    assert.equal(new Node('/p@a', null).is('property'), true);
});

test('getValue({ escapeHtml }) escapes &, < and > in strings and in the JSON text of objects', () => {
    const text = new Node('/p@t', 'Tom & <b>Jerry</b> &lt;');
    assert.equal(text.getValue(), 'Tom & <b>Jerry</b> &lt;');
    assert.equal(text.getValue({ escapeHtml: true }), 'Tom &amp; &lt;b&gt;Jerry&lt;/b&gt; &amp;lt;');
    assert.equal(
        text.getValue({ escapeHtml: true, highlight: 'jerry', wrapIn: 'code' }),
        '<code>Tom &amp; &lt;b&gt;<mark>Jerry</mark>&lt;/b&gt; &amp;lt;</code>',
    );
    // The highlight matches the text as it is, not its escaped form
    assert.equal(
        text.getValue({ escapeHtml: true, highlight: /Tom & <b>/ }),
        '<mark>Tom &amp; &lt;b&gt;</mark>Jerry&lt;/b&gt; &amp;lt;',
    );
    assert.equal(
        new Node('/p@t', 'a<a<').getValue({ escapeHtml: true, highlight: /</g }),
        'a<mark>&lt;</mark>a<mark>&lt;</mark>',
    );
    assert.equal(new Node('/p@t', 'a<a<').getValue({ escapeHtml: true, highlight: /</ }), 'a<mark>&lt;</mark>a&lt;');

    const object = new Node('/p/o', { note: '<script>&' });
    assert.equal(object.getValue(), JSON.stringify({ note: '<script>&' }, null, 2));
    assert.equal(object.getValue({ escapeHtml: true }), '{\n  "note": "&lt;script&gt;&amp;"\n}');
    assert.equal(new Node('/p@n', 5).getValue({ escapeHtml: true }), 5);
});

test('getParent/getAncestor work for assets', () => {
    const deep = asset.findNode((n) => n.getName() === 'nested');
    assert.ok(deep);
    assert.equal(deep.getParent()?.getPath(), '/content/dam/a.png/metadata');
    assert.equal(deep.getAncestor(2), null);
});

test('find/findProperty return a node, also for multi-value elements', () => {
    const page = new Node('/c/p', { 'jcr:primaryType': 'cq:Page', 'jcr:content': { tags: ['a', 'b'], title: 't' } });
    const first = page.findProperty((p) => p.getName().startsWith('tags'));
    assert.ok(first && !Array.isArray(first));
    assert.equal(first.getName(), 'tags[0]');
    assert.equal(page.findProperties((p) => p.getName().startsWith('tags')).length, 2);
});

test('async visitors on multi-value elements are awaited by completeVisitors', async () => {
    const seen: string[] = [];
    new Node('/x', { tags: ['a', 'b'] }).visit(async function property(p) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        seen.push(p.getName());
    });
    await Node.completeVisitors();
    assert.deepEqual(seen, ['tags[0]', 'tags[1]']);
});

test('property nodes have no content object: get/getChild/set/getResourceType do not read the node itself', () => {
    const prop = new Node('/c/p/jcr:content@title', 'hello');
    assert.equal(prop.getContentObject(), null);
    assert.equal(prop.get('path'), null);
    assert.equal(prop.getChild('value'), null);
    assert.equal(prop.getResourceType(), undefined);
    prop.set('extra', 1);
    assert.equal((prop as unknown as Record<string, unknown>)['extra'], undefined);
});

test('nodes with a null value do not crash the accessors', () => {
    const empty = new Node('/c/p', { 'jcr:primaryType': 'cq:Page' });
    assert.equal(
        empty.findNode((n) => n.getResourceType() === 'x'),
        undefined,
    );
    assert.equal(empty.getTitle(), undefined);
    assert.equal(new Node('/c/n', null).getResourceType(), undefined);
});

test('containsText and find return plain values for unusable input', () => {
    const prop = new Node('/p@a', '');
    assert.equal(prop.containsText('x'), false);
    assert.equal(asset.find(undefined as never), undefined);
});

test('a string highlight marks all occurrences, case-insensitively', () => {
    const prop = new Node('/p@a', 'Hello hello');
    assert.equal(prop.getValue({ highlight: 'hel' }), '<mark>Hel</mark>lo <mark>hel</mark>lo');
});

test('nodes derived from a model instance keep its class', () => {
    class Model extends Node {
        custom() {
            return 1;
        }
    }
    type AnyNode = InstanceType<typeof Node>;
    const page = new Model('/content/p', {
        'jcr:primaryType': 'cq:Page',
        'jcr:content': {
            'jcr:primaryType': 'cq:PageContent',
            title: 'T',
            tags: ['a', 'b'],
            root: { 'jcr:primaryType': 'nt:unstructured', child: { 'jcr:primaryType': 'nt:unstructured' } },
        },
    });
    const deep = page.findNode((n) => n.getName() === 'child');
    const derived: Record<string, AnyNode | null | undefined> = {
        findNode: deep,
        findNodes: page.findNodes(() => true)[0],
        findProperty: page.findProperty((p) => p.getName() === 'title'),
        findProperties: page.findProperties((p) => p.getName().startsWith('tags'))[1],
        find: page.find(() => true),
        findAll: page.findAll(() => true)[0],
        getChild: page.getChild('root/child'),
        getChildren: page.getChildren()[0],
        getParent: deep?.getParent(),
    };
    for (const [method, node] of Object.entries(derived)) {
        assert.ok(node, method);
        assert.ok(node instanceof Model, `${method} keeps the model class`);
        assert.equal((node as Model).custom(), 1, method);
    }
    const seen: boolean[] = [];
    page.visit(function node(n: AnyNode) {
        seen.push(n instanceof Model);
    });
    assert.ok(seen.length > 0 && seen.every(Boolean), 'framework descent');
    const kinds: boolean[] = [];
    page.visit(function property(n: AnyNode) {
        kinds.push(n instanceof Model);
    });
    assert.ok(kinds.length > 0 && kinds.every(Boolean), 'property nodes incl. multi-value elements');
    assert.equal(new Node('/x', { a: { b: {} } }).getChild('a')?.constructor, Node, 'base Node stays base Node');
});

test('reference options passed by the caller are not mutated', async () => {
    const options = { maxResults: 1 };
    const filter = () => true;
    const page = new Node('/c/p', { 'jcr:primaryType': 'cq:Page' });
    rm.default().begin(true);
    void page.listReferences(filter, options);
    assert.deepEqual(options, { maxResults: 1 });
});
