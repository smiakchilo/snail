/**
 * Public API of Snail CLI. User scripts import from here:
 *
 *     import { autorun, log, Node, type Settings } from '../../src/api.ts';
 *
 * The relative path above is for `script/<project>/` files; adjust it for other depths.
 * Everything else under `src/` is internal and may change
 */

export { autorun } from './autorun.ts';
export * as log from './log/log.ts';
export { fetch, fetchSync, getResourceUrl } from './net.ts';
export { Node } from './processor/node.ts';
export type { MatchingMode, NodeFilter } from './processor/node.ts';
export type { ViaEntry } from './processor/reference-manager.ts';
export type {
    Capabilities,
    GetValueOptions,
    JcrObject,
    JcrPrimitive,
    JcrValue,
    LifecycleHook,
    NodeModel,
    Preprocessor,
    ReferenceOptions,
    ReportFormat,
    Settings,
    Span,
    SyncResponse,
    UserScript,
    Visitor,
} from './types.ts';
export {
    currentDirectory,
    isFunction,
    isNonNegativeNumber,
    isNumber,
    isObject,
    isRegExp,
    isString,
    truncate,
} from './utils.ts';
