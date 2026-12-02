import { autorun, log, type JcrObject, type JcrValue } from '../../src/api.ts';
import { COMPONENTS, SITE_ROOT, ProjectNode } from './_setup.ts';

/*
   Magazine articles with author, word count and reading time, read through a custom model class, with the
   content cleaned by a preprocessor before the script sees it.

   Shows: extending the domain model (`settings.model`) with your own methods, casting derived nodes to the model
   in TypeScript, `settings.preprocessor` (runs on the raw JSON of every item, downloaded or cached, before any
   processor), HTML report with footnotes.
*/

/* -------
   Autorun
   ------- */

// Do not remove this section. This is used to run the script directly from the command line or from an IDE

autorun(import.meta.url);

/* -----
   Model
   ----- */

// Declared before Settings, because the settings refer to the class and classes cannot be used before their line

const WORDS_PER_MINUTE = 200;

/**
 * Every page, and every node derived from it (find* results, children, parents...), is an ArticleNode
 */
class ArticleNode extends ProjectNode {
    isArticle(): boolean {
        return this.is('page') && this.path.includes('/magazine/') && !!this.findNode((n) => n.getResourceType() === COMPONENTS.byline);
    }

    getAuthor(): string {
        const byline = this.findNode((n) => n.getResourceType() === COMPONENTS.byline);
        return String(byline?.get('name') ?? '');
    }

    getWordCount(): number {
        return this.findNodes((n) => n.getResourceType() === COMPONENTS.text)
            .map((n) => String(n.get('text') ?? '').replace(/<[^>]*>/g, ' '))
            .join(' ')
            .split(/\s+/)
            .filter(Boolean).length;
    }
}

/**
 * Removes layout data (`cq:responsive`) that the report never needs. The function receives the item's raw JSON
 * (the content of `jcr:content`) and returns the JSON to use; it may change it in place. A thrown error or a
 * returned `{ _error: 'reason' }` skips the item and reports the reason
 */
function preprocessor(path: string, content: JcrObject): JcrObject {
    removeKey(content, 'cq:responsive');
    return content;
}

function removeKey(value: JcrValue, key: string): void {
    if (Array.isArray(value)) {
        value.forEach((element) => removeKey(element, key));
    } else if (value && typeof value === 'object') {
        delete value[key];
        Object.values(value).forEach((child) => removeKey(child, key));
    }
}

/* --------
   Settings
   -------- */

// Do not remove this section. Add custom settings for this particular script inside curly braces.
// You will at least need "env" (an environment from _setup.ts) and "path" (the search path)

export const settings = (await import('./_setup.ts')).settings({

    env: 'local',
    path: SITE_ROOT,
    model: ArticleNode,
    preprocessor

});

/* -------
   Scripts
   ------- */

export function page(src: ArticleNode): boolean {
    if (!src.isArticle()) {
        return true;
    }
    const words = src.getWordCount();
    log.cell('Article', src.getTitle() ?? src.getPath());
    log.footnote('path', src.getPath());
    log.cell('Author', src.getAuthor());
    log.cell('Words', String(words));
    log.cell('Reading time', `${Math.max(1, Math.round(words / WORDS_PER_MINUTE))} min`);

    // Nodes found inside the page are ArticleNodes too. TypeScript types them as Node: cast to use model methods
    const firstText = src.findNode((n) => n.getResourceType() === COMPONENTS.text) as ArticleNode | undefined;
    log.cell('First text block words', String(firstText?.getWordCount() ?? 0));
    return true;
}
