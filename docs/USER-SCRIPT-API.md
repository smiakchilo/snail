# User-script API (public contract)

Everything a script author can rely on. Changes to anything here are breaking changes for existing user scripts and need owner approval. Working examples of most of it: `script/samples/` (indexed in `script/AGENTS.md`).
Behaviour notes marked **[verified]** were reproduced with offline probes; others are from reading the code.

## 1. Script anatomy

A script is a `.ts` or `.js` ES module (the runner resolves `name.ts`, `name.js`, `name.mts`, `name.mjs`; if both `name.ts` and `name.js` exist it refuses to guess). TypeScript is run directly by Node's type stripping, so only erasable syntax is allowed (no `enum`, no `namespace`, no constructor parameter properties).

```ts
import { autorun, log } from '../../src/api.ts';   // the whole public API (see §9); `.js` scripts use the same import
import type { Settings } from '../../src/api.ts';
import { SITE_ROOT, type ProjectNode } from './_setup.ts';

autorun(import.meta.url);                       // lets `node script.ts` start the CLI with this script

export const settings = (await import('./_setup.ts')).settings({
    env: 'local',                               // key into ENVIRONMENTS of _setup.ts
    path: SITE_ROOT,                            // string | string[]
    cacheOnly: true,                            // optional: scan only local content cache
    format: 'csv',                              // optional: 'html' (default) | 'csv'
});

export function before(settings: Settings) {}   // optional, once, before the first item
export function page(src: ProjectNode) {}       // for each cq:Page item (and nested visits, see §3)
export function after(settings: Settings) {}    // optional, once, after everything (flush aggregates here)
```
- The module may contain any number of private helpers, constants and module-level state.
- Top-level `await` is allowed (and used for `_setup.ts`). Modules are evaluated once per process.
- `export const settings` must be an **object** (not a function) and is checked at load time (a module without it is rejected with an error message). Building it is up to the project: the samples' `settings()` helper in `script/samples/_setup.ts` merges its `model` and shared `COMMON` settings ← `ENVIRONMENTS[options.env ?? <first environment>]` ← `options` (the `env` option itself is not copied into the settings), and throws on an unknown environment name.
- A script with no `url`/`path` fails obscurely when started by argument (validation runs only for auto-discovery).
- Import the public facade `src/api.ts` using a path relative to the script: `../../src/api.ts` from `script/<project>/`, `../../../src/api.ts` from `script/<project>/<subfolder>/`, or `../src/api.ts` from `script/`. This avoids IDEA's missing-package warning without suppressing dependency inspections. Use the `.ts` extension in JavaScript scripts too; Node resolves and strips TypeScript normally.
- Migration note (TypeScript migration): the old imports `'../../src/log/log.js'`, `'../../src/utils.js'`, `'../../src/net.js'`, `'../../src/processor/node.js'` and `'../util/autorun.js'` no longer exist; replace them with named imports from the public facade. The previous `'snail-cli'` self-reference remains supported for existing consumers, but repository user scripts now use relative facade imports.

## 2. Settings reference

| Key | Type | Default | Meaning |
|---|---|---|---|
| `url` | string | — (required) | AEM base URL; trailing slashes are ignored |
| `crxBase` | string | `/crx/de/index.jsp#` | Prefix for the repository path in HTML `crx` chips, relative to `url` (starting with `/`) or an absolute HTTP(S) URL. For Composum Nodes use `/bin/browser.html`; the path is appended directly, e.g. `/bin/browser.html/content/site`. A trailing `/` is ignored. This does not change content sourcing |
| `path` | string \| string[] | — (required) | Content root(s). Cache keys still require trusted paths without `..` |
| `excludePath` | string \| string[] | none | Exact repository paths or POSIX glob patterns for items to omit from processing |
| `cacheOnly` | boolean | `false` | Read cached content below the configured root(s) without listing or downloading. The legacy `'cache:/content/x'` path prefix remains supported and equivalent for a single root. Script-initiated API network calls can still authenticate and make requests |
| `auth` | `'user:password'` | — | Form login (`j_security_check`); the password is everything after the first `:`. Without `auth`, a host under `*.adobeaemcloud.com` uses the **browser single sign-on** (below); any other host without `auth` fails to authenticate |
| ~~`token`~~ | — | — | **Removed.** Still present in a script: ignored with a warning |

**Authentication and migration.** Authentication is deferred until a cache miss requires a network operation or the script calls the API's `fetch`/`fetchSync`. A normal scan whose list and all item contents are fresh performs no login or capability probes. Multiple callers share one sign-in; capability probes run only when the scan needs to select a remote sourcing strategy. **Sourcing is automatic** (the former `sourcing` setting is ignored with a warning): each root is listed with QueryBuilder when the instance offers it, then a tree walk, and a failed QueryBuilder listing falls back to the tree walk; the CRXDE query is no longer used for lists (it cannot be paged and fails or never answers on a large repository). Item content comes from CRXDE when available, falling back to the Sling JSON export for an item whose CRXDE download fails (a 404 does not), and from the Sling export otherwise. `cacheOnly: true` (or the legacy `cache:` path prefix) never lists or downloads items, but a script's own `fetch`/`fetchSync` can still authenticate before sending its request. `getResourceUrl` removes the legacy `cache:` prefix from the configured root. Authentication failure stops the run instead of sending the pending request. Scripts that use other networking APIs are responsible for those requests themselves.

**Browser single sign-on (Adobe-hosted AEM, no `auth`).** The CLI opens Chrome/Edge (first found; override with the `SNAIL_BROWSER` environment variable) on the author URL, with `--proxy-server=<settings.proxy>` when `proxy` is set and a persistent profile at `<storagePath>/browser-profile` (Adobe remembers the account there). Sign in in that window; the CLI reads the resulting `login-token` session cookie through the DevTools protocol and closes the window (5-minute limit; closing the window aborts). The session is saved to `<storagePath>/auth/<host>[_<port>].json` (the port after an underscore when the URL has one, so servers that differ only by port keep separate sessions) and validated on first network use with `GET /content.1.json` (401 = rejected); the cookie has no expiry, so there is no TTL — a rejected session is simply replaced by a new sign-in. A 401 during a run triggers one shared re-sign-in and a single retry of an async request; if it still fails the run stops (exit code 1). `fetchSync` cannot renew an expired session.
| `proxy` | URL string | none | HTTP proxy for `net.fetch`, `fetchSync` and the login (`undici.ProxyAgent`) |
| `maxParallelNet` | positive integer | `16` | Concurrent network requests: capability probes, tree walking (listing), item downloads. Set a low value (3–5) for a shared or production server. `maxParallel` is the older name of this setting and still works; `maxParallelNet` wins when both are set |
| `maxParallelDisk` | positive integer | `16` (or the old `maxParallel` when only that is set) | Concurrent content-cache reads, also the read-ahead depth of offline cache scans. The reads run on Node's I/O thread pool, which has 16 threads (`UV_THREADPOOL_SIZE` overrides it; it cannot be sized from a script, because the pool starts before the script is loaded), so a larger value gives no speed-up and a warning is printed. Item order: online runs hand items to the script as their download or cache read completes (not in listing order); offline cache scans (`cache:`/`cacheOnly`) keep directory order |
| `references` | boolean | `false` | `true` builds the reference graph for `findReferences/findReferrers` from the first item. Without it the graph is switched on by the first reference query, however the script reaches it (helper, alias, model method); the items loaded before that query are re-read from the content cache. An online scan whose content cache (`cacheResourceContent`) is off then **stops** with an error asking for this setting or the cache |
| `cacheResourceList` | span \| `true` \| falsy | disabled | TTL of the path-list cache. With the default db cache drivers a listing of a root also serves any path below it, so a scan of `/content/site` makes `/content/site/en` need no listing; the `file` driver caches one list per exact path |
| `cacheResourceContent` | span \| `true` \| falsy | disabled | TTL of each item's content cache, measured from its file modification time; failed retrievals leave the old file and date unchanged |
| `cacheDriver` | `'db-gzip'` \| `'db'` \| `'file'` | `'db-gzip'` | Selects the separate cache used for lists and item content |
| `storagePath` | string | `~/.snail` | Cache base directory |
| `format` | `'html'` \| `'csv'` | `'html'` | Report format (can also be set from code via `log.format('csv')` in `before()` — must happen before the first file-bound log call, e.g. before any `log.cell`) |
| `model` | class extending `Node` | `Node` | Class used for the **item root** node (page/asset) passed to `page()/asset()` |
| `preprocessor` | `async (path, content) => content` | none | Transform/enrich the item JSON. The cache stores the **raw** download and the preprocessor runs on every read (download and cache hit), so it need not be idempotent. If it sets `content._error` or throws, the item is skipped and reported once, and the cache is left untouched. Its result must still be a JCR object (have `jcr:primaryType`) |
| `env` | string | — | Not read by the CLI; consumed by a project's own `settings()` helper (`_setup.ts`) |

Span grammar: `500` (ms), `500ms`, `30s`/`30sec`, `10m`/`10min`, `2h`/`2hr`, `7d`; `true` = never expires once present. `"1 d"` with a space also works **[verified]**.

**Cache driver.** Set `cacheDriver` in the script's settings. `'db-gzip'` (the default) keeps the content and list caches of a host in one SQLite file with gzip-compressed item content, `<storagePath>/cache/<host>.gz.sqlite`; `'db'` is the same with plain content, `<storagePath>/cache/<host>.sqlite`; `'file'` keeps one small file per item and list under `<storagePath>/cache/<host>/`. A cache made with one driver is not visible to the others. The TTL settings above apply to all drivers (for db the age is the time of the last write). `cacheOnly`/`cache:` scans read the cache of the chosen driver; with `db` and `db-gzip` they hand items over each item before its children and siblings sorted by character code, with `file` in directory order. An offline scan without a database stops with an error that says whether a file cache exists for the host. Tools that edit `content.json` files directly (such as a script's own helpers) see only the file cache. Node 22 prints an experimental-feature warning when it loads its SQLite module; the CLI hides that one warning. The former `--cache` command-line option is no longer supported; move its value to `cacheDriver` in the script settings.

**Cache failures and recovery.** Failed or incomplete list retrievals stop the scan with an error without changing that root's cached list or its date. Failed content retrievals (other than a 404, below) are reported per item without caching the error, deleting old content, or refreshing its date; other successful items are still cached. Restarting retries the failed/expired entries. The one exception is an item that the server answers with HTTP 404: the download failure is a warning and is remembered for the content lifetime (`cacheResourceContent`), so it is not requested again on every run. Subsequent reads of the remembered 404, including offline reads and existing cache entries, report the same warning. Fatal failures that prevent the scan, such as a missing scan root, remain errors. An existing valid copy of the item is never replaced by that record. To ask again earlier, delete the item from the cache or let the lifetime pass. Legacy cached `{_error}` entries are retried online even with `true` TTL. A stale entry is not used as a fallback after a failed request.

**Path exclusions.** `excludePath` matches complete, case-sensitive repository item paths using Node's POSIX `path.matchesGlob` rules on every platform. For example, `**/foo` excludes each item named `foo` but not its children; `**/foo/**` excludes the `foo` item and its descendants. `*` matches within a segment, `**` across segments, and `?` a single character. Patterns do not match dot-prefixed segments unless explicitly specified. A string or any matching member of an array excludes the item. Excluded items are not downloaded, read from the content cache, preprocessed, or sent to item visitors, including in cache-only scans; lifecycle hooks still run. Discovery and list caches remain unfiltered: walking discovery may request an excluded path's `.1.json` to find descendants, and may warn if that request fails. Script-initiated requests are unaffected. Cache-only matching uses the paths reconstructed from cache directory names, which can differ from original repository paths.

**Migration (per-item refresh, owner-selected).** Content TTL now uses each `content.json` file's modification time, not a shared `.updated` stamp. Existing JSON files need no conversion; legacy stamps are left untouched and ignored. Cache hits do not extend expiry. Root directories are no longer deleted on expiry, so items absent from later listings stay on disk and remain visible to `cacheOnly` scans. Offline mode still ignores TTL and never retries over the network. Existing apparently valid but incomplete list caches cannot be identified automatically; they remain usable until their configured TTL expires.

## 3. Processor functions and dispatch

Recognised export names (by **function name**, so `export { foo as page }` fails): `before`, `after`, `page`, `asset`, `node`, `resource` (alias of `node`), `property`.

| Function | Called with | When |
|---|---|---|
| `before(settings)` | settings object | once, before processing |
| `after(settings)` | settings object | once, after all items + async work |
| `page(node)` | the **item root** `Node` (an instance of `settings.model`) | each `cq:Page` item; also for any `cq:Page` encountered while walking (nested pages inside `jcr:content` are skipped) |
| `asset(node)` | item root `Node` | each `dam:Asset` item |
| `node(node)` / `resource(node)` | any non-property node, **including page/asset roots** | after `page`/`asset` returned falsy |
| `property(node)` | each property (and each element of a multi-value property) | |

Rules **[verified]**: for a page the chain is `page → node → resource` (stops at the first truthy result; otherwise the node's final result is the **last** handler's return value, so a falsy non-`undefined` value from an earlier handler is overwritten by a later `undefined`), then descent into `jcr:content`. **If the final result is anything other than `undefined` (even `false`, `0`, `null`, or a Promise), descent stops**; for `async` processors this means the framework will not call `node`/`property` for that subtree — use `src.findNodes()` etc. inside `page`. A thrown exception or rejected processor promise is logged with the item path, other items continue, and the partial report is finalized; a completed scan with failed items exits 0. Fatal app-level errors are reported and exit nonzero. An `async` processor runs synchronously up to its first `await`; anything after an `await` on a reference query runs only after the scan phase (rows are then written after all items, in registration order). The framework awaits the stored promises before calling `after()`, including those produced for multi-value property elements.

## 4. `Node` API

Instance fields: `path`, `value`, `host`; on nodes returned by reference queries also `obtainedVia` (array of `ViaEntry`, `toString()` → `"<path> <propertyPath>"`).

### Querying
| Method | Returns | Notes |
|---|---|---|
| `findNodes(filter)` | `Node[]` | All **non-property** nodes below the item's `jcr:content` (the `jcr:content` node itself included) for which `filter(node)` is truthy. Results are instances of the same class as the node you call it on, so `settings.model` methods work on them (typed `Node`; cast in TypeScript) |
| `findNode(filter)` | `Node \| undefined` | First match (traversal order); always a single node, also when it is an element of a multi-value property |
| `findProperties(filter)` / `findProperty(filter)` | `Node[]` / `Node \| undefined` | Property nodes (`path@name`, `getValue()` = value). Multi-value properties appear as one node per element (`@tags[0]`, `@tags[1]`); `findProperty` returns the first such element |
| `findAll(filter)` / `find(filter)` | `Node[]` / `Node \| undefined` | Nodes and properties. `find(nonFunction)` returns `undefined` (was `null`) |
| `containsText(text\|RegExp)` | boolean | Property: substring/regex on `String(value)`; other nodes: any property matches. A RegExp object can be reused, also with the `g`/`y` flag (its `lastIndex` is reset) |
| `containsProperty(name, value?, matching='contains')` | `Node \| undefined` (truthy) | `name` `'*'` or falsy = any; `matching` `'eq'|'equals'|'exact'` for strict equality |
| `visit(...processors)` | breaking result or `undefined` | Low-level traversal with named functions (see §3) |

On a page/asset, `find*` start at `jcr:content`; on any other node they start at the node itself.

### Reading
| Method | Notes |
|---|---|
| `get(key)` | Reads from the content object (`jcr:content` for page/asset); `key` is split on `.` or `/` and walks nested objects; returns raw JSON (`JcrValue \| undefined`, `null` when the path cannot be walked; arrays for multi-value). Dotted property names are unreachable. On a **property** node it returns `null` (it used to read fields of the `Node` object itself) |
| `getValue(opts?)` | `{ escapeHtml, highlight: string\|RegExp, wrapIn: 'code' \| '<code class="x"></code>' }` — `escapeHtml` escapes `&`, `<` and `>` in **string** values and in the JSON text of object values. A string `highlight` is used as the source of a `gi` RegExp, so **all** occurrences are marked case-insensitively and regex metacharacters are *not* escaped; with `escapeHtml` the highlight is matched against the unescaped text (a RegExp without `g` marks the first match only). Highlight marks are preserved when the report auto-links an absolute URL. Returns `JcrValue` (a string for strings and objects) |
| `getName()` | last path segment; for properties the part after the last `@` (multi-value elements are `name[i]`) |
| `getPath()`, `getPrimaryType()`, `getResourceType()` (`sling:resourceType`), `getTemplate()` (`cq:template`), `getTitle()` (`jcr:title`) | on page/asset they read from `jcr:content`; typed `string \| undefined` (a non-string JSON value is reported as `undefined`) |
| `isActivated()` | `cq:lastReplicationAction === 'Activate'` (not a full "is published" check — domain models add more) |
| `isRedirected()` | `true` if the content object has a non-empty `cq:redirectTarget`; override it for other redirect properties |
| `isPublished()` | `true` for a page that `isActivated()` and is not `isRedirected()`; override it (calling `super.isPublished()`) to add project rules such as excluding test content |
| `is(type)` | `'page'`, `'asset'`, `'node'|'resource'`, `'property'` (a path with `@` and a non-object value; `@` inside an item or node name is fine), or an exact primary type such as `'nt:unstructured'` |
| `getContentObject()` | the underlying JSON object (`JcrObject`); `null` for property nodes (it used to return the `Node` itself) |

### Navigation
| Method | Notes |
|---|---|
| `getChildren()` | object-valued children as `Node`s. Their `host` is the caller's host — so children of the **item root** (host-less) have `getPage()`/`getParent()` = `null`. `[]` for properties |
| `getChild(path)` | one segment or a nested path (`'par/a'`, `/` or `\` separated). Result's `host` is the caller, so `getPage()`/`getParent()` of it are `null` |
| `getParent()` / `getAncestor(depth=1)` | reconstructed node; path **without** `/jcr:content`; `null` at/above `jcr:content`; works for assets too |
| `getNextSibling()` | next object sibling (by name) — only meaningful for nodes with a host |
| `getPage()` | the item root if it is a page (for `find*` results) else `null` |
| `set(key, value)` | in-memory mutation of the JSON (does not touch AEM); a no-op on property nodes or when an intermediate segment is missing |

### References (async)
```js
const refs = await src.findReferences((r) => r.isPublished(), { maxDepth: 3, maxResults: 10 }); // pages/assets this one links to
const first = await src.findReferrer((p) => p.isPublished());                                     // first page linking to this one
```
Signatures: `findReferences(filterOrOptions?, options?)`, `findReferrers(filterOrOptions?, options?)` and the singular `findReference(filterOrOptions?, options?)` / `findReferrer(filterOrOptions?, options?)` (the nearest match, or `undefined`). `options`: `maxDepth`, `maxResults`, `filter` — the object you pass is no longer mutated. Results are ordered nearest first (direct links, then links of those, …), in document order within a level. Depth counts hops (direct links = depth 1 and are never depth-filtered; `maxDepth: 0` and `1` behave alike). Defaults to `maxDepth: 3` if nothing is given; unlimited depth when a filter is given. Results are model instances (e.g. `ProjectNode`) with `obtainedVia` (`ViaEntry[]`); in TypeScript they are typed `Node`, so cast to your model class. Constraints: several reference calls per page are allowed; on a component (non-page/asset node) or a page not scanned in this run they resolve with `[]` (`undefined` for the singular forms), as do calls made after the scan (e.g. in `after()`) when the graph was on; the graph is built from the first item if `settings.references` is `true`, otherwise it is switched on by the first reference query wherever it comes from (helpers, aliases and computed names included) and the items loaded before it are re-read from the content cache — an online scan without `cacheResourceContent` stops with an error at that query. A reference call in `after()` when no query was made during the scan is rejected with a clear error; references are `/content/...` strings found in any property of any scanned item (a trailing `.html`, or `.json`/`.xml` with selectors, is stripped, except for `.json` in `/content/dam`; spaces and non-ASCII letters end a link); only items that were scanned in this run are known. Results are available only after the scan phase, so the `await` resolves late.

### Static
`Node.guessType(path, content)`, `Node.completeVisitors()` (framework use).

## 5. `log` API (`src/log/log.ts`, exported as `log` from `src/api.ts`)

| Function | Console | Report | Purpose |
|---|---|---|---|
| `log.cell(label, ...values)` | — | table cell | Core output primitive (see §6) |
| `log.cell(value)` | — | unlabeled cell | |
| `log.cell(label, [a, b])` | — | HTML: numbered sub-cells `1. a`, `2. b` | |
| `log.cell([x, y])` | — | each element as an unlabeled cell | |
| `log.table('A', 'B', …)` | — | fixes column order/names (HTML: before the first flush). Names are turned into captions like `cell()` labels (`'lastModified'` → `Last Modified`), so either spelling matches | |
| `log.footnote(label, text)` / `log.footnote(text)` | — | note attached to the last cell; `text` that is an `http(s)` URL becomes a link chip; otherwise click-to-expand note. CSV: appended to the last-written cell of the pending row | |
| `log.info(...)`, `log.file(...)` | `info` yes, `file` no | plain item | `'#text'`/`<li>` → numbered list; `'- text'`/`'* text'` → bullet; else paragraph. An object argument → one cell per key. CSV: a quoted line |
| `log.title(text)` | — | report title (`<title>` + `<h1>`) | HTML only sensibly; in CSV it becomes a `# text` line before the header |
| `log.screen(...)` / `log.debug(...)` | yes (gray) | — | Console-only diagnostics |
| `log.warn(...)`, `log.error(...)` | yes (yellow/red) | — | Console-only diagnostics; the run continues |
| `log.progress(...)` | yes (throttled) | — | Framework progress line |
| `log.format('csv'\|'html')` | | | Select report format |
| `log.withSpinner(fn, message)` | yes | — | Shows a spinner immediately while an async function runs; clears it on success or failure |

## 6. Row/cell semantics (critical)

Migration note: errors and warnings now go only to the console, including CSV header/late-column errors.
HTML notifications and the CSV `[X]` footer are no longer emitted. `log.error` and `log.warn` do not create
a report or lock its format; use `log.file` or `log.cell` if a diagnostic is intentionally part of your results.
If no report line or table cell is emitted, HTML and CSV reports contain `0 results`; a title or column declaration
alone does not count as a result. This message does not imply the scan had no errors; check the console.

HTML (`TableAppender`) **[verified]**:
- Columns are created in order of first appearance of each label (`toCaption` capitalises the first letter and splits camelCase: `'pageTitle'` → `'Page Title'`; acronym runs stay together, so `'Size KB'` stays `'Size KB'`). After a 10 MB flush, new columns can no longer be added to the written part of the table.
- A **new row starts when the first column's label is written again**; in a table with a single column every cell is its own row.
- Writing a label that already has content in the current row **adds a stacked sub-row** to that cell (e.g. a page with five matching components: one `Page` cell, five `Component` sub-cells; other columns get `rowspan`).
- Missing cells are padded with `&nbsp;`; columns discovered later are added and earlier rows are padded.
- `0` and `false` are shown as text; only an empty value (`''`, `undefined`, `null`) renders as blank (`&nbsp;`).
- Cell content is raw HTML. Auto-links: any `https?://…` and `/apps|/conf|/content|/etc|/libs/…` path gets an anchor, and internal paths get `edit` and `crx` chips. A terminal colon on a repository path is treated as punctuation, not part of the link; namespace colons within the path remain. Use `getValue({ escapeHtml: true })` for untrusted values, strings and objects alike (it escapes `&`, `<` and `>`); for anything else escape the text yourself. `<br>`/`\n` for line breaks (`\n` → `<br>`). A `.html`/`.json` path outside `/content/dam` gets the page `edit`/`crx` chips; inside the DAM it is a file (asset chips).

CSV (`CsvAppender`) **[verified]**:
- A row is flushed when the **first** column's label is written again, or on `info`/end.
- **Same label twice in a row → every value is kept**, joined with a line break inside the one quoted cell (the HTML report stacks them the same way). To emit several records per page instead, write the complete record again, starting with the first column.
- The header is written with the first row. A labelled cell whose column is **not** in it is **dropped**, with one error per column on the console only; declare all columns before the first row with `log.table(...)` when some appear only in later rows. Short rows are padded with empty cells.
- Unlabeled cells (`log.cell(5)`) get their own column named `Column <position>` (e.g. `First,Column 2,Third,Column 4`). They are matched by order within the row: the n-th unlabeled cell of a row belongs to the n-th unlabeled column, so they never shift labelled cells. An unlabeled cell with no column once the header is written is dropped with an error. A row starts when the first **labelled** column recurs.
- Several values for one cell (`log.cell('Tags', ['x','y'])` or `log.cell('Tags', 'x', 'y')`) are stacked one per line in the cell, like repeated labels.
- Cells, header and `log.info` lines are quoted per RFC 4180 (`,`, `"`, CR and LF trigger quoting; quotes are doubled). `log.title` is a `# text` line before the header; errors and warnings add no footer.

Idioms
- One row per page with N matches (HTML): `log.cell('Page', path)` once, then `log.cell('Component', p)` per match.
- One row per match (CSV or HTML): repeat `log.cell('Page', …)` before each record.
- Aggregates: collect in module-level maps, emit in `after()`.

## 7. Domain model hook (`script/samples/_setup.ts`)

`ProjectNode extends Node` adds domain methods that are available on the item-root node and on every node derived from it (`find*`, `getChild(ren)`, `getParent`/`getAncestor`, property nodes, nodes handed to `node`/`resource`, and the reference methods' results): the samples define `getPublishUrl()`, `isTest()` (path patterns) and an `isPublished()` override that adds `!isTest()` to the built-in check. `Node` itself provides `isActivated()`, `isRedirected()` (non-empty `cq:redirectTarget`) and `isPublished()` (a page for which `isActivated()` is true and `isRedirected()` is false). A model overrides any of them (TypeScript requires the `override` keyword); `isPublished()` calls `this.isRedirected()`, so overriding `isRedirected()` (for example for a project-specific redirect property) changes `isPublished()` too, and an `isPublished()` override can extend the base rule with `super.isPublished()`. The samples' `settings()` sets the class as `model`. `_setup.ts` is the single setup file of the project (environments, shared settings, site constants, the model, `settings()`); edit it for your own site, or copy it into `script/<project>/` for a separate project. A script can also extend the model further (`script/samples/custom-model-and-preprocessor.ts`). `_setup.ts` exports `ProjectNode`, `SITE_ROOT`, `DAM_ROOT`, `COMPONENTS` and `settings`.

## 8. Other imports scripts may use

Everything comes from the public facade `src/api.ts` (as `../../src/api.ts` from `script/<project>/`):
- values: `log`, `Node`, `autorun`, `fetch`, `fetchSync`, `getResourceUrl`, and the helpers `isString`, `isObject`, `isRegExp`, `isFunction`, `isNumber`, `isNonNegativeNumber`, `truncate`, `currentDirectory`.
- `getResourceUrl(path)` makes an absolute URL on `settings.url`. An absolute repository path remains absolute even outside the configured scan roots, such as `/content/dam/image.png`; a relative path is appended to the first configured root.
- `fetchSync(url)` → `{ ok, status, statusText, url, redirected, headers, text(), json(), arrayBuffer() }` (type `SyncResponse`; **`null` when no response arrived — check before use**; an HTTP error status still returns a response); `fetch(url)` (async, `undefined` on error). Both send the session cookie to whatever absolute URL you pass (avoid foreign hosts), go through `settings.proxy`, time out after 60 s per attempt and retry network errors, 429 and 5xx twice (they then return the last response, or `null`/`undefined` when none arrived). `fetchSync` runs the request on a background thread and blocks the calling thread until it finishes: **nothing else advances meanwhile** (no downloads in progress), so use it only where `await` is impossible, and it cannot renew an expired SSO session (a rejected session returns a 401 response). Prefer `await fetch(...)` in an `async` processor.
- Anything else under `src/` is internal.

## 9. Types (TypeScript)

Exported as types from `src/api.ts`: `Settings`, `UserScript`, `Visitor`, `LifecycleHook`, `NodeModel`, `Preprocessor`, `Span`, `ReportFormat`, `JcrValue`/`JcrObject`/`JcrPrimitive` (the AEM JSON), `GetValueOptions`, `ReferenceOptions`, `Capabilities`, `NodeFilter`, `MatchingMode`, `ViaEntry`.
- `Settings`: `url: string`, `path: string | string[]` (both required; invalid settings stop the run with exit code 1), optional `maxParallelNet`, `maxParallelDisk`, `maxParallel` (old name of `maxParallelNet`) — positive integers, 16 when omitted — `excludePath: string | string[]`, `cacheOnly: boolean`, `auth`, `proxy`, `references: boolean`, `cacheResourceList`, `cacheResourceContent` (`Span | false`), `storagePath`, `format: 'html' | 'csv'`, `model: NodeModel`, `preprocessor: (path, content: JcrObject) => JcrObject | Promise<JcrObject>`, `env`.
- `log.cell` is typed as `cell(values[])`, `cell(label: string, ...values)` and `cell(value)`; `log.table(...columns: string[])`; `log.format('html' | 'csv')`.
- `UserScript<N>` describes the shape of a script module (dispatch is still by function *name*); `Visitor<N>` is the type of `page`, `asset`, `node`, `resource`, `property`.
- Navigation/find methods are typed to return `Node`, but at runtime they return instances of your model class; cast to it in TypeScript where you need its methods.
- Type checking covers `.ts` scripts only (`npm run typecheck`); `.js` scripts are not checked.
