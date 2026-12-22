import { randomUUID } from 'crypto';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import {
  CLIENT_ERROR_LIMITS,
  CLIENT_ERROR_REPORT_PATH,
  DEFAULT_REQUEST_LOG_LEVEL
} from '@app/shared/constants';
import { redactSensitiveQuery } from '@app/shared/utils/redact-url';
import { defaultInstance, runInInstance, type MockInstance } from './instance';
import { registerRoutes } from './middleware';
import controlRouter from './control.routes';
import mockCheckoutRouter, { MOCK_CHECKOUT_PATH } from './routes/mock-checkout';
import mockBillingLabRouter, {
  MOCK_BILLING_LAB_PATH
} from './routes/mock-billing-lab';
import { originGuard, requiredOriginOf } from './helpers/origin-guard.helpers';
import { refuseNulCharacter } from './helpers/nul-character.helpers';
import {
  errorEnvelope,
  routeNotFound,
  unhandledError
} from './helpers/error-envelope.helpers';

export function createApp({
  instance = defaultInstance,
  clientUrl
}: {
  instance?: MockInstance;
  /** The URL of the SPA, as `CLIENT_URL` of the server. */
  clientUrl?: string;
} = {}) {
  const app = express();
  const requiredOrigin = requiredOriginOf(instance.region, clientUrl);

  app.use(errorEnvelope);
  // A host of its own answers the SPA origin only, as the pool of a region
  // with its `CORS_ORIGINS`.
  // Mirrors `exposedHeaders` of the server CORS options.
  app.use(
    cors({
      origin: requiredOrigin ?? true,
      credentials: true,
      exposedHeaders: ['X-Request-Id']
    })
  );

  if (requiredOrigin !== null) app.use(originGuard(requiredOrigin));

  app.use(cookieParser());
  // Mirrors NoStoreMiddleware: no browser or shared cache keeps an API answer.
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Mirrors `ClientErrorBodyGuard`: the report route takes a smaller body. The
  // parser below skips a body that this one parsed.
  app.use(
    CLIENT_ERROR_REPORT_PATH,
    express.json({ limit: CLIENT_ERROR_LIMITS.bodyBytes })
  );
  // JSON only, as the server: a cross-site form can post a urlencoded body with
  // no preflight, and a login sent that way plants the sender's session.
  app.use(express.json({ limit: '100kb' }));
  // Express 5 leaves `req.body` undefined when no JSON body was parsed. The
  // handlers validate an empty object into the same validation error as the
  // server.
  app.use((req, _res, next) => {
    req.body ??= {};
    next();
  });
  // After the body parser: it calls `next` from a stream event, which runs in
  // the async context of the socket and not of this request.
  app.use((_req, _res, next) => runInInstance(instance, next));

  // Request ID middleware (mirrors server's RequestIdMiddleware)
  const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

  app.use((req, res, next) => {
    const incoming = req.headers['x-request-id'];
    const candidate = typeof incoming === 'string' ? incoming : '';
    const requestId = REQUEST_ID_PATTERN.test(candidate)
      ? candidate
      : randomUUID();

    res.setHeader('X-Request-Id', requestId);
    next();
  });

  // Request logging middleware (mirrors server's RequestLoggingMiddleware)
  app.use((req, res, next) => {
    if (req.originalUrl.startsWith('/api/health/')) {
      next();

      return;
    }

    const start = Date.now();
    const logLevel = (
      process.env['REQUEST_LOG_LEVEL'] || DEFAULT_REQUEST_LOG_LEVEL
    ).toLowerCase();

    res.on('finish', () => {
      const { statusCode } = res;

      if (logLevel === 'error' && statusCode < 500) return;

      if (logLevel === 'warn' && statusCode < 400) return;

      const duration = Date.now() - start;
      const reqId = res.getHeader('X-Request-Id');
      const level =
        statusCode >= 500 ? 'ERROR' : statusCode >= 400 ? 'WARN' : 'LOG';
      const reqIdSuffix = reqId ? ` [req-id: ${reqId}]` : '';

      console.log(
        `[HTTP] [${level}] ${req.method} ${redactSensitiveQuery(req.originalUrl)} ${statusCode} ${duration}ms${reqIdSuffix}`
      );
    });
    next();
  });

  // Control API (for E2E tests and debugging)
  app.use('/__control', controlRouter);

  app.use(MOCK_CHECKOUT_PATH, mockCheckoutRouter);
  app.use(MOCK_BILLING_LAB_PATH, mockBillingLabRouter);

  // Application routes
  app.use('/api', refuseNulCharacter);
  registerRoutes(app);
  app.use(routeNotFound);
  app.use(unhandledError);

  return app;
}
