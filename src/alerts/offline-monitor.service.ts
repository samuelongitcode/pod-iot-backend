import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Offline alerts, from a periodic sweep (the absence of data cannot trigger anything at ingestion).
 *
 * - opens when now - last_seen_at > reporting_interval * STATUS_OFFLINE_FACTOR (default 5 missed reports)
 * - resolves when the device is back within reporting_interval * STATUS_ONLINE_FACTOR (hysteresis:
 *   a device hovering around the limit does not flap) or when it is disabled
 * - devices that never reported are not alerted (just installed / not yet commissioned)
 * - duplicates are impossible: INSERT ... ON CONFLICT on the partial unique index
 *   (one unresolved OFFLINE alert per device), safe with several workers running the sweep
 * - all work is set-based SQL: one statement per step, whatever the number of devices
 * - opening/resolving and the outbox notifications run in one transaction
 */
@Injectable()
export class OfflineMonitorService {
  private readonly logger = new Logger(OfflineMonitorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: NotificationOutboxService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async sweep(): Promise<{ opened: number; resolved: number }> {
    const { onlineFactor, offlineFactor } = this.config.status;

    const [opened, resolved] = await this.prisma.$transaction(async (tx) => {
      const openedRows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO alerts (id, device_id, type, dedup_key, severity, status, message, opened_at, last_triggered_at)
      SELECT gen_random_uuid(), d.id, 'OFFLINE', 'offline', 'CRITICAL', 'OPEN',
             left(format('Device %s has not reported since %s (expected every %s s)',
                         d.device_uid, to_char(d.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                         d.reporting_interval_sec), 300),
             now(), now()
      FROM devices d
      WHERE d.is_active
        AND d.last_seen_at IS NOT NULL
        AND now() - d.last_seen_at > make_interval(secs => d.reporting_interval_sec * ${offlineFactor}::int)
      ON CONFLICT (device_id, dedup_key) WHERE status IN ('OPEN', 'ACKNOWLEDGED') DO NOTHING
      RETURNING id`;

      const resolvedRows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE alerts a
      SET status = 'RESOLVED',
          resolved_at = now(),
          resolved_reason = CASE WHEN d.is_active THEN 'device reported again' ELSE 'device disabled' END
      FROM devices d
      WHERE a.device_id = d.id
        AND a.type = 'OFFLINE'
        AND a.status IN ('OPEN', 'ACKNOWLEDGED')
        AND (
          NOT d.is_active
          OR (d.last_seen_at > a.opened_at
              AND now() - d.last_seen_at <= make_interval(secs => d.reporting_interval_sec * ${onlineFactor}::int))
        )
      RETURNING a.id`;

      await this.outbox.enqueueForAlerts(
        tx,
        openedRows.map((r) => r.id),
        'OPENED',
      );
      await this.outbox.enqueueForAlerts(
        tx,
        resolvedRows.map((r) => r.id),
        'RESOLVED',
      );
      return [openedRows.length, resolvedRows.length];
    });

    if (opened || resolved) {
      this.logger.log({ event: 'offline_sweep', opened, resolved }, 'Offline sweep');
    }
    return { opened, resolved };
  }

  /**
   * Housekeeping: expired idempotency records, old refresh tokens, delivered notifications older than 30 days,
   * and archived devices past ARCHIVE_RETENTION_DAYS (deleted permanently with their data, ON DELETE CASCADE).
   */
  async cleanup(): Promise<void> {
    const archiveDays = this.config.devices.archiveRetentionDays;
    if (archiveDays) {
      const cutoff = new Date(Date.now() - archiveDays * 86_400_000);
      const expired = await this.prisma.device.findMany({ where: { archivedAt: { lt: cutoff } }, select: { deviceUid: true } });
      if (expired.length) {
        await this.prisma.device.deleteMany({ where: { archivedAt: { lt: cutoff } } });
        this.logger.warn(
          { event: 'archive_purged', devices: expired.map((d) => d.deviceUid), retentionDays: archiveDays },
          'Archived devices deleted permanently',
        );
      }
    }
    const idemCutoff = new Date(Date.now() - this.config.telemetry.idempotencyTtlHours * 3_600_000);
    const tokenCutoff = new Date(Date.now() - 30 * 86_400_000);
    await this.prisma.ingestRequest.deleteMany({ where: { createdAt: { lt: idemCutoff } } });
    await this.prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: tokenCutoff } } });
    await this.prisma.notification.deleteMany({ where: { status: 'SENT', sentAt: { lt: tokenCutoff } } });
  }
}
