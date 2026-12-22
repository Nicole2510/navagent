// Builds the Express app. Kept separate from index.ts so tests can run it without opening a port.
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { OpenAIChatModel, SimulatedTimeoutModel, UnavailableModel, type ChatModel } from './ai/modelAdapter.js';
import { createProvider, demoModeEnabled, SIMULATIONS, type MapsProvider, type Simulation } from './maps/index.js';
import { HttpError, userId } from './routes/common.js';
import { placeRoutes } from './routes/places.js';
import { planRoutes } from './routes/plan.js';
import { tripRoutes } from './routes/trips.js';
import { createPool, PgTripStore } from './db/pgTripStore.js';
import { MemoryTripStore, type TripStore } from './db/tripStore.js';

export interface AppDeps {
  modelFactory: (simulation: string) => ChatModel;
  providerFactory: (simulation: string) => MapsProvider;
  now: () => Date;
  demoMode: () => boolean;
  planLimiter: RequestHandler;
  tripStore: TripStore;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Creates the limiter for planning requests (they cost money and use free map servers).
 * @param perMinute - Requests allowed per user per minute.
 * @returns Middleware that answers 429 when the limit is exceeded.
 */
export function planRateLimiter(perMinute = 20): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    keyGenerator: (_req, res) => userId(res),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: 'rate_limited', message: 'Too many planning requests. Please wait a minute.' }),
  });
}

// Real dependencies: OpenAI (or a stand-in when no key is set) and the configured maps provider
export function defaultDeps(): AppDeps {
  let openai: ChatModel | null = null;
  return {
    modelFactory: (simulation) => {
      if (simulation === 'model_timeout' && demoModeEnabled()) return new SimulatedTimeoutModel();
      if (!process.env.OPENAI_API_KEY) return new UnavailableModel();
      return (openai ??= new OpenAIChatModel());
    },
    providerFactory: (simulation) => createProvider((SIMULATIONS as readonly string[]).includes(simulation) ? (simulation as Simulation) : 'none'),
    now: () => new Date(),
    demoMode: demoModeEnabled,
    planLimiter: planRateLimiter(),
    // Postgres when DATABASE_URL is set; otherwise memory, so the app still runs (trips are lost on restart)
    tripStore: process.env.DATABASE_URL ? new PgTripStore(createPool(process.env.DATABASE_URL)) : new MemoryTripStore(),
  };
}

/**
 * Builds the app with all middleware and routes.
 * @param deps - Model, maps provider, clock and limits; tests pass fakes.
 * @returns The Express app, ready to listen or to be tested with supertest.
 */
export function createApp(deps: AppDeps = defaultDeps()) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '20kb' }));

  // One log line per request: method, path, status, time. Never bodies or query strings (they hold locations)
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      if (process.env.NODE_ENV !== 'test') console.log(`${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${Date.now() - started}ms`);
    });
    next();
  });

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  // Stand-in for login: the browser sends a random UUID it created; everything is scoped to it
  app.use('/api', (req, res, next) => {
    const id = req.header('X-User-Id');
    if (!id || !UUID.test(id)) return res.status(401).json({ error: 'missing_user_id', message: 'Send a valid X-User-Id header.' });
    res.locals.userId = id.toLowerCase();
    next();
  });

  // General limit for every other endpoint
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 120, keyGenerator: (_req, res) => userId(res), standardHeaders: 'draft-8', legacyHeaders: false }));

  app.get('/api/config', (_req, res) => {
    res.json({
      mapsProvider: deps.providerFactory('none').label,
      model: deps.modelFactory('none').name,
      demoMode: deps.demoMode(),
      storage: deps.tripStore.label,
      simulations: deps.demoMode() ? SIMULATIONS : [],
    });
  });
  app.use('/api/plan', planRoutes(deps));
  app.use('/api/trips', tripRoutes(deps));
  app.use('/api', placeRoutes(deps));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found', message: 'No such endpoint.' }));

  // Known errors get their code; anything else is a generic 500 with no internals leaked
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
    }
    const type = (err as { type?: string })?.type;
    if (type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json', message: 'The request body is not valid JSON.' });
    if (type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: 'The request body is too large.' });
    console.error('Unexpected error:', (err as Error)?.message);
    res.status(500).json({ error: 'internal_error', message: 'Something went wrong on our side.' });
  });

  return app;
}
