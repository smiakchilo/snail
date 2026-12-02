import { autorun, log, type Node } from '../../src/api.ts';
import { COMPONENTS, SITE_ROOT, type ProjectNode } from './_setup.ts';

/*
   Finds a component that sits inside a given container component (directly or in the container's paragraph
   system) and comes exactly after another given component. Here: a button placed right after a title inside a
   container. Change the three constants to look for any other combination.

   Shows: matching on the position of siblings with `getNextSibling` (there is no "previous sibling": iterate the
   component that must come first), `getParent`/`getAncestor` to check the enclosing component, building report
   paths from the path of a found node.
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

// The component we are looking for
const TARGET = COMPONENTS.button;
// The component that must come immediately before it
const PREVIOUS = COMPONENTS.title;
// The component whose children (or whose paragraph system's children) both must be
const CONTAINER = COMPONENTS.container;

// A paragraph system between the container and its components, recognised by resource type or node name
const isParsys = (n: Node): boolean =>
    /(^|\/)(parsys|responsivegrid)$/.test(n.getResourceType() ?? '') || ['par', 'parsys'].includes(n.getName());

export function page(src: ProjectNode): boolean {
    for (const previous of src.findNodes((n) => n.getResourceType() === PREVIOUS)) {
        const next = previous.getNextSibling();
        if (next?.getResourceType() !== TARGET || !isInsideContainer(previous)) {
            continue;
        }
        // Nodes returned by getParent()/getNextSibling() have paths without "/jcr:content", so build the path from the
        // node found by findNodes
        const targetPath = previous.getPath().replace(/\/[^/]+$/, '/') + next.getName();
        log.cell('Page', src.getPath());
        log.cell('Component', targetPath);
        log.cell('Preceded by', previous.getPath());
        log.cell('Text', String(next.get('jcr:title') ?? next.get('text') ?? ''));
    }
    return true;
}

function isInsideContainer(n: Node): boolean {
    const parent = n.getParent();
    if (!parent) {
        return false;
    }
    if (parent.getResourceType() === CONTAINER) {
        return true;
    }
    // getAncestor(2) is the grandparent: the component that owns the paragraph system
    return isParsys(parent) && n.getAncestor(2)?.getResourceType() === CONTAINER;
}
