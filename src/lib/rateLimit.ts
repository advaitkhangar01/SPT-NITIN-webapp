interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const MAX_TRACKER_ENTRIES = 10000;
const tracker = new Map<string, RateLimitRecord>();

function evictExpired(now = Date.now()) {
  tracker.forEach((value, key) => {
    if (now > value.resetTime) {
      tracker.delete(key);
    }
  });
}

// Periodic cleanup every 5 minutes to prevent memory leak
if (typeof setInterval !== "undefined") {
  const timer = setInterval(() => {
    evictExpired(Date.now());
  }, 5 * 60 * 1000);
  if (timer.unref) {
    timer.unref();
  }
}

/**
 * Extracts client IP safely behind a trusted reverse proxy (e.g. Nginx).
 * - Prefers X-Real-IP when TRUST_PROXY is not "false".
 * - Otherwise uses the RIGHTMOST entry of X-Forwarded-For (appended by the proxy),
 *   preventing clients from spoofing the leftmost entry.
 */
export function getClientIp(req: Request): string {
  if (process.env.TRUST_PROXY === "false") {
    return "local";
  }

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp && /^[a-fA-F0-9.:]+$/.test(realIp) && realIp.length <= 45) {
    return realIp;
  }

  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const parts = forwardedFor
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost && /^[a-fA-F0-9.:]+$/.test(rightmost) && rightmost.length <= 45) {
      return rightmost;
    }
  }

  return "127.0.0.1";
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
}

export function checkRateLimit(
  identifier: string,
  options: RateLimitOptions = { windowMs: 15 * 60 * 1000, max: 10 }
): { success: boolean; remaining: number; resetInSec: number } {
  const now = Date.now();
  const record = tracker.get(identifier);

  if (!record || now > record.resetTime) {
    if (tracker.size >= MAX_TRACKER_ENTRIES) {
      evictExpired(now);
      while (tracker.size >= MAX_TRACKER_ENTRIES) {
        const oldestKey = tracker.keys().next().value;
        if (oldestKey === undefined) break;
        tracker.delete(oldestKey);
      }
    }

    tracker.set(identifier, {
      count: 1,
      resetTime: now + options.windowMs,
    });
    return {
      success: true,
      remaining: options.max - 1,
      resetInSec: Math.ceil(options.windowMs / 1000),
    };
  }

  record.count += 1;
  const remaining = Math.max(0, options.max - record.count);
  const resetInSec = Math.ceil((record.resetTime - now) / 1000);

  if (record.count > options.max) {
    return {
      success: false,
      remaining: 0,
      resetInSec,
    };
  }

  return {
    success: true,
    remaining,
    resetInSec,
  };
}

export function resetRateLimit(identifier: string): void {
  tracker.delete(identifier);
}

export function getRateLimitStoreSize(): number {
  return tracker.size;
}
