import {
  INestApplication,
  RequestMethod,
  VersioningType
} from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

/** The `/api` prefix and the URI versioning of every route. */
export function configureRouting(app: INestApplication): void {
  // eslint-disable-next-line no-restricted-syntax -- the one routing setup of the app
  app.setGlobalPrefix('api', {
    exclude: [{ path: 'metrics', method: RequestMethod.GET }]
  });
  // eslint-disable-next-line no-restricted-syntax -- the one routing setup of the app
  app.enableVersioning({ type: VersioningType.URI });
}

/**
 * The OpenAPI document of the routes of `app`. Swagger UI serves it, and
 * `npm run docs:api` writes the API reference of the documentation from it.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Swagger')
    .setDescription('Starter Project API')
    .setContact(
      'Alexander Tupavov',
      'https://github.com/tauinbox',
      'tauinbox@gmail.com'
    )
    .setVersion('1.0')
    .addBearerAuth()
    .addServer('/')
    .build();

  return SwaggerModule.createDocument(app, config);
}
