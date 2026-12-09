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

for (const driver of ['db', 'db-gzip'] as const) {
    const dir = `${root}/${driver}-listing`;
    const withDriver = () => {
        cache.selectCacheDriver(driver);
        return cache.contentCache();
    };

    test(`T-CACHE-LISTING-${driver}: a listed root serves its sub-roots, and an unlisted sibling has no list`, () => {
        const store = withDriver();
        const items = ['us/en', 'us/en/a', 'us-x/en', 'de/de'].map((name) => `${dir}/country/${name}`);
        store.writeList(`${dir}/country`, items);
        assert.deepEqual(store.readList(`${dir}/country/us`, '1d'), [`${dir}/country/us/en`, `${dir}/country/us/en/a`]);
        assert.deepEqual(store.readList(`${dir}/country/de/`, '1d'), [`${dir}/country/de/de`]);
        assert.equal(store.readList(`${dir}/other`, '1d'), null, 'nothing listed it');
        assert.equal(store.readList(dir, '1d'), null, 'an ancestor of a listed root is not covered');
    });

    test(`T-CACHE-LISTING-${driver}: cached items alone do not make a root listed`, () => {
        const store = withDriver();
        store.writeItem(`${dir}/partial/us/en`, page);
        assert.equal(store.readList(`${dir}/partial`, '1d'), null);
        assert.equal(store.readList(`${dir}/partial/us`, '1d'), null);
    });

    test(`T-CACHE-LISTING-${driver}: a listed item is not content until it is downloaded`, async () => {
        const store = withDriver();
        const kept = `${dir}/pending/kept`;
        const fresh = `${dir}/pending/fresh`;
        store.writeItem(kept, page);
        store.writeList(`${dir}/pending`, [kept, fresh]);
        assert.equal(await store.readItem(fresh), null);
        assert.deepEqual(await store.readItem(kept), page, 'listing leaves the content of a cached item');
        assert.deepEqual(await store.listItems(`${dir}/pending`), [kept], 'an offline scan skips the undownloaded');
        store.writeItem(fresh, page);
        assert.deepEqual(await store.readItem(fresh), page);
        assert.deepEqual(store.readList(`${dir}/pending`, '1d'), [fresh, kept]);
    });

    test(`T-CACHE-LISTING-${driver}: a newer listing drops vanished items, an expired one is not used`, () => {
        const store = withDriver();
        const all = ['a', 'b', 'c'].map((name) => `${dir}/aging/${name}`);
        store.writeList(`${dir}/aging`, all);
        mock.timers.enable({ apis: ['Date'], now: Date.now() });
        try {
            mock.timers.tick(DAY / 2);
            store.writeList(`${dir}/aging`, all.slice(0, 2));
            assert.deepEqual(store.readList(`${dir}/aging`, '1d'), all.slice(0, 2));
            mock.timers.tick(DAY);
            assert.equal(store.readList(`${dir}/aging`, '1d'), null, 'the latest listing is older than a day');
            assert.equal(store.readList(`${dir}/aging/a`, '1d'), null);
        } finally {
            mock.timers.reset();
        }
    });
}
