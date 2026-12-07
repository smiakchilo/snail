import { isObject, trimUrl } from '../utils.ts';
import { active as user } from '../user.ts';

export function toCaption(value: string): string {
    let result = value.replace(/\s+/g, ' ').trim();
    if (/^[A-Z0-9]+$/.test(result)) {
        return result;
    }
    result = result
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .trim();
    return result.charAt(0).toUpperCase() + result.slice(1);
}

export function toHtmlString(...args: unknown[]): string {
    let result = '';
    for (const arg of args) {
        if (result.length) {
            result += ' ';
        }
        if (Array.isArray(arg)) {
            if (arg.length > 1) {
                result += '<ol>' + arg.map((a) => '<li>' + toHtml(a) + '</li>').join('') + '</ol>';
            } else {
                result += toHtml(arg[0]);
            }
        } else if (isObject(arg)) {
            for (const key of Object.keys(arg)) {
                const caption = toCaption(key);
                result += ` ${caption}: ${toHtml(arg[key])}`;
            }
        } else {
            result += toHtml(arg);
        }
    }
    return result;
}

function toHtml(value: unknown): string {
    if (value === undefined || value === null || value === '') {
        return '&nbsp;';
    }
    let result = String(value).replace(/\n/g, '<br>');
    result = processAnchors(result);
    return result;
}

function processAnchors(value: string): string {
    if (
        !value.includes('://') &&
        !['/apps/', '/conf/', '/content/', '/etc/', '/libs/'].some((prefix) => value.includes(prefix))
    ) {
        return value;
    }
    const hasEscapedMarks = value.includes('<mark>');
    const markedValue = hasEscapedMarks ? value.replace(/<(\/?mark)>/g, '[$1]') : value;
    const plainOffsets: number[] = [];
    const plainCharacters: string[] = [];
    for (let index = 0; index < markedValue.length;) {
        const marker = hasEscapedMarks ? /^\[\/?mark]/.exec(markedValue.slice(index)) : null;
        if (marker) {
            index += marker[0].length;
        } else {
            plainOffsets.push(index);
            plainCharacters.push(markedValue.charAt(index));
            index++;
        }
    }
    const plainValue = plainCharacters.join('');
    plainOffsets.push(markedValue.length);

    const matches = [
        ...plainValue.matchAll(
            /https?:\/\/[^\s'"<>]+|(?<!\w)\/(?:apps|conf|content|etc|libs)(?:\/(?:\w+:)?[-\w%.:()]+)*/g,
        ),
    ];
    let result = '';
    let cursor = 0;
    for (const match of matches) {
        const matchText = match[0];
        const matchIndex = match.index;
        let start = plainOffsets[matchIndex] as number;
        let end = plainOffsets[matchIndex + matchText.length] as number;
        while (markedValue.slice(start - 6, start) === '[mark]') {
            start -= 6;
        }
        while (markedValue.slice(end, end + 7) === '[/mark]') {
            end += 7;
        }
        if (start < cursor) {
            continue;
        }

        const trailingColon = matchText.startsWith('/') && matchText.endsWith(':');
        let linkText = markedValue.slice(start, end);
        if (trailingColon) {
            linkText = linkText.replace(/:((?:\[\/mark])*)$/, '$1');
        }
        let href = trailingColon ? matchText.slice(0, -1) : matchText;
        // In the "obtainedVia" section a page or asset address can be followed by its internal node path
        const trailingJcrContent = findTrailingJcrContentNode(plainValue, matchIndex + matchText.length);
        if (trailingJcrContent) {
            href += '/' + trailingJcrContent;
        }
        const anchor = `<a href="${processAnchorHref(href)}" target="_blank">${processAnchorText(linkText)}</a>`;
        result += markedValue.slice(cursor, start) + addServiceLinks(anchor, href) + (trailingColon ? ':' : '');
        cursor = end;
    }
    result += markedValue.slice(cursor);
    return hasEscapedMarks ? result.replace(/\[(\/?mark)]/g, '<$1>') : result;
}

function findTrailingJcrContentNode(src: string, offset: number): string | undefined {
    if (offset >= src.length) {
        return;
    }
    const substring = src.substring(offset).trim();
    if (substring.startsWith('jcr:content')) {
        const continuation = /jcr:content(?:\/(?:\w+:)?[-\w%.:]+)*/.exec(substring);
        return continuation ? continuation[0] : '';
    }
}

function processAnchorHref(value: string): string {
    if (!value.startsWith('/')) {
        return value;
    }
    const url = new URL(getUrl() + value);
    if (!isAsset(url.pathname)) {
        const extension =
            url.pathname.includes('jcr:content') || url.pathname.includes('_jcr_content') ? '.json' : '.html';
        url.pathname += extension;
        if (extension === '.html') {
            url.searchParams.set('wcmmode', 'disabled');
        }
    }
    return url.toString();
}

function processAnchorText(value: string): string {
    return value.replace(/[\/?&=]/g, (match: string, offset: number) => {
        if (match === '/') {
            if (offset === 0) {
                return '/';
            }
            const prev = value.charAt(offset - 1);
            if (prev === ':' || prev === '/' || prev === '[') {
                return '/';
            }
            return '<wbr>/';
        }
        if (match === '=') {
            return '=<wbr>';
        }
        return '<wbr>' + match;
    });
}

function addServiceLinks(anchor: string, href: string): string {
    if (!href.startsWith('/')) {
        return anchor;
    }

    // A path ending in `.html`/`.json` is a page (or its content) outside the DAM, and a file inside it
    const thisIsAsset = isAsset(href) && (href.startsWith('/content/dam/') || !/\.(html?|json)$/i.test(href));
    let editHref = getUrl();
    if (thisIsAsset) {
        editHref += '/assetdetails.html';
    } else {
        editHref += '/editor.html';
    }
    editHref += extractPagePath(href);
    if (!thisIsAsset && !editHref.endsWith('.html')) {
        editHref += '.html';
    }
    const crxBase = user?.settings.crxBase ?? '/crx/de/index.jsp#';
    const crxPrefix = /^https?:\/\//i.test(crxBase) ? crxBase : getUrl() + crxBase;
    let crxHref = crxPrefix.replace(/\/+$/, '') + href.replace(/:/g, '%3A');
    if (!thisIsAsset) {
        crxHref = crxHref.replace(/\.\w{2,4}$/g, '');
    }
    return `${anchor}<wbr><note><a href="${editHref}" target="_blank">edit</a></note><note><a href="${crxHref}" target="_blank">crx</a></note><wbr>`;
}

function extractPagePath(url: string): string {
    if (url.includes('/jcr:content')) {
        return url.substring(0, url.indexOf('/jcr:content'));
    } else if (url.includes('/_jcr_content')) {
        return url.substring(0, url.indexOf('/_jcr_content'));
    }
    return url;
}

function getUrl(): string {
    if (user && user.settings && user.settings.url) {
        return trimUrl(user.settings.url);
    }
    return 'http://localhost:4502';
}

const ASSET_EXTENSIONS = [
    ...['css', 'html', 'js', 'json', 'xml', 'txt', 'csv', 'zip', 'pdf'],
    ...['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'],
    ...['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg', 'tif', 'tiff'],
    ...['mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'avi', 'm4v'],
    ...['woff', 'woff2', 'ttf', 'otf', 'eot'],
];
const ASSET_EXTENSION = new RegExp(`\\.(${ASSET_EXTENSIONS.join('|')})$`, 'i');

function isAsset(path: string): boolean {
    return ASSET_EXTENSION.test(path);
}
