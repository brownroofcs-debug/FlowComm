import express from 'express';
import { apiRouter } from './routes/api.ts';
import { toWhiteLabelError } from '../shared/error-codes.ts';

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  // Baseline security headers (OWASP / VAPT aligned)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.use(express.json({ limit: '45mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'Flow Comm', timestamp: new Date().toISOString() });
  });

  app.use('/api', apiRouter);

  // Centralized error trap preventing stack/partner leakage
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled API error:', err);
    res.status(500).json(toWhiteLabelError('FC_INTERNAL_ERROR'));
  });

  return app;
}
