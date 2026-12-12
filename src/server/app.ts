import express from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { apiRouter } from './routes/api.ts';
import { logError, logInfo, summarizeRequestForLog } from './lib/logger.ts';
import { getMediaStorageStatus } from './lib/media-storage.ts';
import { getQueueRuntimeInfo } from './lib/queue.ts';
import { createRateLimiter } from './middleware/rate-limit.ts';
import { whiteLabelSanitizerMiddleware } from './middleware/white-label-sanitizer.ts';
import { toWhiteLabelError } from '../shared/error-codes.ts';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com https://accounts.google.com https://*.firebaseapp.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' https: data: blob:",
  "media-src 'self' https: blob: data:",
  "connect-src 'self' https: wss: ws:",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://apis.google.com",
  "font-src 'self' https: data:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const apiWriteRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Math.max(60, Number(process.env.API_WRITE_RATE_LIMIT_MAX || 300)),
  keyPrefix: 'api_write',
});

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers (OWASP / VAPT aligned, compatible with embedded preview iframe)
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  // Structured redacted JSON request telemetry
  app.use((req, res, next) => {
    const startMs = Date.now();
    res.on('finish', () => {
      const urlPath = (req.originalUrl || req.url || '').split('?')[0];
      if (urlPath === '/health' || urlPath === '/ready' || urlPath === '/api/health' || urlPath === '/api/ready') {
        return;
      }
      if (urlPath.startsWith('/api')) {
        logInfo('http_request', summarizeRequestForLog(req, res.statusCode, Date.now() - startMs));
      }
    });
    next();
  });

  app.use(express.json({ limit: '45mb' }));
  app.use('/api', whiteLabelSanitizerMiddleware);

  // Global write-operation rate limit on tenant & admin APIs (skipping webhook ingress)
  app.use('/api', (req, res, next) => {
    if (
      req.path.startsWith('/webhooks/') ||
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      req.method === 'OPTIONS'
    ) {
      return next();
    }
    return apiWriteRateLimit(req, res, next);
  });

  const handleLiveness = (_req: express.Request, res: express.Response) => {
    res.json({
      ok: true,
      status: 'alive',
      service: 'Flow Comm',
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  };

  const handleReadiness = async (_req: express.Request, res: express.Response) => {
    const startedMs = Date.now();
    try {
      await db.execute(sql`SELECT 1`);
      const queueInfo = getQueueRuntimeInfo();
      const storageInfo = getMediaStorageStatus();
      res.json({
        ok: true,
        status: 'ready',
        service: 'Flow Comm',
        checks: {
          database: { ok: true, latencyMs: Date.now() - startedMs },
          queue: {
            ok: true,
            backend: queueInfo.backend,
            redisConfigured: queueInfo.redisConfigured,
          },
          storage: {
            ok: true,
            driver: storageInfo.driver,
            encryption: storageInfo.encryption,
          },
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      logError('readiness_check_failed', err);
      res.status(503).json({
        ok: false,
        status: 'degraded',
        service: 'Flow Comm',
        checks: {
          database: { ok: false },
        },
        timestamp: new Date().toISOString(),
      });
    }
  };

  app.get('/health', handleLiveness);
  app.get('/api/health', handleLiveness);
  app.get('/ready', handleReadiness);
  app.get('/api/ready', handleReadiness);

  app.use('/api', apiRouter);

  // Explicit JSON 404 trap so /api/* never falls through to Vite/SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  });

  // Centralized error trap preventing stack/partner/PII leakage
  app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logError('unhandled_api_error', err, {
      method: req.method,
      path: (req.originalUrl || req.url || '').split('?')[0],
    });
    if (res.headersSent) return;
    res.status(500).json(toWhiteLabelError('FC_INTERNAL_ERROR'));
  });

  return app;
}
