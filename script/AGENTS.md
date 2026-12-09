# AGENTS.md — writing Snail CLI user scripts

Read this file first when your task is to **write, adapt or run a user script** (a "Snail script"). It is
self-contained for that job. If you are changing the CLI itself (`src/`), read the root `AGENTS.md` instead.

**First thing to check:** if not already provided, ask the user for the project name and check for its setup file at
`script/<project>/_setup.ts`. If it does not exist or still contains WKND demo values, run the onboarding in §3
before writing scripts. Never modify or delete anything in `script/samples/`.

## 1. What a script is

Snail CLI is a client-side, read-only crawler for Adobe Experience Manager (AEM). It lists the pages (`cq:Page`) or
assets (`dam:Asset`) under one or more paths, downloads each one's content tree as JSON, and hands it to your script.
Your script decides what to report; the CLI writes an HTML (default) or CSV report and opens it in the browser.

A script is one ES module, `.ts` or `.js`, in `script/<project>/<name>.ts|js`. It needs no deployment and changes
nothing on the server. Terminology: *item* = a downloaded page or asset; *station* = any node or property inside it.

## 2. Ground rules

1. **Read-only.** Scripts only read. Never send POST/PUT/DELETE or anything else that changes content. `fetch` and
   `fetchSync` from the API are for GET requests.
2. **Real-server runs.** A run logs in with real credentials and sends many parallel requests. The user's explicit
   request to run a script against an environment is permission for that run; do not ask for separate confirmation.
   Do not start a real-server run without an explicit request or approval for that run; prefer an offline check (§9).
   Never run against production with a high `maxParallel`.
   Run real-world scripts in a standalone terminal for the operating system, such as Windows Terminal on Windows,
   rather than a harness's built-in terminal or chat output. Use the harness terminal only if unavoidable; the
   progress line and spinner need a terminal that renders ANSI escape sequences correctly.
3. **No secrets in scripts or in git.** Connection data (`url`, `auth`, `proxy`) lives in the `ENVIRONMENTS` of
   `_setup.ts`. Never print it in chat or logs, and never commit real credentials (§3, "Credentials").
4. Do not edit `src/`; the public API is everything exported by `src/api.ts`. Use nothing else from `src/`.
5. Node ≥ 22.18. TypeScript runs without a build step, so only *erasable* syntax: no `enum`, no `namespace`, no
   constructor parameter properties. Use `import type` for type-only imports.

## 3. Onboarding: set up the project (setup wizard)

Each project has its own **single setup file**, `script/<project>/_setup.ts`: environments, shared settings, site
constants and the node model. Start it by copying `script/samples/_setup.ts` into the project folder. New scripts
go next to the copy and import `./_setup.ts`. The samples are read-only templates; never edit or delete them.

Run these steps in order. In steps 2-3 act as a wizard: **ask the user** with the ask-user tool (never as plain
text), one topic per form, offering a sensible default for every question, and only ask what you cannot read from the
repository. Write down nothing the user has not answered; do not guess URLs, paths or credentials.

1. **Choose the project and check the state.** Ask the user for the project name if not already provided; it is also
   the folder name under `script/` and must not be `samples`. Check whether `script/<project>/_setup.ts` already
   exists; if it does, read it rather than overwriting it. Otherwise create the project folder and copy
   `script/samples/_setup.ts` there. Run `npm install` if `node_modules` is missing. Node must be ≥ 22.18.
2. **Interview: connection** (feeds `ENVIRONMENTS` and `COMMON`)
   - Collect environments one at a time: first ask for its name (e.g. `local`, `dev`, `qa`), then ask for its address,
     then ask whether to add another environment. Repeat until the user is done. Do not require a combined,
     delimiter-separated list.
   - When asking for an address, explain that it must be the server's base URL: `http://` or `https://` followed by
     the domain or host and, if needed, a port (e.g. `http://localhost:4502` or
     `https://author-pXXXXX-eXXXXXX.adobeaemcloud.com`). Do not include an internal path, query parameters, fragment
     or credentials. If the answer is not a base URL, ask the user to correct it rather than guessing.
   - Scripts select an environment by its name with `env`. If there is more than one, ask which the sample scripts
     should use; set it as their `env` and keep it first in `ENVIRONMENTS`.
   - How to sign in. Local and on-premise: `auth: 'user:password'`. Adobe-hosted `*.adobeaemcloud.com`: leave `auth`
     out, a browser window opens for single sign-on. Is a proxy needed (`proxy`)?
   - Credentials: see "Credentials" below before writing any.
   - Cache lifetime: `cacheResourceList` (how long a list of pages is reused) and `cacheResourceContent` (how long
     downloaded content is reused). Default `'1d'`; shorter means fresher but slower runs and more server load,
     longer means the reverse. Values like `'30min'`, `'1d'`, `'7d'`.
   - Load: `maxParallelNet` (parallel network requests, default 16; `maxParallel` is the old name). `maxParallelDisk` (cache reads, default 16) rarely needs a change.
   - Preferred report format as the default (`format: 'html'` for reading, `'csv'` for spreadsheets), optional.
3. **Interview: the site** (feeds the site data)
   - The content root(s) of the pages to scan, for `SITE_ROOT` (e.g. `/content/mysite/en`), and of the assets, for
     `DAM_ROOT` (e.g. `/content/dam/mysite`). More than one root? Add constants.
4. **Edit the project's `_setup.ts`** with the answers. Keep its four numbered sections and banners. Keep
   `settings()` and the `ProjectNode` name (the samples import them). If sample scripts are copied into the project,
   update their `env: 'local'` lines to an environment that exists. Remove demo values that the answers replace;
   do not leave WKND data mixed with the user's.
5. **Verify offline.** `npm run typecheck` must be clean. No network is needed for it.

Onboarding ends after offline verification. Do not ask for component types, public URL mapping, test paths,
redirect or publication rules, a first run, or a first script as part of the interview. If the user later requests
a run against an AEM environment, that request is permission for the run (§2.2).

At the end of setup, remind the user that many more settings can be configured in the project's `_setup.ts` or in
an individual script's settings section, and that `script/samples/` contains examples.

Credentials: a project folder may be tracked by git, so a password written into `_setup.ts` can be committed by
accident. Ask the user which they prefer and record the answer: (a) read it from an environment variable, e.g.
`auth: process.env.AEM_AUTH` (recommended; the user sets the variable outside the repository), (b) write it into
`_setup.ts` and keep that change out of every commit. Never repeat a credential in chat, logs or documentation.

Commands used later:

```powershell
npm run snail -- <project>/<name> --no-open   # REAL SERVER: explicit run request required (§2.2)
npm run typecheck                             # type-checks every .ts script
```
- `npm run snail -- <project>/<name>` resolves `script/<project>/<name>.ts`, then `.js`, `.mts`, `.mjs`. If both
  `.ts` and `.js` exist the runner refuses to guess. `node script/<project>/<name>.ts` works too (the `autorun` line).
- `--no-open` prints the report path instead of opening the browser. Unknown options exit with code 1.
- `cacheDriver: 'db-gzip'` (the default), `'db'` or `'file'` in the script settings chooses where the content and list caches live: db-gzip
  keeps everything of a host in one SQLite file with gzip-compressed item content, `<storagePath>/cache/<host>.gz.sqlite`;
  db is the same with plain content, `<host>.sqlite`; file keeps one small file per item under
  `<storagePath>/cache/<host>/`. The three caches are separate: a run with one driver does not see what another
  stored. The former `--cache` option is no longer supported. `cacheOnly: true` / `cache:` scans read the cache of the chosen driver, and with db and db-gzip they report items in a
  different order than with files (each item before its children, siblings by character code).
- File names: kebab-case and descriptive. A leading `_` marks helpers (`_setup.ts`); they are not run as scripts.

## 4. Script anatomy

```ts
import { autorun, log } from '../../src/api.ts';      // the whole public API; .js scripts use the same import
import type { Settings } from '../../src/api.ts';
import { SITE_ROOT, type ProjectNode } from './_setup.ts';

/* -------
   Autorun
   ------- */

autorun(import.meta.url);                               // keep: lets `node <script>` start the CLI

/* --------
   Settings
   -------- */

export const settings = (await import('./_setup.ts')).settings({
    env: 'local',                                       // which environment of _setup.ts to run against
    path: SITE_ROOT,                                    // required: string or string[] of content roots
    // format: 'csv',  cacheOnly: true,  excludePath: ['**/sandbox/**'],  references: true
});

/* -------
   Scripts
   ------- */

export function before(settings: Settings) {}          // optional, once before the first item
export function page(src: ProjectNode) {}              // each page   (also: asset, node | resource, property)
export function after(settings: Settings) {}           // optional, once at the end: emit aggregates here
```
- Keep the three banners (`Autorun`, `Settings`, `Scripts`); they are the project's template.
- In a `.js` script drop the type annotations and the `import type` line.
- `settings` must be an exported **object**. The project's `settings()` helper merges the shared defaults, the
  environment named by `env` and your options; see the settings table in `docs/USER-SCRIPT-API.md` §2. Every script
  should name its `env` explicitly: switching between local, DEV and the like is a one-word edit (the sample scripts
  use `env: 'local'`); without `env` the first environment of `_setup.ts` is used. Useful keys: `path`,
  `excludePath` (POSIX globs),
  `format` (`'html'` | `'csv'`), `cacheOnly`, `references`, `maxParallelNet` (or `maxParallel`), `maxParallelDisk`, `model`, `preprocessor`,
  `cacheResourceList` / `cacheResourceContent` (cache lifetime, e.g. `'1d'`), `cacheDriver` (cache format).

## 5. Dispatch and traversal (the rules that surprise people)

- Handlers are found **by function name**: export functions literally named `before`, `after`, `page`, `asset`,
  `node`, `resource` (same as `node`) or `property`. `export { foo as page }` is **not** recognised.
- For each item the CLI calls `page` (or `asset`), then `node`, then `resource`; a truthy result ends that chain.
  Then it walks down into the item's children and calls `node`/`resource`/`property` for each station.
- **Descent stops when a handler returns anything other than `undefined`** — `true`, `false`, `0`, `null` and **any
  Promise**, so every `async` handler stops descent. The common pattern is therefore one `page()` (often `async`)
  that searches its own subtree with `src.findNodes(...)` / `src.findProperties(...)` and returns `true`.
- Return nothing from `page()` when you want the CLI to call your `node()`/`property()` for every station
  (`samples/property-visitor.js`).
- A thrown error is logged with the item path; other items continue and the report is still written.
- `async` handlers are awaited before `after()` runs.

## 6. `Node` API cheat-sheet

Full reference: `docs/USER-SCRIPT-API.md` §4. On a page or asset, reading and searching happen in `jcr:content`.

| Need | Use |
|---|---|
| Components matching a condition | `src.findNodes((n) => n.getResourceType() === 'x/components/teaser')` |
| First match | `src.findNode(fn)`; properties: `findProperties(fn)` / `findProperty(fn)`; both: `findAll` / `find` |
| Text anywhere in a node or property | `n.containsText('phrase')` or a RegExp |
| Has a property | `n.containsProperty('name', value?, 'exact'?)` |
| Read a value | `n.get('jcr:title')`, nested `n.get('image/fileReference')` (raw JSON; arrays for multi-value) |
| Property value for a report | `p.getValue({ escapeHtml: true, highlight: 'phrase', wrapIn: 'code' })` |
| Identity | `getPath()`, `getName()`, `getResourceType()`, `getTemplate()`, `getTitle()`, `getPrimaryType()` |
| Type checks | `n.is('page' \| 'asset' \| 'node' \| 'property' \| '<primary type>')`, `isActivated()`, `isPublished()`, `isRedirected()` |
| Tree | `getChild('a/b')`, `getChildren()`, `getParent()`, `getAncestor(depth)`, `getNextSibling()`, `getPage()` |
| Links between pages (async) | `await src.findReferences(filter?, { maxDepth, maxResults })`, `findReferrers(...)` |
| Raw JSON | `n.getContentObject()` |
| HTTP GET of anything else | `await fetch(url)` (from the API; sends the session cookie, so only your AEM host) |

Domain model: the project's `_setup.ts` defines `ProjectNode extends Node` (samples: `getPublishUrl()`, `isTest()`
and an `isPublished()` that adds `isTest()` to the built-in one) and sets it as `settings.model`. The built-in `Node`
already has `isActivated()`, `isRedirected()` (`cq:redirectTarget`) and `isPublished()` (a page that is activated and
not redirected); override them in `ProjectNode` with the `override` keyword when the site differs (call
`super.isPublished()` to extend it; `isPublished()` uses `isRedirected()`, so overriding that one is enough for
redirects). Every node you receive — search results, parents, children, property nodes, reference results — is an
instance of the model. In TypeScript they are typed `Node`, so cast: `n as ProjectNode`. Methods must work on any
node, property nodes included.

Property nodes have paths `node@name`; a multi-value property gives one node per element, named `name[0]`, `name[1]`.

## 7. Reporting with `log`

| Call | Effect |
|---|---|
| `log.cell('Label', value)` | writes a cell; **a new row starts when the first column's label is written again** |
| `log.table('A', 'B', …)` | declares the columns and their order up front (needed in CSV, see below) |
| `log.footnote('label', text \| url)` | a click-to-expand note (or a link chip) on the last cell |
| `log.info('text')` | a plain line between tables (`'- x'` bullet, `'#x'` numbered); also printed to the console |
| `log.title('text')` | the report title |
| `log.warn(...)` / `log.error(...)` | console only (yellow/red); neither is included in HTML or CSV |
| `log.screen(...)` / `log.debug(...)` | console only |
| `log.withSpinner(fn, message)` | shows a spinner immediately while an async function runs; clears it on success or failure |

HTML and CSV reports show `0 results` when no report line or table cell was written, even if a title or columns
were declared. Check the console for errors: this message does not mean the scan succeeded.

Idioms:
- **One row per match:** write the complete record each time, starting with the first column (`log.cell('Page', …)`).
- **One row per page with several matches (HTML):** write `Page` once, then `log.cell('Component', x)` per match;
  the values stack inside the cell.
- **Aggregates:** collect into module-level `Map`s in `page()`, emit rows in `after()`.

HTML specifics: cell text is **raw HTML**: escape untrusted strings with `getValue({ escapeHtml: true })`. `0` and
`false` are shown; only an empty value (`''`, `undefined`, `null`) renders blank. Paths and URLs become links
automatically. A one-column table has one row per cell.
The `crx` chip defaults to CRXDE; set `crxBase: '/bin/browser.html'` in an environment in `_setup.ts` to link
to Composum Nodes instead. This changes report links only, not how content is sourced.

CSV specifics: the header is written with the first row, so a column first used in a later row is **dropped with
an error on the console only** — declare all columns with `log.table(...)`. Repeating a label in one row stacks the values in one cell.

Labels are turned into captions: camelCase gets spaces (`pageTitle` → `Page Title`), acronym runs stay together
(`Size KB` → `Size KB`), and the first letter is capitalised. Names given to `log.table` are used verbatim, so they
must equal that caption form or an extra column appears. Simplest: use plain capitalised words (`'Page'`,
`'Last modified'`) everywhere.

## 8. Gotchas

1. Every `async` handler stops descent (§5). Search with `find*` inside `page()` instead of relying on `node()`.
2. Nodes returned by `getParent()`, `getAncestor()` and `getNextSibling()` have paths **without** `/jcr:content`,
   and children of the item root have no parent. Build report paths from nodes returned by `find*`
   (`samples/component-after-component.ts`).
3. `getParent()` of a component directly under `jcr:content`, or of a property of `jcr:content`, is `null`.
4. `findReferences`/`findReferrers` only know items scanned in this run, find `/content/...` strings in any
   property (a link ends at a space or a non-ASCII letter), and resolve after the whole scan. Set `references: true` when you use them.
5. Highlighting text inside an absolute URL keeps the URL auto-linked.
6. `getResourceUrl(path)` treats absolute repository paths as absolute, including paths outside the scanned roots
   (for example a DAM path); a relative path is appended to the first configured root.
7. `fetchSync` blocks everything else while it waits; prefer `await fetch(...)` in an `async` handler.
8. `url` and `path` are required; without `maxParallelNet`/`maxParallel` and `maxParallelDisk` both limits are 16. Invalid settings stop the run with exit code 1.

## 9. Checking a script without a server

- **Cache:** after one approved online run, `cacheOnly: true` (or the path prefix `cache:`) re-runs the script on
  the downloaded content with no listing, no downloads and no login. A script's own `fetch` still goes online.
- **Fixtures:** `test/samples.test.ts` shows how to run a script end to end against hand-written JSON: it writes
  content files into a temporary cache folder, points `storagePath` at it, sets `cacheOnly: true` and starts
  `node src/app.ts <script> --no-open` with `cacheDriver: 'file'` (a local mock server answers the few requests a script makes itself).
- **Types:** `npm run typecheck` checks all `.ts` scripts. JavaScript scripts are not checked.

## 10. Samples (`script/samples/`, WKND demo site)

Start from the closest sample. All run as `npm run snail -- samples/<name>`.

| Sample | Shows |
|---|---|
| `component-usage.js` | `findNodes` over every page, counting into a `Map`, `before`/`after`, `log.title`, `log.info` |
| `text-search.js` | `findProperties` + `containsText`, `getValue` with `escapeHtml`/`highlight`/`wrapIn`, one row per page with stacked cells |
| `page-inventory.js` | CSV output with `log.table`, page properties, the domain model (`isPublished`, `isRedirected`, `getPublishUrl`, `isTest`) |
| `link-graph.js` | `references: true`, `findReferrers`/`findReferences` with filter and options, `obtainedVia` routes in a footnote |
| `property-visitor.js` | No `page()` result: per-station `node()` and `property()` handlers, multi-value elements, property-name dictionary |
| `broken-asset-links.js` | Collecting paths with a RegExp, `await fetch` (GET) in `after()`, footnotes |
| `images-without-alt.ts` | TypeScript script, CSV with one row per finding, reading component properties |
| `structure-checks.ts` | Navigation: `getChild`, `getChildren`, `getParent`, `getAncestor`, `getNextSibling`; several rules in one report |
| `asset-report.ts` | `asset()` over the DAM, metadata via `get('metadata/…')`, `isActivated`, CSV, totals in `after()` |
| `offline-scan.ts` | `cacheOnly`, several roots (`path` array), `excludePath` globs, pages and assets in one run |
| `custom-model-and-preprocessor.ts` | Extending the model class in a script, `settings.preprocessor` cleaning the JSON before the visit |
| `component-after-component.ts` | A component that follows another inside a container (sibling order, parent/ancestor checks) |

`_setup.ts` (environments, shared settings, site constants, `ProjectNode`, `settings()`) is the sample setup template;
copy it to the project folder and edit the copy as described in §3.

## 11. Where to read more

- `docs/USER-SCRIPT-API.md`: the complete contract — every setting, handler rule, `Node` method, `log` function and
  the exact row/cell semantics of HTML and CSV.
- The source of the public facade: `src/api.ts`; the `Node` class: `src/processor/node.ts` (read-only reference).
