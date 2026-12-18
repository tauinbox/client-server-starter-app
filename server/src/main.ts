import type { Server } from 'node:http';
import * as dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from './modules/core/core.module';
import { ApiValidationPipe } from './common/pipes/api-validation.pipe';
import { Logger } from 'nestjs-pino';
import { SwaggerModule } from '@nestjs/swagger';
import { buildOpenApiDocument, configureRouting } from './openapi';
import compression from 'compression';
import helmet from 'helmet';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { ConfigService } from '@nestjs/config';
import { corsOptions } from './cors-options';
import { applyTrustProxy } from './modules/core/trust-proxy.util';
import { RegionService } from './modules/core/region/region.service';
import { assertProductionRedis } from './modules/core/assert-production-redis';
import { ErrorCaptureService } from './modules/error-tracking/error-capture.service';
import { installFatalErrorHandlers } from './modules/error-tracking/fatal-error-handlers';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from './modules/core/http-body.config';

async function bootstrap() {
  // Load .env eagerly so REDIS_URL is visible while the module graph is built
  // (MailModule gates the BullMQ queue on it). ConfigModule re-reads it later.
  dotenv.config();

  const app = await NestFactory.create<NestExpressApplication>(
    CoreModule.forRoot(),
    { bufferLogs: true, ...HTTP_BODY_APP_OPTIONS }
  );

  app.useLogger(app.get(Logger));
  installFatalErrorHandlers({
    capture: app.get(ErrorCaptureService),
    stopServing: () => {
      const server: Server = app.getHttpServer();

      server.close();
      server.closeAllConnections();
    }
  });

  const trustProxy = applyTrustProxy(app, process.env['TRUSTED_PROXIES']);

  if (trustProxy !== undefined) {
    app
      .get(Logger)
      .log(`trust proxy enabled: ${String(trustProxy)}`, 'Bootstrap');
  }

  // ConfigService gives the validated ENVIRONMENT, so an unset value reads as
  // its default, production.
  assertProductionRedis({
    environment: app.get(ConfigService).get<string>('ENVIRONMENT'),
    redisUrl: process.env['REDIS_URL']
  });

  app.useGlobalPipes(new ApiValidationPipe());

  const env = process.env['ENVIRONMENT'];
  const swaggerEnabled =
    env === 'local' ||
    env === 'development' ||
    process.env['SWAGGER_ENABLED'] === 'true';

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          // Swagger UI embeds inline scripts — allow only when Swagger is on
          scriptSrc: swaggerEnabled
            ? ["'self'", "'unsafe-inline'"]
            : ["'self'"],
          // Angular Material uses inline styles
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"]
        }
      }
    })
  );
  app.enableCors(corsOptions(app.get(RegionService).requiredOrigin));
  configureRouting(app);
  app.use(compression());
  app.use(cookieParser()); // this wil allow to get parsed cookie from req.cookies instead of req.get('Cookie')
  applyBodyParsers(app);

  if (swaggerEnabled) {
    SwaggerModule.setup('swagger', app, buildOpenApiDocument(app), {
      swaggerOptions: {},
      customCss: ''
    });
  }

  // Read through ConfigService so the Joi-validated, coerced value is used
  // (a malformed APPLICATION_PORT fails bootstrap; the schema holds the default).
  const port = app.get(ConfigService).getOrThrow<number>('APPLICATION_PORT');

  // Allow BullMQ workers (and other lifecycle hooks) to close cleanly on SIGTERM
  app.enableShutdownHooks();

  await app.listen(port);
  app.get(Logger).log(`Server started listening on port ${port}`, 'Bootstrap');
}

void bootstrap();
