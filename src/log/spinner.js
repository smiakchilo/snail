export class Spinner {
    static SYMBOLS = ['|', '/', '-', '\\'];

    constructor() {
        this.reset();
    }

    get symbol() {
        if (this.index >= Spinner.SYMBOLS.length) {
            this.index = 0;
        }
        return Spinner.SYMBOLS[this.index++];
    }

    reset() {
        this.index = 0;
    }
}