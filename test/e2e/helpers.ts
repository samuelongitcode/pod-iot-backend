import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Role } from '@prisma/client';
import request from 'supertest';
import { AlertEvaluatorService } from '../../src/alerts/alert-evaluator.service';
import { OfflineMonitorService } from '../../src/alerts/offline-monitor.service';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { hashPassword } from '../../src/common/utils/crypto';
import { APP_CONFIG, AppConfig } from '../../src/config/configuration';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ParametersService } from '../../src/telemetry/parameters.service';
import { PARAMETERS } from '../../src/telemetry/parameter-catalog';

export const PASSWORD = 'test-password-123456';
export const USERS = {
  admin: { email: 'admin@test.local', role: Role.ADMIN },
  operator: { email: 'operator@test.local', role: Role.OPERATOR },
  viewer: { email: 'viewer@test.local', role: Role.VIEWER },
};

export interface TestContext {
  app: INestApplication;
  http: ReturnType<typeof request>;
  prisma: PrismaService;
  evaluator: AlertEvaluatorService;
  offline: OfflineMonitorService;
  config: AppConfig;
}

/** Boots the real application (same pipes, filters, guards as production) against the test database. */
export async function createTestApp(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app, config);
  await app.init();
  return {
    app,
    http: request(app.getHttpServer()),
    prisma: app.get(PrismaService),
    evaluator: app.get(AlertEvaluatorService, { strict: false }),
    offline: app.get(OfflineMonitorService, { strict: false }),
    config,
  };
}

let passwordHash: string | undefined;

/** Empties every table and inserts the fixed reference data the tests rely on. */
export async function resetDatabase(ctx: TestContext): Promise<void> {
  await ctx.prisma.$executeRawUnsafe(
    'TRUNCATE app_errors, worker_heartbeats, notification_outbox, notification_channels, alerts, alert_rules, ingest_requests, quarantined_readings, readings, device_keys, devices, refresh_tokens, users, parameters CASCADE',
  );
  await ctx.prisma.parameter.createMany({ data: PARAMETERS });
  ctx.app.get(ParametersService, { strict: false }).invalidate();
  passwordHash ??= await hashPassword(PASSWORD);
  await ctx.prisma.user.createMany({
    data: Object.values(USERS).map((u) => ({ email: u.email, role: u.role, passwordHash: passwordHash! })),
  });
  await ctx.prisma.alertRule.createMany({
    data: [
      { name: 'pH too high', parameter: 'ph', operator: 'GT', threshold: 8.5, severity: 'WARNING' },
      { name: 'Temperature high', parameter: 'temperature', operator: 'GT', threshold: 35, severity: 'CRITICAL' },
    ],
  });
}

export async function login(ctx: TestContext, who: keyof typeof USERS): Promise<string> {
  const res = await ctx.http.post('/api/v1/auth/login').send({ email: USERS[who].email, password: PASSWORD }).expect(200);
  return res.body.accessToken as string;
}

/** Registers a device as admin and returns its one-time API key. */
export async function registerDevice(
  ctx: TestContext,
  adminToken: string,
  deviceId = 'POD-LOOP-001',
  extra: Record<string, unknown> = {},
): Promise<string> {
  const res = await ctx.http
    .post('/api/v1/devices')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ deviceId, name: `Device ${deviceId}`, site: 'Lagos Plant A', reportingIntervalSec: 60, ...extra })
    .expect(201);
  return res.body.apiKey as string;
}

export function minutesAgo(min: number): string {
  return new Date(Date.now() - min * 60_000).toISOString();
}

export function sendTelemetry(ctx: TestContext, deviceId: string, key: string | undefined, body: unknown) {
  const req = ctx.http.post(`/api/v1/devices/${deviceId}/telemetry`);
  if (key) req.set('X-Device-Key', key);
  return req.send(body as object);
}
