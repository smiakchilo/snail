import { autorun, log } from '../../src/api.ts';
import { SITE_ROOT } from './_setup.ts';

/*
   Which properties does each component use? Builds a dictionary "resource type -> property names (with counts)",
   handy before writing a query against an unfamiliar component.

   Shows: the framework's own traversal instead of find*: `node()` is called for every node and `property()` for
   every property of every page (one call per element of a multi-value property). Handlers are recognised by their
   exported function NAME, must be synchronous and must return nothing, otherwise the walk stops at that node.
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

const dictionary = new Map(); // resource type -> Map(property name -> count)

// Called for every node, page roots included. No return value: the framework then descends into the children
export function node(src) {
    const type = src.getResourceType();
    if (type && !dictionary.has(type)) {
        dictionary.set(type, new Map());
    }
}

// Called for every property; getParent() is the node that owns it. Properties of the page's own jcr:content have
// no parent node (getParent() stops below the item root), so they are attributed to the page
export function property(prop) {
    const owner = prop.getParent() ?? (prop.getPath().includes('/jcr:content@') ? prop.getPage() : null);
    const type = owner?.getResourceType();
    // Elements of a multi-value property are named 'name[0]', 'name[1]', ...: count the property once
    if (!type || /\[[1-9]\d*]$/.test(prop.getName())) {
        return;
    }
    const name = prop.getName().replace(/\[\d+]$/, '');
    const names = dictionary.get(type) ?? new Map();
    names.set(name, (names.get(name) ?? 0) + 1);
    dictionary.set(type, names);
}

export function after() {
    [...dictionary.keys()].sort().forEach((type) => {
        const names = [...dictionary.get(type).entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([name, count]) => `${name} (${count})`);
        log.cell('Resource type', type);
        log.cell('Properties', names.join('<br>'));
    });
}
