export class FileAppender {
    constructor(filePath) {
        this.filePath = filePath;
    }

    cell() {
        throw new Error('Must implement in a subclass');
    }

    error() {
        throw new Error('Must implement in a subclass');
    }

    footnote() {
        throw new Error('Must implement in a subclass');
    }

    info() {
        throw new Error('Must implement in a subclass');
    }

    table() {
        throw new Error('Must implement in a subclass');
    }

    title() {
        throw new Error('Must implement in a subclass');
    }

    warn() {
        throw new Error('Must implement in a subclass');
    }

    end() {
        throw new Error('Must implement in a subclass');
    }
}