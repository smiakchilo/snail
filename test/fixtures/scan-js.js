import { log } from '../../src/api.ts';

export const settings = {
    url: 'http://fixture.local',
    path: 'cache:/content/test',
    storagePath: process.env.SNAIL_TEST_STORAGE,
    maxParallel: 2,
    format: 'csv',
};

export async function page(src) {
    const refs = await src.findReferences({ maxDepth: 1 });
    log.cell('Page', src.getPath());
    log.cell('Teasers', src.findNodes((n) => n.getResourceType() === 'x/teaser').length);
    log.cell('Referenced', refs.map((r) => r.getPath()).join(' '));
}
