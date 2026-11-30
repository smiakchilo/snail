export class Spinner {
    static readonly SYMBOLS = ['|', '/', '-', '\\'];

    private index = 0;

    constructor() {
        this.reset();
    }

    get symbol(): string {
        if (this.index >= Spinner.SYMBOLS.length) {
            this.index = 0;
        }
        return Spinner.SYMBOLS[this.index++] as string;
    }

    reset(): void {
        this.index = 0;
    }
}
