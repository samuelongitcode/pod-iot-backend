import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** The worker writes one row per job after every run; the API reads them to tell whether the worker is alive. */
@Injectable()
export class HeartbeatService {
  private readonly logger = new Logger(HeartbeatService.name);

  constructor(private readonly prisma: PrismaService) {}

  async beat(job: string, ok: boolean, durationMs: number, error?: string): Promise<void> {
    const err = error ? error.slice(0, 1000) : null;
    try {
      await this.prisma.$executeRaw`
        INSERT INTO worker_heartbeats (job, last_run_at, last_ok_at, ok, duration_ms, last_error, runs, failures)
        VALUES (${job}, now(), ${ok ? new Date() : null}, ${ok}, ${Math.round(durationMs)}, ${err}, 1, ${ok ? 0 : 1})
        ON CONFLICT (job) DO UPDATE SET
          last_run_at = now(),
          last_ok_at = COALESCE(EXCLUDED.last_ok_at, worker_heartbeats.last_ok_at),
          ok = EXCLUDED.ok,
          duration_ms = EXCLUDED.duration_ms,
          last_error = CASE WHEN EXCLUDED.ok THEN worker_heartbeats.last_error ELSE EXCLUDED.last_error END,
          runs = worker_heartbeats.runs + 1,
          failures = worker_heartbeats.failures + EXCLUDED.failures`;
    } catch (e) {
      this.logger.warn({ err: e, job }, 'Could not write worker heartbeat');
    }
  }

  async list() {
    const rows = await this.prisma.workerHeartbeat.findMany({ orderBy: { job: 'asc' } });
    return rows.map((r) => ({
      ...r,
      runs: Number(r.runs),
      failures: Number(r.failures),
      secondsAgo: Math.round((Date.now() - r.lastRunAt.getTime()) / 1000),
    }));
  }

  /** Seconds since the given job last ran, or null if it never ran. */
  async secondsSince(job: string): Promise<number | null> {
    const row = await this.prisma.workerHeartbeat.findUnique({ where: { job } });
    return row ? (Date.now() - row.lastRunAt.getTime()) / 1000 : null;
  }
}
