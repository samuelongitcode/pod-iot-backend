import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DevicesService } from '../devices/devices.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuarantineQuery, ReadingsQuery } from './readings.dto';

const MAX_RANGE_MS = 31 * 86_400_000;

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
          OR: [
            { recordedAt: { [op]: new Date(c.t) } },
            { recordedAt: new Date(c.t), id: { [op]: BigInt(c.id) } },
          ],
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
