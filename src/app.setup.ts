import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { json } from 'express';
import { join } from 'node:path';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter';
import { buildValidationPipe } from './common/pipes/validation';
import { AppConfig } from './config/configuration';
import { ErrorLogService } from './ops/error-log.service';

/** HTTP setup shared by main.ts and the e2e tests, so tests run the same pipeline as production. */
export function configureApp(app: INestApplication, config: AppConfig): void {
  const express = app as NestExpressApplication;
  express.set('trust proxy', config.trustProxy);
  express.disable('x-powered-by');
  // a backup file can be large: its restore route gets its own limit (registered first, so the
  // 256 kB parser below sees an already-parsed body and skips it)
  express.use('/api/v1/admin/restore', json({ limit: '100mb' }));
  express.useBodyParser('json', { limit: '256kb' });
  app.use(helmet());
  if (config.corsOrigins.length) {
    app.enableCors({ origin: config.corsOrigins, credentials: false });
  }
  // Operations dashboard: static browser client of this API (no server-side logic, same origin)
  express.useStaticAssets(join(process.cwd(), 'public', 'admin'), {
    prefix: '/admin',
    index: 'index.html',
    // no-cache: browsers and CDNs revalidate, so a new release is visible at once
    setHeaders: (res: { setHeader(name: string, value: string): void }) => res.setHeader('Cache-Control', 'no-cache'),
  });
  // Swagger UI embeds the API description in /docs/swagger-ui-init.js: revalidate it too, or a CDN
  // keeps serving the previous release's description for hours
  express.use('/docs', (_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-cache');
    next();
  });
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  app.useGlobalPipes(buildValidationPipe());
  const errors = app.get(ErrorLogService, { strict: false });
  app.useGlobalFilters(
    new ProblemDetailsFilter((exception, req, status) =>
      errors.recordException('api', exception, { requestId: req.id, method: req.method, path: req.path, status }),
    ),
  );
  app.enableShutdownHooks();

  const doc = new DocumentBuilder()
    .setTitle('POD IoT Operations API')
    .setDescription(
      'Devices, telemetry ingestion, readings, alerts and dashboard summary. ' +
        'Dashboard users authenticate with a Bearer access token; devices with the X-Device-Key header.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-Device-Key' }, 'device-key')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));
}
