export class TaskQueue {
    constructor(maxParallel, onCompleted) {
        this.maxParallel = maxParallel;
        this.onCompleted = onCompleted ? [onCompleted] : null;
        this.queue = [];
        this.activeCount = 0;
    }

    async completed() {
        return new Promise((resolve) => {
            this.onCompleted = this.onCompleted || [resolve];
            if (this.activeCount === 0 && this.queue.length === 0) {
                this.onCompleted.forEach((callback) => callback());
            }
        });
    }

    runNext() {
        if (this.activeCount < this.maxParallel && this.queue.length > 0) {
            const task = this.queue.shift();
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

    retrieve(task) {
        return new Promise((resolve) => {
            this.submit(async () => {
                const result = await task();
                resolve(result);
            })
        });
    }

    submit(task) {
        this.queue.push(task);
        this.runNext();
    }
}