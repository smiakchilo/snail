import { log } from '../../src/api.ts';
import type { Node, Settings } from '../../src/api.ts';

export const settings: Settings = {
    url: 'http://fixture.local',
    path: 'cache:/content/test',
    storagePath: process.env['SNAIL_TEST_STORAGE'],
    maxParallel: 2,
    format: 'csv',
};

export async function page(src: Node): Promise<void> {
    // The non-null assertion is erased by type stripping and leaves blanks between the method name and the
    // parenthesis; the runner must still notice that the script uses the reference graph
    const refs: Node[] = await src.findReferences!({ maxDepth: 1 });
    log.cell('Page', src.getPath());
    log.cell('Teasers', src.findNodes((n) => n.getResourceType() === 'x/teaser').length);
    log.cell('Referenced', refs.map((r) => r.getPath()).join(' '));
}
