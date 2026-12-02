import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers.ts';

const { Node } = await load<typeof import('../src/processor/node.ts')>('processor/node');

function samplePage() {
    return new Node('/content/p', {
        'jcr:primaryType': 'cq:Page',
        'jcr:content': {
            'jcr:primaryType': 'cq:PageContent',
            'jcr:title': 'Home',
            'cq:template': '/conf/t',
            root: {
                'sling:resourceType': 'x/a',
                text: 'hello <b>',
                tags: ['one', 'two'],
                child: { 'sling:resourceType': 'x/b', videoID: 'abc' },
            },
            other: { 'sling:resourceType': 'x/a' },
        },
    });
}

test('type checks: page, node and property', () => {
    const page = samplePage();
    assert.equal(page.is('page'), true);
    assert.equal(page.is('cq:Page'), true);
    assert.equal(page.is('asset'), false);
    assert.equal(page.is('node'), true);
    assert.equal(page.is('property'), false);
    const prop = page.findProperty((p) => p.getName() === 'text');
    assert.ok(prop && !Array.isArray(prop));
    assert.equal(prop.is('property'), true);
    assert.equal(prop.is('node'), false);
});

test('page/asset accessors read from jcr:content', () => {
    const page = samplePage();
    assert.equal(page.getTitle(), 'Home');
    assert.equal(page.getTemplate(), '/conf/t');
    assert.equal(page.getPrimaryType(), 'cq:Page');
    assert.equal(page.get('root.text'), 'hello <b>');
    assert.equal(page.get('root/child/videoID'), 'abc');
    assert.equal(page.get('missing/deeper'), null);
});

test('findNodes searches below jcr:content in document order', () => {
    const page = samplePage();
    const paths = page.findNodes((n) => n.getResourceType() === 'x/a').map((n) => n.getPath());
    assert.deepEqual(paths, ['/content/p/jcr:content/root', '/content/p/jcr:content/other']);
});

test('findProperties yields one node per multi-value element', () => {
    const page = samplePage();
    const tags = page.findProperties((p) => p.getName().startsWith('tags'));
    assert.deepEqual(
        tags.map((p) => p.getPath()),
        ['/content/p/jcr:content/root@tags[0]', '/content/p/jcr:content/root@tags[1]'],
    );
    assert.deepEqual(
        tags.map((p) => p.getName()),
        ['tags[0]', 'tags[1]'],
    );
    assert.deepEqual(
        tags.map((p) => p.getValue()),
        ['one', 'two'],
    );
});

test('findNode/findProperty return the first match or undefined', () => {
    const page = samplePage();
    const node = page.findNode((n) => n.getResourceType() === 'x/b');
    assert.ok(node && !Array.isArray(node));
    assert.equal(node.getPath(), '/content/p/jcr:content/root/child');
    assert.equal(
        page.findNode((n) => n.getResourceType() === 'nope'),
        undefined,
    );
});

test('containsText works for strings, regexps and properties', () => {
    const page = samplePage();
    assert.equal(page.containsText('hello'), true);
    assert.equal(page.containsText(/HELLO/i), true);
    assert.equal(page.containsText('absent'), false);
    assert.ok(page.containsProperty('text', 'hel'));
    assert.ok(!page.containsProperty('text', 'hel', 'eq'));
    assert.ok(page.containsProperty('*', 'abc'));
});

test('getValue: escapeHtml, highlight, wrapIn; objects are JSON-stringified', () => {
    const page = samplePage();
    const text = page.findProperty((p) => p.getName() === 'text');
    assert.ok(text && !Array.isArray(text));
    assert.equal(text.getValue(), 'hello <b>');
    assert.equal(text.getValue({ escapeHtml: true }), 'hello &lt;b&gt;');
    assert.equal(text.getValue({ highlight: /hello/ }), '<mark>hello</mark> <b>');
    assert.equal(text.getValue({ wrapIn: 'code' }), '<code>hello <b></code>');
    assert.equal(text.getValue({ wrapIn: '<code class="x"></code>' }), '<code class="x">hello <b></code>');
    const child = new Node('/content/p/jcr:content/x', { a: 1 });
    assert.equal(child.getValue(), JSON.stringify({ a: 1 }, null, 2));
});

test('getChildren and getChild (single segment)', () => {
    const page = samplePage();
    const root = page.getChild('root');
    assert.ok(root);
    assert.equal(root.getPath(), '/content/p/root');
    assert.deepEqual(
        root.getChildren().map((c) => c.getPath()),
        ['/content/p/root/child'],
    );
    assert.equal(page.getChild('absent'), null);
});

test('getParent of a nested node drops jcr:content from the path', () => {
    const page = samplePage();
    const child = page.findNode((n) => n.getResourceType() === 'x/b');
    assert.ok(child && !Array.isArray(child));
    assert.equal(child.getParent()?.getPath(), '/content/p/root');
    assert.equal(child.getPage()?.getPath(), '/content/p');
});

test('visit dispatches by function name: page, then node, then children', () => {
    const page = samplePage();
    const calls: string[] = [];
    page.visit(
        function page() {
            calls.push('page');
        },
        function node(n) {
            calls.push('node:' + n.getPath());
        },
        function property(p) {
            calls.push('prop:' + p.getName());
        },
    );
    assert.deepEqual(calls.slice(0, 3), ['page', 'node:/content/p', 'prop:jcr:primaryType']);
    assert.ok(calls.includes('node:/content/p/jcr:content/root/child'));
    assert.ok(calls.includes('prop:tags[1]'));
});

test('a result other than undefined stops the descent', () => {
    const page = samplePage();
    const calls: string[] = [];
    const result = page.visit(
        function page() {
            return 'stop';
        },
        function node(n) {
            calls.push(n.getPath());
        },
    );
    assert.equal(result, 'stop');
    assert.deepEqual(calls, []);
});

test('nested pages inside jcr:content are not traversed', () => {
    const outer = new Node('/content/outer', {
        'jcr:primaryType': 'cq:Page',
        'jcr:content': {
            'jcr:primaryType': 'cq:PageContent',
            inner: { 'jcr:primaryType': 'cq:Page', secret: 'x' },
        },
    });
    assert.equal(
        outer.findProperty((p) => p.getName() === 'secret'),
        undefined,
    );
});

test('guessType', () => {
    const guess = Node.guessType;
    assert.equal(guess('/content/a', {}), 'cq:Page');
    assert.equal(guess('/content/dam/x.png', {}), 'dam:Asset');
    assert.equal(guess('/content/a/jcr:content', {}), 'cq:PageContent');
    assert.equal(guess('/content/dam/a/jcr:content', {}), 'dam:AssetContent');
    assert.equal(guess('/x', {}), 'nt:unstructured');
    assert.equal(guess('/x', { 'jcr:primaryType': 'dam:AssetContent' }), 'dam:Asset');
    assert.equal(guess('/x', { 'jcr:primaryType': 'cq:PageContent' }), 'cq:Page');
});

test('set mutates the content object in memory', () => {
    const page = samplePage();
    page.set('root.text', 'changed');
    assert.equal(page.get('root/text'), 'changed');
});

test('isActivated reads cq:lastReplicationAction', () => {
    const page = new Node('/content/a', {
        'jcr:primaryType': 'cq:Page',
        'jcr:content': { 'cq:lastReplicationAction': 'Activate' },
    });
    assert.equal(page.isActivated(), true);
    assert.equal(samplePage().isActivated(), false);
});

test('isPublished is an activated, non-redirected page, and subclasses can override both checks', () => {
    const content = (props: Record<string, string>) => ({
        'jcr:primaryType': 'cq:Page',
        'jcr:content': { 'cq:lastReplicationAction': 'Activate', ...props },
    });
    const live = new Node('/content/a', content({}));
    const redirect = new Node('/content/b', content({ 'cq:redirectTarget': '/content/a' }));
    assert.equal(live.isPublished(), true);
    assert.equal(live.isRedirected(), false);
    assert.equal(redirect.isRedirected(), true);
    assert.equal(redirect.isPublished(), false);
    assert.equal(samplePage().isPublished(), false);

    class Custom extends Node {
        override isRedirected(): boolean {
            return !!this.get('altTarget');
        }
        override isPublished(): boolean {
            return super.isPublished() && !this.path.includes('/test/');
        }
    }
    assert.equal(new Custom('/content/b', content({ 'cq:redirectTarget': '/x' })).isPublished(), true);
    assert.equal(new Custom('/content/c', content({ altTarget: '/x' })).isPublished(), false);
    assert.equal(new Custom('/content/test/d', content({})).isPublished(), false);
});
