import { isObject, trimUrl } from '../utils.ts';
import { active as user } from '../user.ts';

export function toCaption(value: string): string {
    let result = value.replace(/\s+/g, ' ').trim();
    if (/^[A-Z0-9]+$/.test(result)) {
        return result;
    }
    result = value.replace(/([A-Z])(?![A-Z\s])/g, ' $1').trim();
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
    if (!value) {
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
    let result = value;
    let hasEscapedMarks = false;
    if (value.includes('<mark>')) {
        result = result.replace(/<(\/?mark)>/g, '[$1]');
        hasEscapedMarks = true;
    }
    result = result.replace(
        /https?:\/\/[^\s'"<>]+|(?<!\w)\/(?:apps|conf|content|etc|libs)(?:\/(?:\w+:)?[-\w%.:()]+)*/g,
        (match: string, offset: number) => {
            const trailingColon = match.startsWith('/') && match.endsWith(':');
            const linkText = trailingColon ? match.slice(0, -1) : match;
            let href = linkText.replace(/\[\/?mark]/g, '');
            // Here we process a special case that may occur in the "obtainedVia" section where a page/asset address is
            // followed by the internal node address, space-delimited
            const trailingJcrContent = findTrailingJcrContentNode(result, offset + match.length);
            if (trailingJcrContent) {
                href += '/' + trailingJcrContent;
            }
            const anchor = `<a href="${processAnchorHref(href)}" target="_blank">${processAnchorText(linkText)}</a>`;
            return addServiceLinks(anchor, href) + (trailingColon ? ':' : '');
        },
    );
    if (hasEscapedMarks) {
        result = result.replace(/\[(\/?mark)]/g, '<$1>');
    }
    return result;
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

    const thisIsAsset = isAsset(href);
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
    let crxHref = getUrl() + '/crx/de/index.jsp#' + href.replace(/:/g, '%3A');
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

function isAsset(path: string): boolean {
    return /\.(css|html|jpg|js|json|mp4|pdf|png|svg|tiff|webm|wepb|xml|zip)$/i.test(path);
}
