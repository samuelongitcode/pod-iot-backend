import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { statusSql } from '../devices/device-status';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Operational summary in two aggregate queries (no per-device round trips).
 * Test devices (self-test) are left out of every count; testDevices says how many exist. Archived devices are left out too (archivedDevices = how many).
 * "alerting" = active devices with at least one OPEN or ACKNOWLEDGED alert.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async summary() {
    const status = statusSql(this.config.status);
    const [devices] = await this.prisma.$queryRaw<
      { total: number; online: number; stale: number; offline: number; never_seen: number; disabled: number; alerting: number }[]
    >`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE s.status = 'ONLINE')::int AS online,
             count(*) FILTER (WHERE s.status = 'STALE')::int AS stale,
             count(*) FILTER (WHERE s.status = 'OFFLINE')::int AS offline,
             count(*) FILTER (WHERE s.status = 'NEVER_SEEN')::int AS never_seen,
             count(*) FILTER (WHERE s.status = 'DISABLED')::int AS disabled,
             count(*) FILTER (WHERE s.is_active AND EXISTS (
               SELECT 1 FROM alerts a WHERE a.device_id = s.id AND a.status IN ('OPEN', 'ACKNOWLEDGED')
             ))::int AS alerting
      FROM (SELECT d.id, d.is_active, ${status} AS status FROM devices d WHERE NOT d.is_test AND d.archived_at IS NULL) s`;
    const testDevices = await this.prisma.device.count({ where: { isTest: true, archivedAt: null } });
    const archivedDevices = await this.prisma.device.count({ where: { archivedAt: { not: null } } });

    const alertRows = await this.prisma.alert.groupBy({
      by: ['severity', 'status'],
      where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] }, device: { isTest: false, archivedAt: null } },
      _count: { _all: true },
    });
    const bySeverity = { INFO: 0, WARNING: 0, CRITICAL: 0 };
    let open = 0;
    let acknowledged = 0;
    for (const row of alertRows) {
      bySeverity[row.severity] += row._count._all;
      if (row.status === 'OPEN') open += row._count._all;
      else acknowledged += row._count._all;
    }

    return {
      generatedAt: new Date().toISOString(),
      devices: {
        total: devices.total,
        online: devices.online,
        stale: devices.stale,
        offline: devices.offline,
        neverSeen: devices.never_seen,
        disabled: devices.disabled,
        alerting: devices.alerting,
      },
      alerts: { open, acknowledged, unresolvedBySeverity: bySeverity },
      testDevices,
      archivedDevices,
      statusRule: {
        online: `last seen within ${this.config.status.onlineFactor}x the device reporting interval`,
        stale: `last seen within ${this.config.status.offlineFactor}x the reporting interval`,
        offline: `not seen for more than ${this.config.status.offlineFactor}x the reporting interval`,
      },
    };
  }
}
