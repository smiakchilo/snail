const PREDICTION_THRESHOLD_SEC = 10;
const SEC_TO_MIN_THRESHOLD_SEC = 60;

export class Timer {
    private readonly start: [number, number];

    constructor() {
        this.start = process.hrtime();
    }
    elapsed(): string {
        const diff = process.hrtime(this.start);
        return hrtimeToMinutesSeconds(diff);
    }
    overall(current: number, total: number): string {
        const diff = process.hrtime(this.start);
        const seconds = hrtimeToSeconds(diff);
        if (seconds < PREDICTION_THRESHOLD_SEC) {
            return '';
        }
        const rate = current / seconds;
        const overall = total / rate;
        return secondsToMinutesSeconds(overall);
    }
    rate(count: number): string {
        const diff = process.hrtime(this.start);
        const seconds = hrtimeToSeconds(diff);
        return (count / seconds).toFixed(1) + ' p/s';
    }
}

export function isNewerThan(
    time: number | null | undefined,
    span: string | number | boolean | null | undefined,
): boolean {
    if (!time || isNaN(time)) {
        return false;
    }
    if (span === true) {
        return true;
    }
    const spanValue = parseSpan(span);
    return Date.now() - time < spanValue;
}

function parseSpan(span: string | number | boolean | null | undefined): number {
    if (!span) {
        return 0;
    }
    span = span.toString().trim();
    if (span.endsWith('ms')) {
        const result = parseInt(span.substring(0, span.length - 2).trim());
        return isNaN(result) ? 0 : result;
    }
    for (const unit of ['s', 'sec']) {
        if (span.endsWith(unit)) {
            const result = parseInt(span.substring(0, span.length - unit.length).trim());
            return isNaN(result) ? 0 : result * 1000;
        }
    }
    for (const unit of ['m', 'min']) {
        if (span.endsWith(unit)) {
            const result = parseInt(span.substring(0, span.length - unit.length).trim());
            return isNaN(result) ? 0 : result * 60 * 1000;
        }
    }
    for (const unit of ['h', 'hr']) {
        if (span.endsWith(unit)) {
            const result = parseInt(span.substring(0, span.length - unit.length).trim());
            return isNaN(result) ? 0 : result * 60 * 60 * 1000;
        }
    }
    if (span.endsWith('d')) {
        const result = parseInt(span.substring(0, span.length - 1).trim());
        return isNaN(result) ? 0 : result * 24 * 60 * 60 * 1000;
    }

    const result = parseInt(span);
    return isNaN(result) ? 0 : result;
}

function hrtimeToMinutesSeconds(hrtime: [number, number]): string {
    const seconds = hrtimeToSeconds(hrtime);
    if (seconds < SEC_TO_MIN_THRESHOLD_SEC) {
        return `${seconds.toFixed(1)} sec`;
    }
    const minutes = Math.floor(seconds / 60);
    return `${minutes} min ${(seconds - minutes * 60).toFixed(1)} sec`;
}

function hrtimeToSeconds(hrtime: [number, number]): number {
    return hrtime[0] + hrtime[1] / 1e9;
}

function secondsToMinutesSeconds(seconds: number): string {
    if (seconds < 60) {
        return `${seconds.toFixed(1)} sec`;
    }
    const minutes = Math.floor(seconds / 60);
    return `${minutes} min ${(seconds - minutes * 60).toFixed(1)} sec`;
}
