export type Task = () => Promise<unknown>;

export class TaskQueue {
    private readonly maxParallel: number;
    private onCompleted: Array<() => void> | null;
    private readonly queue: Task[] = [];
    private activeCount = 0;

    constructor(maxParallel: number, onCompleted?: () => void) {
        this.maxParallel = maxParallel;
        this.onCompleted = onCompleted ? [onCompleted] : null;
    }

    async completed(): Promise<void> {
        return new Promise((resolve) => {
            this.onCompleted = this.onCompleted || [resolve];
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
            task().finally(() => {
                this.activeCount--;
                if (this.activeCount === 0 && this.queue.length === 0) {
                    this.onCompleted && this.onCompleted.forEach((callback) => callback());
                } else {
                    this.runNext();
                }
            });
        }
    }

    retrieve<T>(task: () => Promise<T>): Promise<T> {
        return new Promise((resolve) => {
            this.submit(async () => {
                const result = await task();
                resolve(result);
            })
        });
    }

    submit(task: Task): void {
        this.queue.push(task);
        this.runNext();
    }
}
