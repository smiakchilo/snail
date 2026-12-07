import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { createWorkspace, load } from './helpers.ts';

// Both cache drivers keep the same promises, so the same cases run for each of them
const ws = createWorkspace();
const host = 'fixture.local';
const root = '/content/contract';

const { readUserData } = await load<typeof import('../src/user.ts')>('user');
const cache = await load<typeof import('../src/cache/cache.ts')>('cache/cache');
const user = await readUserData(
    ws.writeScript(
        'settings.mjs',
        `export const settings = ${JSON.stringify({ url: `http://${host}`, path: root, storagePath: ws.dir, maxParallel: 2 })};`,
    ),
);
assert.ok(user);

const DAY = 24 * 3600 * 1000;
const page = { 'jcr:primaryType': 'cq:PageContent', 'jcr:title': 'Title' };

for (const driver of ['file', 'db', 'db-gzip'] as const) {
    const dir = `${root}/${driver}`;
    const withDriver = () => {
        cache.selectCacheDriver(driver);
        return cache.contentCache();
    };

    test(`T-CACHE-CONTRACT-${driver}: a missing item is null, a stored one comes back parsed`, async () => {
        const store = withDriver();
        assert.equal(store.driver, driver);
        assert.equal(await store.readItem(`${dir}/missing`), null);
        store.writeItem(`${dir}/json`, page);
        assert.deepEqual(await store.readItem(`${dir}/json`), page);
        store.writeItem(`${dir}/text`, 'not json at all');
        assert.equal(await store.readItem(`${dir}/text`), 'not json at all');
        store.writeItem(`${dir}/empty`, '');
        assert.deepEqual(await store.readItem(`${dir}/empty`), {});
        store.writeItem(`${dir}/json`, { ...page, 'jcr:title': 'Newer' });
        assert.deepEqual(await store.readItem(`${dir}/json`), { ...page, 'jcr:title': 'Newer' }, 'a write replaces');
    });

    test(`T-CACHE-CONTRACT-${driver}: maxAge expires an item and a hit does not refresh its age`, async () => {
        const store = withDriver();
        store.writeItem(`${dir}/aging`, page);
        mock.timers.enable({ apis: ['Date'], now: Date.now() });
        try {
            mock.timers.tick(DAY / 2);
            assert.deepEqual(await store.readItem(`${dir}/aging`, '1d'), page);
            mock.timers.tick(DAY / 2 + 3600 * 1000);
            assert.equal(await store.readItem(`${dir}/aging`, '1d'), null, 'older than a day since the write');
            assert.deepEqual(await store.readItem(`${dir}/aging`), page, 'without maxAge the item is still there');
        } finally {
            mock.timers.reset();
        }
    });

    test(`T-CACHE-CONTRACT-${driver}: a legacy { _error } entry is returned as it is`, async () => {
        const store = withDriver();
        store.writeItem(`${dir}/legacy`, { _error: 'old failure' });
        assert.deepEqual(await store.readItem(`${dir}/legacy`, '1d'), { _error: 'old failure' });
    });

    test(`T-CACHE-CONTRACT-${driver}: awkward names stay apart and are listed with their real paths`, async () => {
        const store = withDriver();
        const names = ['my file', 'my:file', 'my-file', 'файл', 'ファイル', 'a b/c d'];
        names.forEach((name, index) => store.writeItem(`${dir}/names/${name}`, { ...page, index }));
        for (const [index, name] of names.entries()) {
            assert.deepEqual(await store.readItem(`${dir}/names/${name}`), { ...page, index }, name);
        }
        assert.deepEqual(
            (await store.listItems(`${dir}/names`)).sort(),
            names.map((name) => `${dir}/names/${name}`).sort(),
        );
    });

    test(`T-CACHE-CONTRACT-${driver}: listItems covers the root and its subtree, not look-alike siblings`, async () => {
        const store = withDriver();
        for (const name of ['a', 'a/b', 'a/b/c', 'ab', 'a-b', 'a0']) {
            store.writeItem(`${dir}/tree/${name}`, page);
        }
        assert.deepEqual((await store.listItems(`${dir}/tree/a`)).sort(), [
            `${dir}/tree/a`,
            `${dir}/tree/a/b`,
            `${dir}/tree/a/b/c`,
        ]);
    });

    test(`T-CACHE-CONTRACT-${driver}: an item path that climbs out of the cache is rejected`, async () => {
        const store = withDriver();
        const hostile = `${dir}/../../../../../../../ki28-outside`;
        await assert.rejects(store.readItem(hostile));
        assert.throws(() => store.writeItem(hostile, page));
    });

    test(`T-CACHE-CONTRACT-${driver}: lists round-trip and expire`, () => {
        const store = withDriver();
        assert.equal(store.readList(`${dir}/list`, '1d'), null);
        const items = [`${dir}/list/a`, `${dir}/list/b`];
        store.writeList(`${dir}/list`, items);
        assert.deepEqual(store.readList(`${dir}/list`, '1d'), items);
        mock.timers.enable({ apis: ['Date'], now: Date.now() });
        try {
            mock.timers.tick(2 * DAY);
            assert.equal(store.readList(`${dir}/list`, '1d'), null);
        } finally {
            mock.timers.reset();
        }
    });
}
