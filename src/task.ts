export type Task = () => Promise<unknown>;

export class TaskQueue {
    private readonly maxParallel: number;
    private onCompleted: Array<() => void> | null;
    private readonly queue: Task[] = [];
    private readonly errors: unknown[] = [];
    private activeCount = 0;

    constructor(maxParallel: number, onCompleted?: () => void) {
        this.maxParallel = maxParallel;
        this.onCompleted = onCompleted ? [onCompleted] : null;
    }

    async completed(): Promise<void> {
        return new Promise((resolve, reject) => {
            const finish = (): void => {
                if (this.errors.length) {
                    reject(this.errors[0]);
                } else {
                    resolve();
                }
            };
            this.onCompleted = this.onCompleted || [];
            this.onCompleted.push(finish);
            if (this.activeCount === 0 && this.queue.length === 0) {
                this.onCompleted.forEach((callback) => callback());
            }
        });
    }

    private runNext(): void {
        const task = this.queue[0];
        if (this.activeCount < this.maxParallel && task) {
            this.queue.shift();
            this.activeCount++;
            const finish = (): void => {
                this.activeCount--;
                if (this.activeCount === 0 && this.queue.length === 0) {
                    this.onCompleted && this.onCompleted.forEach((callback) => callback());
                } else {
                    this.runNext();
                }
            };
            Promise.resolve()
                .then(task)
                .then(
                    () => {
                        finish();
                    },
                    (error: unknown) => {
                        this.errors.push(error);
                        finish();
                    },
                );
        }
    }

    retrieve<T>(task: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            this.submit(async () => {
                try {
                    resolve(await task());
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    submit(task: Task): void {
        this.queue.push(task);
        this.runNext();
    }
}
