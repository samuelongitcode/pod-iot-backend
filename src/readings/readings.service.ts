import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DevicesService } from '../devices/devices.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuarantineQuery, ReadingsQuery, ReadingStatsQuery } from './readings.dto';

const MAX_RANGE_MS = 31 * 86_400_000;
const MAX_STATS_RANGE_MS = 92 * 86_400_000;
/** Bucket sizes a chart reads well at (seconds). */
const BUCKETS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];

interface BucketRow {
  parameter: string;
  t: Date;
  min: number;
  avg: number;
  max: number;
  n: number;
}

interface Cursor {
  t: number; // recordedAt in ms
  id: string; // reading id (tie-breaker for equal timestamps)
}

/**
 * Keyset (cursor) pagination on (recorded_at, id): stable while new readings arrive and as fast
 * on page 1000 as on page 1 (no OFFSET scan). Served by the index
 * (device_id, parameter, recorded_at) or (device_id, recorded_at DESC).
 */
@Injectable()
export class ReadingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly devices: DevicesService,
  ) {}

  async list(deviceUid: string, q: ReadingsQuery) {
    const device = await this.devices.findOrThrow(deviceUid);
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 86_400_000);
    if (from >= to) throw new BadRequestException('from must be before to');
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) {
      throw new BadRequestException('time range must not exceed 31 days; page with smaller windows');
    }

    const desc = q.order === 'desc';
    const where: Prisma.ReadingWhereInput = {
      deviceId: device.id,
      ...(q.parameter ? { parameter: q.parameter } : {}),
      recordedAt: { gte: from, lt: to },
    };
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      const op = desc ? 'lt' : 'gt';
      where.AND = [
        {
          OR: [{ recordedAt: { [op]: new Date(c.t) } }, { recordedAt: new Date(c.t), id: { [op]: BigInt(c.id) } }],
        },
      ];
    }

    const rows = await this.prisma.reading.findMany({
      where,
      orderBy: [{ recordedAt: q.order }, { id: q.order }],
      take: q.limit + 1, // one extra row tells whether another page exists
      select: { id: true, parameter: true, value: true, unit: true, recordedAt: true, receivedAt: true, isLate: true },
    });

    const hasMore = rows.length > q.limit;
    const page = hasMore ? rows.slice(0, q.limit) : rows;
    const last = page[page.length - 1];
    return {
      data: page.map((r) => ({ ...r, id: r.id.toString() })),
      page: {
        limit: q.limit,
        hasMore,
        nextCursor: hasMore && last ? encodeCursor({ t: last.recordedAt.getTime(), id: last.id.toString() }) : null,
      },
      filters: {
        deviceId: device.deviceUid,
        parameter: q.parameter ?? null,
        from: from.toISOString(),
        to: to.toISOString(),
        order: q.order,
      },
    };
  }

  /**
   * Time-bucketed statistics in ONE aggregate query on the (device_id, recorded_at) index: the chart
   * gets at most `points` rows per parameter however many readings there are.
   */
  async stats(deviceUid: string, q: ReadingStatsQuery) {
    const device = await this.devices.findOrThrow(deviceUid);
    const to = q.to ? new Date(q.to) : new Date();
    const from = q.from ? new Date(q.from) : new Date(to.getTime() - 86_400_000);
    if (from >= to) throw new BadRequestException('from must be before to');
    if (to.getTime() - from.getTime() > MAX_STATS_RANGE_MS) throw new BadRequestException('time range must not exceed 92 days');

    const wanted = (to.getTime() - from.getTime()) / 1000 / q.points;
    // 5% tolerance: "the last hour" measured a few ms late must not jump to the next bucket size
    const bucketSec = BUCKETS.find((b) => b * 1.05 >= wanted) ?? BUCKETS[BUCKETS.length - 1];
    const parameterFilter = q.parameter ? Prisma.sql`AND parameter = ${q.parameter}` : Prisma.empty;

    const [rows, totals, params, rules] = await Promise.all([
      this.prisma.$queryRaw<BucketRow[]>`
        SELECT parameter,
               to_timestamp(floor(extract(epoch FROM recorded_at) / ${bucketSec}) * ${bucketSec}) AS t,
               min(value) AS min, avg(value) AS avg, max(value) AS max, count(*)::int AS n
        FROM readings
        WHERE device_id = ${device.id}::uuid AND recorded_at >= ${from} AND recorded_at < ${to} ${parameterFilter}
        GROUP BY 1, 2
        ORDER BY 1, 2`,
      this.prisma.$queryRaw<{ parameter: string; n: number; min: number; avg: number; max: number; first: Date; last: Date; lastValue: number }[]>`
        SELECT DISTINCT ON (parameter) parameter,
               count(*) OVER w::int AS n, min(value) OVER w AS min, avg(value) OVER w AS avg, max(value) OVER w AS max,
               min(recorded_at) OVER w AS first, recorded_at AS last, value AS "lastValue"
        FROM readings
        WHERE device_id = ${device.id}::uuid AND recorded_at >= ${from} AND recorded_at < ${to} ${parameterFilter}
        WINDOW w AS (PARTITION BY parameter)
        ORDER BY parameter, recorded_at DESC`,
      this.prisma.parameter.findMany(),
      this.prisma.alertRule.findMany({
        where: { isActive: true, OR: [{ deviceId: null }, { deviceId: device.id }], ...(q.parameter ? { parameter: q.parameter } : {}) },
        orderBy: { threshold: 'asc' },
      }),
    ]);

    const catalog = new Map(params.map((p) => [p.name, p]));
    const round = (v: number) => Math.round(Number(v) * 1e4) / 1e4;
    return {
      deviceId: device.deviceUid,
      from: from.toISOString(),
      to: to.toISOString(),
      bucketSeconds: bucketSec,
      parameters: totals.map((tot) => ({
        parameter: tot.parameter,
        displayName: catalog.get(tot.parameter)?.displayName ?? tot.parameter,
        unit: catalog.get(tot.parameter)?.canonicalUnit ?? '',
        stats: {
          count: tot.n,
          min: round(tot.min),
          avg: round(tot.avg),
          max: round(tot.max),
          last: round(tot.lastValue),
          firstAt: tot.first,
          lastAt: tot.last,
        },
        thresholds: rules
          .filter((r) => r.parameter === tot.parameter)
          .map((r) => ({ name: r.name, operator: r.operator, threshold: r.threshold, severity: r.severity, deviceOnly: !!r.deviceId })),
        series: rows
          .filter((r) => r.parameter === tot.parameter)
          .map((r) => ({ t: r.t, min: round(r.min), avg: round(r.avg), max: round(r.max), count: r.n })),
      })),
    };
  }

  async quarantine(deviceUid: string, q: QuarantineQuery) {
    const device = await this.devices.findOrThrow(deviceUid);
    const rows = await this.prisma.quarantinedReading.findMany({
      where: { deviceId: device.id },
      orderBy: { receivedAt: 'desc' },
      take: q.limit,
    });
    return {
      data: rows.map((r) => ({
        id: r.id.toString(),
        batchId: r.batchId,
        reason: r.reason,
        payload: r.payload,
        receivedAt: r.receivedAt,
      })),
    };
  }
}

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

function decodeCursor(raw: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (!Number.isFinite(c.t) || !/^\d{1,19}$/.test(c.id)) throw new Error('bad cursor');
    return c;
  } catch {
    throw new BadRequestException('cursor is invalid');
  }
}
