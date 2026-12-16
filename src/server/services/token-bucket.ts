interface Bucket {
  tokens: number;
  updatedAt: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
  ) {}

  take(key: string, now = Date.now()): boolean {
    const existing = this.buckets.get(key);

    if (!existing) {
      this.buckets.set(key, { tokens: this.capacity - 1, updatedAt: now });
      this.prune(now);
      return this.capacity >= 1;
    }

    const elapsedSeconds = Math.max(0, (now - existing.updatedAt) / 1000);
    const tokens = Math.min(this.capacity, existing.tokens + elapsedSeconds * this.refillPerSecond);

    if (tokens < 1) {
      existing.tokens = tokens;
      existing.updatedAt = now;
      return false;
    }

    existing.tokens = tokens - 1;
    existing.updatedAt = now;
    return true;
  }

  private prune(now: number): void {
    if (this.buckets.size < 1000) return;
    const staleBefore = now - 60 * 60 * 1000;
    for (const [key, bucket] of this.buckets) {
      if (bucket.updatedAt < staleBefore) this.buckets.delete(key);
    }
  }
}
