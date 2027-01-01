import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface ErrorRecord {
  source: 'api' | 'worker';
  message: string;
  stack?: string;
  requestId?: string;
  method?: string;
  path?: string;
  status?: number;
}

const MAX_PER_MINUTE = 60;
const KEEP_DAYS = 30;

/**
 * Keeps unexpected errors (HTTP 5xx, failed worker jobs) in the database so an admin can see them on
 * the System page without server access. The request id links a row to the full log line
 * (docker compose logs api | grep <requestId>).
 * Never throws: recording an error must not cause another one. At most 60 rows a minute per process,
 * so an error storm cannot fill the disk.
 */
@Injectable()
export class ErrorLogService {
  private readonly logger = new Logger(ErrorLogService.name);
  private windowStart = 0;
  private inWindow = 0;

  constructor(private readonly prisma: PrismaService) {}

  record(e: ErrorRecord): void {
    const now = Date.now();
    if (now - this.windowStart > 60_000) {
      this.windowStart = now;
      this.inWindow = 0;
    }
    if (++this.inWindow > MAX_PER_MINUTE) return;
    this.prisma.appError
      .create({
        data: {
          source: e.source,
          message: cut(e.message || 'Unknown error', 1000),
          stack: e.stack ? cut(e.stack, 8000) : null,
          requestId: e.requestId ? cut(e.requestId, 100) : null,
          method: e.method ? cut(e.method, 10) : null,
          path: e.path ? cut(e.path, 300) : null,
          status: e.status ?? null,
        },
      })
      .catch((err: unknown) => this.logger.warn({ err }, 'Could not store error record'));
  }

  recordException(source: ErrorRecord['source'], exception: unknown, extra: Omit<ErrorRecord, 'source' | 'message' | 'stack'> = {}): void {
    const err = exception instanceof Error ? exception : new Error(String(exception));
    this.record({ source, message: `${err.name}: ${err.message}`, stack: err.stack, ...extra });
  }

  list(limit: number) {
    return this.prisma.appError
      .findMany({ orderBy: { createdAt: 'desc' }, take: limit })
      .then((rows) => rows.map((r) => ({ ...r, id: r.id.toString() })));
  }

  async clear(): Promise<number> {
    const { count } = await this.prisma.appError.deleteMany({});
    return count;
  }

  async purgeOld(): Promise<void> {
    await this.prisma.appError.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } });
  }
}

function cut(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
