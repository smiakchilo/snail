import { Lister } from './lister.ts';
import * as log from '../log/log.ts';
import * as net from '../net.ts';
import { TaskQueue } from '../task.ts';
import { Timer } from '../time.ts';
import { errorMessage, isObject } from '../utils.ts';

interface TreeNode {
    path: string;
    children: TreeNode[];
    _error?: string;
}

export class WalkingLister extends Lister {
    override async prepareList(path: string): Promise<string[]> {
        const timer = new Timer();
        const effectivePath = this.effectivePath(path);
        const tree = await getTree(effectivePath, this.settings.maxParallel, timer);
        const errorCount = getErrorCount(tree);
        if (errorCount > 0) {
            log.debug(`There were ${errorCount} failed resources(-s)`);
        }
        return flattenTree(tree);
    }
}

async function getTree(root: string, maxParallelTasks: number, timer: Timer): Promise<TreeNode> {
    const resourceTree: TreeNode = { path: root, children: [] };
    const taskQueue = new TaskQueue(maxParallelTasks);

    const onStart = (path: string): void => {
        log.progress('Preparing list', `Fetching from ${path}`, { time: timer.elapsed() });
    };
    const onSuccess = (node: TreeNode, childPaths: string[]): void => {
        for (const childPath of childPaths) {
            const childNode: TreeNode = { path: childPath, children: [] };
            node.children.push(childNode);
            taskQueue.submit(() => getChildren(childNode, onStart, onSuccess, onError));
        }
    };
    const onError = (node: TreeNode, error: unknown): void => {
        node._error = errorMessage(error);
    };
    taskQueue.submit(() => getChildren(resourceTree, onStart, onSuccess, onError));

    await taskQueue.completed();
    return resourceTree;
}

async function getChildren(
    node: TreeNode,
    onStart: (path: string) => void,
    onSuccess: (node: TreeNode, childPaths: string[]) => void,
    onError: (node: TreeNode, error: unknown) => void,
): Promise<string[]> {
    onStart(node.path);
    const url = net.getResourceUrl(node.path) + '.1.json?nojcrcontent=true';
    const response = await net.fetch(url);
    if (!response) {
        onError(node, 'No response');
        return [];
    }
    if (!response.ok) {
        log.error(`Error fetching from ${node.path}: Response status ${response.status}`);
        onError(node, response.status);
        return [];
    }
    let json: unknown;
    try {
        json = await response.json();
    } catch (e) {
        log.error(`Error parsing ${node.path}:`, errorMessage(e));
        onError(node, e);
        return [];
    }
    if (!isObject(json)) {
        log.error(`Error parsing ${node.path}: Unexpected response`);
        onError(node, 'Unexpected response');
        return [];
    }
    const childPaths = Object.keys(json)
        .filter((key) => isContentRoot(json[key]))
        .map((key) => node.path + '/' + key);
    onSuccess(node, childPaths);
    return childPaths;
}

function flattenTree(tree: TreeNode, acc: string[] = []): string[] {
    acc.push(tree.path);
    for (const child of tree.children.sort((a, b) => a.path.localeCompare(b.path))) {
        flattenTree(child, acc);
    }
    return acc;
}

function getErrorCount(tree: TreeNode): number {
    let count = tree._error ? 1 : 0;
    for (const child of tree.children) {
        count += getErrorCount(child);
    }
    return count;
}

function isContentRoot(node: unknown): boolean {
    return isObject(node) && node['jcr:primaryType'] === 'cq:Page';
}
