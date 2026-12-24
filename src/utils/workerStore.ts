import type { Store, Options } from "express-rate-limit";

export class WorkerStore implements Store {
    public readonly localKeys = true;
    public readonly prefix?: string;

    private hits = new Map<string, { totalHits: number; resetTime: Date }>();
    private windowMs = 60_000;

    constructor(options?: { prefix?: string }) {
        if (options?.prefix) {
            this.prefix = options.prefix;
        }
    }

    init(options: Options) {
        this.windowMs = options.windowMs;
    }

    private pruneExpired(now: number) {
        for (const [k, v] of this.hits) {
            if (v.resetTime.getTime() <= now) {
                this.hits.delete(k);
            }
        }
    }

    increment(key: string) {
        const now = Date.now();
        if (this.hits.size > 1000) {
            this.pruneExpired(now);
        }
        let item = this.hits.get(key);
        if (!item || item.resetTime.getTime() <= now) {
            item = { totalHits: 0, resetTime: new Date(now + this.windowMs) };
            this.hits.set(key, item);
        }
        item.totalHits++;
        return { ...item };
    }

    decrement(key: string) {
        const item = this.hits.get(key);
        if (item && item.totalHits > 0) item.totalHits--;
    }

    resetKey(key: string) {
        this.hits.delete(key);
    }

    resetAll() {
        this.hits.clear();
    }

    shutdown() {
        this.hits.clear();
    }
}