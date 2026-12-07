import { forwarded } from './console-sink.ts';
import { progressBar } from './progressbar.ts';
import { Spinner } from './spinner.ts';
import { toCaption } from './text-utils.ts';
import { isObject, isString, truncate } from '../utils.ts';
import type { ProgressOptions } from '../types.ts';

const ANSI_BOLD = '\x1b[1m';
const ANSI_COLORS = {
    black: '\x1b[30m',
    'bg-black': '\x1b[40m',
    blue: '\x1b[34m',
    'bg-blue': '\x1b[44m',
    cyan: '\x1b[36m',
    'bg-cyan': '\x1b[46m',
    gray: '\x1b[90m',
    'bg-gray': '\x1b[100m',
    green: '\x1b[32m',
    'bg-green': '\x1b[42m',
    magenta: '\x1b[35m',
    'bg-magenta': '\x1b[45m',
    red: '\x1b[31m',
    'bg-red': '\x1b[41m',
    yellow: '\x1b[33m',
    'bg-yellow': '\x1b[43m',
    white: '\x1b[37m',
    'bg-white': '\x1b[47m',
} as const;
const ANSI_RESET = '\x1b[0m';

const ANSI_ERASE_LINE = '\x1b[2K';
const ANSI_MOVE_LEFT = '\x1b[1000D';
const ANSI_MOVE_UP = '\x1b[1A';

const THROTTLE = 200;

export class ConsoleAppender {
    private readonly spinner = new Spinner();
    private progressLines = 0;
    private lastProgressAt = 0;

    debug(...args: unknown[]): void {
        if (forwarded('debug', args)) {
            return;
        }
        this.reset();
        this.log(ANSI_COLORS.gray, ...args);
    }

    error(...args: unknown[]): void {
        if (forwarded('error', args)) {
            return;
        }
        this.reset();
        this.log(ANSI_COLORS.red, ...args);
    }

    info(...args: unknown[]): void {
        if (forwarded('info', args)) {
            return;
        }
        this.reset();
        this.log(ANSI_COLORS.black, ...args);
    }

    warn(...args: unknown[]): void {
        if (forwarded('warn', args)) {
            return;
        }
        this.reset();
        this.log(ANSI_COLORS.yellow, ...args);
    }

    private log(style: string, ...args: unknown[]): void {
        const [first] = args;
        if (args.length === 1 && isObject(first)) {
            process.stdout.write(style + toConsoleString(first) + ANSI_RESET + '\n');
            return;
        }
        let message = '';
        for (const arg of args) {
            if (message.length) {
                message += ' ';
            }
            if (isTagged(arg)) {
                const { style: tagStyle, text } = parseTaggedMessage(String(arg));
                message += (parseStyle(tagStyle) || style) + text + ANSI_RESET;
            } else {
                message += style + (isObject(arg) ? arg.toString() : String(arg)) + ANSI_RESET;
            }
        }
        process.stdout.write(ANSI_ERASE_LINE + message + '\n');
    }

    progress(...args: unknown[]): void {
        if (!args.length) {
            return;
        }
        const now = Date.now();
        if (now - this.lastProgressAt < THROTTLE) {
            return;
        }
        this.lastProgressAt = now;
        const strings = args.filter(isString);
        const options = args.find((arg) => isObject(arg)) as ProgressOptions | undefined;
        let prefix = strings.length > 1 ? strings[0] : '';
        if (prefix) {
            strings.shift();
        }
        let message = strings.join(' ');
        if (options && options.current && options.total) {
            message = progressBar(options.current, options.total) + ' ' + message;
        } else {
            message = this.spinner.symbol + ' ' + message;
        }
        if (options && (options.time || options.rate || options.overall)) {
            let timeAndRate = '';
            if (options.time) {
                timeAndRate += options.time;
            }
            if (options.rate) {
                timeAndRate += `${timeAndRate.length ? ' | ' : ''}${options.rate}`;
            }
            if (options.overall) {
                timeAndRate += `${timeAndRate.length ? ' | ' : ''}...${options.overall}`;
            }
            if (prefix) {
                prefix = `${prefix} (${timeAndRate})`;
            } else {
                message = `${message} (${timeAndRate})`;
            }
        }
        let fullMessage = truncate(message, process.stdout.columns || 80, /\(.+?\)$/);
        let lineCount = 1;
        if (prefix) {
            fullMessage = prefix + '\n' + fullMessage;
            lineCount++;
        }
        fullMessage = ANSI_COLORS.green + fullMessage + ANSI_RESET;
        this.updateProgress(fullMessage, lineCount);
    }

    reset(): void {
        this.updateProgress();
        this.spinner.reset();
        this.lastProgressAt = 0;
    }

    private updateProgress(message = '', lineCount = 0): void {
        let command = '';
        if (this.progressLines > 0) {
            command = ANSI_MOVE_LEFT + ANSI_ERASE_LINE;
            for (let i = 1; i < this.progressLines; i++) {
                command += ANSI_MOVE_UP + ANSI_ERASE_LINE;
            }
        }
        command += message;
        if (command.length) {
            process.stdout.write(command);
        }
        this.progressLines = lineCount;
    }
}

/* ---------------
   Service methods
   --------------- */

function isTagged(value: unknown): boolean {
    const text = String(value);
    return /^<\w+/.test(text) && /<\/\w+>$/.test(text);
}

function parseStyle(value: string): string {
    if (!value) {
        return '';
    }
    const styles: Record<string, string> = {};
    value
        .split(';')
        .filter(Boolean)
        .filter((style) => style.includes(':'))
        .forEach((style) => {
            const parts = style.split(':');
            styles[(parts[0] as string).trim()] = (parts[1] as string).trim();
        });
    let result = '';
    const color = styles.color;

    if (color) {
        result += ANSI_COLORS[color as keyof typeof ANSI_COLORS] || '';
    }
    const backgroundColor = styles['background-color'] || styles.background;
    if (backgroundColor) {
        result += ANSI_COLORS[('bg-' + backgroundColor) as keyof typeof ANSI_COLORS] || '';
    }
    const fontWeight = styles['font-weight'];
    if (fontWeight === 'bold') {
        result += ANSI_BOLD;
    }
    return result;
}

function parseTaggedMessage(value: string): { style: string; text: string } {
    const tag = (value.match(/^<(.+?)>/) as RegExpMatchArray)[1] as string;
    const styleMatch = tag.match(/style="(.+?)"/);
    const style = styleMatch ? (styleMatch[1] as string) : '';
    const text = (value.match(/>([^<]+)</) as RegExpMatchArray)[1] as string;
    return { style, text };
}

function toConsoleString(obj: Record<string, unknown>): string {
    let result = '';
    for (const key of Object.keys(obj)) {
        const caption = toCaption(key);
        result += `\n${ANSI_COLORS.blue}${caption}${ANSI_RESET}: ${obj[key]}`;
    }
    return result;
}
