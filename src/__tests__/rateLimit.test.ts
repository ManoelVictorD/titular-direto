import { describe, it, expect } from 'vitest';
import { LoginRateLimiter } from '../auth.js';
import { RateLimiter } from '../rateLimit.js';

describe('RateLimiter (API/webhook)', () => {
  it('permite até o máximo e depois retorna Retry-After em segundos', () => {
    const limiter = new RateLimiter(2, 60_000);
    expect(limiter.check('127.0.0.1', 1000)).toBe(0);
    expect(limiter.check('127.0.0.1', 1000)).toBe(0);
    const retryAfter = limiter.check('127.0.0.1', 1000);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(limiter.check('10.0.0.1', 1000)).toBe(0);
    expect(limiter.check('127.0.0.1', 1000 + 60_000)).toBe(0);
  });
});

describe('LoginRateLimiter (bloqueio progressivo)', () => {
  it('5 falhas -> bloqueio de 15 min; reincidência na mesma hora -> 60 min', () => {
    const limiter = new LoginRateLimiter();
    const key = '127.0.0.1';
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i++) {
      expect(limiter.isBlocked(key, t0)).toBe(false);
      limiter.recordFailure(key, t0);
    }
    expect(limiter.isBlocked(key, t0)).toBe(true);
    expect(limiter.retryAfterSeconds(key, t0)).toBe(15 * 60);
    const t1 = t0 + 15 * 60 * 1000;
    expect(limiter.isBlocked(key, t1)).toBe(false);
    for (let i = 0; i < 5; i++) limiter.recordFailure(key, t1);
    expect(limiter.isBlocked(key, t1)).toBe(true);
    expect(limiter.retryAfterSeconds(key, t1)).toBe(60 * 60);
    limiter.recordSuccess(key);
    expect(limiter.isBlocked(key, t1)).toBe(false);
  });
});
