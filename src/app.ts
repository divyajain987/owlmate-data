import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { authenticateService } from './auth.js';
import type { Db } from './db.js';
import { questionsRouter } from './routes/questions.js';
import { studentsRouter } from './routes/students.js';
import type { ServiceVerifier } from './service-auth.js';

export function createApp(db: Db, verifier: ServiceVerifier) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '2mb' }));

  // Liveness and readiness probes are the only unauthenticated routes.
  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/readyz', async (_req, res) => {
    try {
      await db.query('select 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  const internal = express.Router();
  internal.use(authenticateService(verifier));
  internal.use(questionsRouter(db));
  internal.use(studentsRouter(db));
  app.use('/internal/v1', internal);

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'invalid request', issues: err.issues });
    console.error(JSON.stringify({ level: 'error', path: req.path, requestId: req.header('x-request-id'), error: String(err) }));
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
