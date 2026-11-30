export abstract class FileAppender {
    readonly filePath: string;

    constructor(filePath: string) {
        this.filePath = filePath;
    }

    abstract cell(...args: unknown[]): void;

    abstract error(...args: unknown[]): void;

    abstract footnote(...args: unknown[]): void;

    abstract info(...args: unknown[]): void;

    abstract table(...args: unknown[]): void;

    abstract title(...args: unknown[]): void;

    abstract warn(...args: unknown[]): void;

    /**
     * Finishes the file and resolves to the number of bytes written; rejects if the file cannot be written
     */
    abstract end(): Promise<number>;
}
