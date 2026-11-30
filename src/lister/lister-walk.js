import { Lister } from './lister.js';
import * as log from '../log/log.js';
import * as net from '../net.js';
import { TaskQueue } from '../task.js';
import { Timer } from '../time.js';
import { isObject } from '../utils.js';

export class WalkingLister extends Lister {
    async prepareList(path) {
        const timer = new Timer();
        let effectivePath = path || this.settings.path;
        if (Array.isArray(effectivePath)) {
            effectivePath = effectivePath[0];
        }
        const tree = await getTree(effectivePath, this.settings.maxParallel, timer);
        const errorCount = getErrorCount(tree);
        if (errorCount > 0) {
            log.debug(`There were ${errorCount} failed resources(-s)`);
        }
        return flattenTree(tree);
    }
}

async function getTree(root, maxParallelTasks, timer) {
    const resourceTree = { path: root, children: [] };
    const taskQueue = new TaskQueue(maxParallelTasks);

    const onStart = (path) => {
        log.progress('Preparing list', `Fetching from ${path}`, { time: timer.elapsed() });
    }
    const onSuccess = (node, childPaths) => {
        for (const childPath of childPaths) {
            const childNode = { path: childPath, children: [] };
            node.children.push(childNode);
            taskQueue.submit(() => getChildren(childNode, onStart, onSuccess, onError));
        }
    };
    const onError = (node, error) => {
        node._error = error.message || error;
    }
    taskQueue.submit(() => getChildren(resourceTree, onStart, onSuccess, onError));

    await taskQueue.completed();
    return resourceTree;

}

async function getChildren(node, onStart, onSuccess, onError) {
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
    let json;
    try {
        json = await response.json();
    } catch (e) {
        log.error(`Error parsing ${node.path}:`, e.message || e);
        onError(node, e);
        return [];
    }
    const childPaths = Object.keys(json)
        .filter((key) => isContentRoot(json[key]))
        .map((key) => node.path + '/' + key);
    onSuccess(node, childPaths);
    return childPaths;
}

function flattenTree(tree, acc = []) {
    acc.push(tree.path);
    for (const child of tree.children.sort((a, b) => a.path.localeCompare(b.path))) {
        flattenTree(child, acc);
    }
    return acc;
}

function getErrorCount(tree) {
    let count = tree._error ? 1 : 0;
    for (const child of tree.children) {
        count += getErrorCount(child);
    }
    return count;
}

function isContentRoot(node) {
    return isObject(node) && node['jcr:primaryType'] === 'cq:Page';
}