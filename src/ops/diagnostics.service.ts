import { Inject, Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { ErrorLogService } from './error-log.service';
import { HeartbeatService } from './heartbeat.service';

const startedAt = new Date();

function appVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

/** One call that answers "is production healthy, and if not, where is the problem?" */
@Injectable()
export class DiagnosticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly heartbeat: HeartbeatService,
    private readonly errors: ErrorLogService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async report() {
    const t = Date.now();
    await this.prisma.$queryRaw`SELECT 1`;
    const dbLatencyMs = Date.now() - t;

    const [migrations, [db], [counts], outbox, heartbeats, errors24h] = await Promise.all([
      this.prisma.$queryRaw<{ name: string; finishedAt: Date | null }[]>`
        SELECT migration_name AS name, finished_at AS "finishedAt" FROM _prisma_migrations
        WHERE rolled_back_at IS NULL ORDER BY started_at DESC LIMIT 5`,
      this.prisma.$queryRaw<{ size: string; version: string }[]>`
        SELECT pg_size_pretty(pg_database_size(current_database())) AS size, current_setting('server_version') AS version`,
      this.prisma.$queryRaw<
        { devices: number; testDevices: number; readingsEstimate: number; unevaluated: number; openAlerts: number; quarantined24h: number }[]
      >`
        SELECT (SELECT count(*)::int FROM devices WHERE NOT is_test AND archived_at IS NULL) AS devices,
               (SELECT count(*)::int FROM devices WHERE is_test) AS "testDevices",
               (SELECT GREATEST(reltuples, 0)::bigint::int FROM pg_class WHERE relname = 'readings') AS "readingsEstimate",
               (SELECT count(*)::int FROM readings WHERE NOT evaluated) AS unevaluated,
               (SELECT count(*)::int FROM alerts WHERE status <> 'RESOLVED') AS "openAlerts",
               (SELECT count(*)::int FROM quarantined_readings WHERE received_at > now() - interval '24 hours') AS "quarantined24h"`,
      this.prisma.notification.groupBy({ by: ['status'], _count: { _all: true } }),
      this.heartbeat.list(),
      this.prisma.appError.count({ where: { createdAt: { gt: new Date(Date.now() - 86_400_000) } } }),
    ]);

    const evaluator = heartbeats.find((h) => h.job === 'threshold-evaluator');
    const aliveWithinSec = Math.max(60, (this.config.alerts.evalIntervalMs / 1000) * 3);
    const workerAlive = !!evaluator && evaluator.secondsAgo <= aliveWithinSec;
    const notifications = Object.fromEntries(outbox.map((o) => [o.status, o._count._all]));

    const problems: string[] = [];
    if (!workerAlive) problems.push('Worker is not running: no alerts, offline detection or notifications. Start the worker container.');
    for (const h of heartbeats) if (!h.ok) problems.push(`Worker job ${h.job} failed on its last run: ${h.lastError ?? 'see errors'}`);
    if (counts.unevaluated > 5000) problems.push(`${counts.unevaluated} readings wait for alert evaluation (worker behind or stopped).`);
    if (notifications.FAILED) problems.push(`${notifications.FAILED} notification(s) FAILED: see Notifications, fix the channel, press Retry.`);
    if (errors24h) problems.push(`${errors24h} server error(s) in the last 24 h: see the list below.`);
    if (dbLatencyMs > 200) problems.push(`Database answers slowly (${dbLatencyMs} ms).`);

    return {
      generatedAt: new Date().toISOString(),
      healthy: problems.length === 0,
      problems,
      api: {
        version: appVersion(),
        node: process.version,
        env: process.env.NODE_ENV ?? 'development',
        startedAt: startedAt.toISOString(),
        uptimeSec: Math.round(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / 1048576),
      },
      database: { latencyMs: dbLatencyMs, size: db.size, postgres: db.version, migrations },
      worker: { alive: workerAlive, aliveMeans: `threshold-evaluator ran within ${aliveWithinSec} s`, jobs: heartbeats },
      data: counts,
      notifications,
      errors: { last24h: errors24h, recent: await this.errors.list(20) },
    };
  }
}
