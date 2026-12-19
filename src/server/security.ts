import crypto from 'node:crypto';
import type http from 'node:http';

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function verifyAccessCode(expected: string, provided: string | undefined): boolean {
  if (!expected) return true;
  if (!provided) return false;
  // 先哈希再 timingSafeEqual，避免泄露口令长度
  return crypto.timingSafeEqual(sha256Digest(expected), sha256Digest(provided));
}

export function getClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    const xReal = req.headers['x-real-ip'];
    if (typeof xReal === 'string' && xReal.trim()) {
      return xReal.trim();
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private lastCleanup = Date.now();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  allow(key: string, now = Date.now()): { ok: boolean; retryAfterSec: number } {
    this.maybeCleanup(now);
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);

    if (active.length >= this.limit) {
      const oldest = active[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, active);
      return { ok: false, retryAfterSec };
    }

    active.push(now);
    this.buckets.set(key, active);
    return { ok: true, retryAfterSec: 0 };
  }

  private maybeCleanup(now: number): void {
    if (now - this.lastCleanup < this.windowMs) return;
    this.lastCleanup = now;
    const cutoff = now - this.windowMs;
    for (const [k, list] of this.buckets.entries()) {
      const active = list.filter((ts) => ts > cutoff);
      if (active.length === 0) this.buckets.delete(k);
      else this.buckets.set(k, active);
    }
  }
}

export class ConcurrencyGuard {
  private globalActive = 0;
  private readonly ipActive = new Map<string, number>();

  constructor(
    private readonly maxPerIp: number,
    private readonly maxGlobal: number,
  ) {}

  acquire(ip: string): (() => void) | null {
    if (this.globalActive >= this.maxGlobal) return null;
    const currentIp = this.ipActive.get(ip) ?? 0;
    if (currentIp >= this.maxPerIp) return null;

    this.globalActive++;
    this.ipActive.set(ip, currentIp + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.globalActive = Math.max(0, this.globalActive - 1);
      const next = (this.ipActive.get(ip) ?? 1) - 1;
      if (next <= 0) this.ipActive.delete(ip);
      else this.ipActive.set(ip, next);
    };
  }
}

export function setSecurityHeaders(res: http.ServerResponse, options?: { isApi?: boolean }): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (options?.isApi) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  } else {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; '),
    );
  }
}
