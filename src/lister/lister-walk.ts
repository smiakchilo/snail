import { Lister, ListingProgress, isAssetRoot } from './lister.ts';
import * as log from '../log/log.ts';
import * as net from '../net.ts';
import { TaskQueue } from '../task.ts';
import { Timer } from '../time.ts';
import { maxParallelNet } from '../user.ts';
import { errorMessage, isObject } from '../utils.ts';

interface TreeNode {
    path: string;
    children: TreeNode[];
    /**
     * Whether the path is an item (page or asset) of the result; folders are only walked through
     */
    item: boolean;
    _error?: string;
}

export interface ChildKind {
    item: boolean;
    descend: boolean;
}

/**
 * What a walk looks for: pages (the root is always an item), or assets under folders (the root is an item only if
 * it is itself an asset)
 */
export interface Strategy {
    rootIsItem: boolean;
    classify: (child: unknown, key: string) => ChildKind | undefined;
}

export const PAGES: Strategy = {
    rootIsItem: true,
    classify: (child) => (primaryType(child) === 'cq:Page' ? { item: true, descend: true } : undefined),
};

export const ASSETS: Strategy = {
    rootIsItem: false,
    classify: (child) => {
        const type = primaryType(child);
        if (type === 'dam:Asset') {
            // An asset has no children to list, so it is not fetched at all
            return { item: true, descend: false };
        }
        return type === 'sling:Folder' || type === 'sling:OrderedFolder' ? { item: false, descend: true } : undefined;
    },
};

export class WalkingLister extends Lister {
    override async prepareList(path: string): Promise<string[]> {
        const timer = new Timer();
        const effectivePath = this.effectivePath(path);
        const strategy = isAssetRoot(effectivePath) ? ASSETS : PAGES;
        const progress = new ListingProgress();
        const tree = await log.withSpinner(
            () => getTree(effectivePath, maxParallelNet(this.settings), progress, strategy),
            () => progress.message(),
            timer,
        );
        if (tree._error) {
            throw new Error(
                `Error listing ${effectivePath}: the root could not be read (${tree._error}); list not cached`,
            );
        }
        // Unreadable branches are normal in a large repository: they are skipped with a warning, the rest is listed
        const failures = collectFailures(tree);
        if (failures.length) {
            log.warn(
                `Listing ${effectivePath}: ${failures.length} resource(-s) could not be read; their descendants are not listed`,
            );
            failures
                .sort((a, b) => a.reason.localeCompare(b.reason) || a.path.localeCompare(b.path))
                .forEach(({ path, reason }) => log.warn(`  ${reason}: ${path}`));
        }
        return flattenTree(tree);
    }
}

async function getTree(
    root: string,
    maxParallelTasks: number,
    progress: ListingProgress,
    strategy: Strategy,
): Promise<TreeNode> {
    const resourceTree: TreeNode = { path: root, children: [], item: strategy.rootIsItem };
    const taskQueue = new TaskQueue(maxParallelTasks);

    const onStart = (path: string): void => progress.request(path);
    const onSuccess = (node: TreeNode, children: Array<{ path: string } & ChildKind>): void => {
        for (const child of children) {
            const childNode: TreeNode = { path: child.path, children: [], item: child.item };
            node.children.push(childNode);
            if (child.descend) {
                taskQueue.submit(() => getChildren(childNode, strategy, onStart, onSuccess, onError));
            }
        }
    };
    const onError = (node: TreeNode, error: unknown): void => {
        node._error = errorMessage(error);
    };
    taskQueue.submit(() => getChildren(resourceTree, strategy, onStart, onSuccess, onError));

    await taskQueue.completed();
    return resourceTree;
}

async function getChildren(
    node: TreeNode,
    strategy: Strategy,
    onStart: (path: string) => void,
    onSuccess: (node: TreeNode, children: Array<{ path: string } & ChildKind>) => void,
    onError: (node: TreeNode, error: unknown) => void,
): Promise<void> {
    onStart(node.path);
    let result: Awaited<ReturnType<typeof fetchChildren>>;
    try {
        result = await fetchChildren(node.path, strategy);
    } catch (e) {
        onError(node, errorMessage(e));
        return;
    }
    // The node reports its own type, which decides whether a root that is not a page is an item (an asset)
    if (!strategy.rootIsItem && result.type === 'dam:Asset') {
        node.item = true;
    }
    onSuccess(node, result.children);
}

/**
 * Reads the children of a resource that the strategy cares about, with the node's own primary type. Throws an
 * error whose message is the reason when the resource cannot be read
 *
 * @param path - The repository path of the resource
 * @param strategy - What counts as an item or a folder to walk through
 * @returns The primary type of the resource and its classified children
 */
export async function fetchChildren(
    path: string,
    strategy: Strategy,
): Promise<{ type: unknown; children: Array<{ path: string } & ChildKind> }> {
    const response = await net.fetch(net.getResourceUrl(path) + '.1.json');
    if (!response) {
        throw new Error('No response');
    }
    if (!response.ok) {
        throw new Error(`Response status ${response.status}`);
    }
    let json: unknown;
    try {
        json = await response.json();
    } catch (e) {
        throw new Error(`Invalid JSON (${errorMessage(e)})`);
    }
    if (!isObject(json) || typeof primaryType(json) !== 'string' || !primaryType(json) || json['_error']) {
        throw new Error('Unexpected response');
    }
    const children: Array<{ path: string } & ChildKind> = [];
    for (const [key, value] of Object.entries(json)) {
        const kind = strategy.classify(value, key);
        if (kind) {
            children.push({ path: path + '/' + key, ...kind });
        }
    }
    return { type: primaryType(json), children };
}

function flattenTree(tree: TreeNode, acc: string[] = []): string[] {
    if (tree.item) {
        acc.push(tree.path);
    }
    for (const child of tree.children.sort((a, b) => a.path.localeCompare(b.path))) {
        flattenTree(child, acc);
    }
    return acc;
}

function collectFailures(tree: TreeNode, acc: Array<{ path: string; reason: string }> = []) {
    if (tree._error) {
        acc.push({ path: tree.path, reason: tree._error });
    }
    for (const child of tree.children) {
        collectFailures(child, acc);
    }
    return acc;
}

function primaryType(node: unknown): unknown {
    return isObject(node) ? node['jcr:primaryType'] : undefined;
}
