import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DeviceStatus, StatusFactors, statusSql } from './device-status';
import { ListDevicesQuery } from './dto/device.dto';

export interface DeviceRow {
  id: string;
  deviceUid: string;
  name: string;
  site: string;
  location: string | null;
  metadata: unknown;
  reportingIntervalSec: number;
  isActive: boolean;
  isTest: boolean;
  archivedAt: Date | null;
  lastSeenAt: Date | null;
  createdAt: Date;
  status: DeviceStatus;
  openAlerts: number;
}

/** SQL for device queries that Prisma's query builder cannot express (status is computed per row). */
@Injectable()
export class DevicesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListDevicesQuery, factors: StatusFactors): Promise<{ rows: DeviceRow[]; total: number }> {
    const status = statusSql(factors);
    // the archive is its own list: archived devices never appear in the normal one
    const archived = query.archived || query.status === 'ARCHIVED';
    const filters: Prisma.Sql[] = [archived ? Prisma.sql`d.archived_at IS NOT NULL` : Prisma.sql`d.archived_at IS NULL`];
    if (query.site) filters.push(Prisma.sql`d.site = ${query.site}`);
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      filters.push(Prisma.sql`(d.device_uid ILIKE ${like} OR d.name ILIKE ${like})`);
    }
    const where = Prisma.join(filters, ' AND ');
    const statusFilter = query.status ? Prisma.sql`WHERE x.status = ${query.status}` : Prisma.empty;
    const offset = (query.page - 1) * query.limit;

    const rows = await this.prisma.$queryRaw<(DeviceRow & { total: bigint })[]>`
      SELECT x.*, count(*) OVER () AS total FROM (
        SELECT d.id, d.device_uid AS "deviceUid", d.name, d.site, d.location, d.metadata,
               d.reporting_interval_sec AS "reportingIntervalSec", d.is_active AS "isActive", d.is_test AS "isTest",
               d.archived_at AS "archivedAt", d.last_seen_at AS "lastSeenAt", d.created_at AS "createdAt",
               ${status} AS status,
               (SELECT count(*)::int FROM alerts a
                 WHERE a.device_id = d.id AND a.status IN ('OPEN', 'ACKNOWLEDGED')) AS "openAlerts"
        FROM devices d
        WHERE ${where}
      ) x
      ${statusFilter}
      ORDER BY ${archived ? Prisma.sql`x."archivedAt" DESC,` : Prisma.empty} x."deviceUid"
      LIMIT ${query.limit} OFFSET ${offset}`;

    const total = rows.length ? Number(rows[0].total) : await this.countOnly(where, statusFilter, status);
    return { rows: rows.map(({ total: _t, ...r }) => r), total };
  }

  /** When the requested page is past the end, still report the correct total. */
  private async countOnly(where: Prisma.Sql, statusFilter: Prisma.Sql, status: Prisma.Sql): Promise<number> {
    const [{ count }] = await this.prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM (
        SELECT ${status} AS status FROM devices d WHERE ${where}
      ) x ${statusFilter}`;
    return Number(count);
  }

  /** Latest reading per parameter for one device (dashboard "current values"). */
  latestReadings(deviceId: string) {
    return this.prisma.$queryRaw<{ parameter: string; value: number; unit: string; recordedAt: Date }[]>`
      SELECT DISTINCT ON (parameter) parameter, value, unit, recorded_at AS "recordedAt"
      FROM readings
      WHERE device_id = ${deviceId}::uuid
      ORDER BY parameter, recorded_at DESC`;
  }
}
