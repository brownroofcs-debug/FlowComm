import { NextFunction, Request, Response } from 'express';
import { toWhiteLabelError } from '../../shared/error-codes.ts';

interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();

export function createRateLimiter(opts: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - opts.windowMs;
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${opts.keyPrefix}:${ip}`;

    const entry = buckets.get(key) || { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

    if (entry.timestamps.length >= opts.maxRequests) {
      const oldest = entry.timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + opts.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json(toWhiteLabelError('FC_RATE_LIMITED'));
    }

    entry.timestamps.push(now);
    buckets.set(key, entry);

    // Occasional cleanup to keep memory bounded
    if (buckets.size > 5000) {
      for (const [bKey, bVal] of buckets.entries()) {
        if (bVal.timestamps.every((ts) => ts <= cutoff)) {
          buckets.delete(bKey);
        }
      }
    }

    next();
  };
}
