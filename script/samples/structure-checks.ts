import { autorun, log, type Node } from '../../src/api.ts';
import { COMPONENTS, SITE_ROOT, type ProjectNode } from './_setup.ts';

/*
   Content structure rules, each a few lines long: a carousel with fewer than two slides, an empty container,
   a title that is the last component of its container, components nested too deep, a page without a featured image.

   Shows: navigating the tree from a found node: `getChildren`, `getChild`, `getNextSibling`, `getAncestor`,
   `getParent`; one HTML row per finding.
   Note: nodes returned by find* have paths with `/jcr:content`, while getParent()/getAncestor() and their children
   lose that segment; for reports use the path of the node you found.
*/

/* -------
   Autorun
   ------- */

// Do not remove this section. This is used to run the script directly from the command line or from an IDE

autorun(import.meta.url);

/* --------
   Settings
   -------- */

// Do not remove this section. Add custom settings for this particular script inside curly braces.
// You will at least need "env" (an environment from _setup.ts) and "path" (the search path)

export const settings = (await import('./_setup.ts')).settings({

    env: 'local',
    path: SITE_ROOT

});

/* -------
   Scripts
   ------- */

const MAX_CONTAINER_DEPTH = 3;

export function page(src: ProjectNode): boolean {
    const report = (rule: string, where: string): void => {
        log.cell('Page', src.getPath());
        log.cell('Rule', rule);
        log.cell('Where', where);
    };

    // getChild accepts a name or a nested path, relative to the page's jcr:content
    if (!src.getChild('cq:featuredimage')?.get('fileReference')) {
        report('No featured image', src.getPath() + '/jcr:content/cq:featuredimage');
    }

    for (const n of src.findNodes((n) => !!n.getResourceType())) {
        const type = n.getResourceType();
        if (type === COMPONENTS.carousel && n.getChildren().length < 2) {
            report('Carousel with fewer than 2 slides', n.getPath());
        }
        if (type === COMPONENTS.container && n.getChildren().length === 0) {
            report('Empty container', n.getPath());
        }
        // getNextSibling() is null for the last child (and for nodes directly under jcr:content)
        if (type === COMPONENTS.title && n.getParent()?.getResourceType() === COMPONENTS.container && !n.getNextSibling()) {
            report('Title with nothing after it', n.getPath());
        }
        if (type !== COMPONENTS.container && countContainerAncestors(n) > MAX_CONTAINER_DEPTH) {
            report(`More than ${MAX_CONTAINER_DEPTH} nested containers`, n.getPath());
        }
    }
    return true;
}

function countContainerAncestors(n: Node): number {
    let count = 0;
    // getAncestor(1) is the parent, getAncestor(2) the grandparent... null above the page's jcr:content
    for (let depth = 1, ancestor = n.getAncestor(depth); ancestor; ancestor = n.getAncestor(++depth)) {
        if (ancestor.getResourceType() === COMPONENTS.container) {
            count++;
        }
    }
    return count;
}
