import { describe, expect, it } from 'vitest';
import { TokenBucketLimiter } from './token-bucket';

describe('TokenBucketLimiter', () => {
  it('enforces the burst capacity and refills over time', () => {
    const limiter = new TokenBucketLimiter(2, 1);

    expect(limiter.take('user', 0)).toBe(true);
    expect(limiter.take('user', 0)).toBe(true);
    expect(limiter.take('user', 0)).toBe(false);
    expect(limiter.take('user', 500)).toBe(false);
    expect(limiter.take('user', 1000)).toBe(true);
    expect(limiter.take('user', 1000)).toBe(false);
  });

  it('keeps buckets independent per key', () => {
    const limiter = new TokenBucketLimiter(1, 1);

    expect(limiter.take('a', 0)).toBe(true);
    expect(limiter.take('a', 0)).toBe(false);
    expect(limiter.take('b', 0)).toBe(true);
  });

  it('never exceeds the capacity after a long idle period', () => {
    const limiter = new TokenBucketLimiter(3, 10);

    expect(limiter.take('user', 0)).toBe(true);
    expect(limiter.take('user', 60_000)).toBe(true);
    expect(limiter.take('user', 60_000)).toBe(true);
    expect(limiter.take('user', 60_000)).toBe(true);
    expect(limiter.take('user', 60_000)).toBe(false);
  });
});
