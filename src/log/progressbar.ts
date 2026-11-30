const BAR_LENGTH = 20;

export function progressBar(current: number, total: number): string {
    const progress = Math.min(1, current / total);
    const completed = Math.round(BAR_LENGTH * progress);
    const remaining = BAR_LENGTH - completed;
    return `${Math.round(progress * 100)}% ` + '█'.repeat(completed) + '░'.repeat(remaining) + ` (${current}/${total})`;
}
