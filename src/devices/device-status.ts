import { Prisma } from '@prisma/client';

/**
 * Last-seen rule (documented in the README):
 *   last_seen_at = server time of the device's most recent authenticated telemetry request
 *   NEVER_SEEN  device has never reported
 *   ONLINE      now - last_seen_at <= reporting_interval * STATUS_ONLINE_FACTOR   (default 2x)
 *   STALE       now - last_seen_at <= reporting_interval * STATUS_OFFLINE_FACTOR  (default 5x)
 *   OFFLINE     older than that (an OFFLINE alert is opened by the worker)
 *   DISABLED    device deactivated by an admin (excluded from online/offline counts)
 *   ARCHIVED    soft-deleted by an admin: hidden from lists and counts, keys refused, purged later
 * Server time is used, not the device's recordedAt, so a device with a wrong clock or replaying
 * a backlog cannot make itself look online/offline.
 */
export const DEVICE_STATUSES = ['ONLINE', 'STALE', 'OFFLINE', 'NEVER_SEEN', 'DISABLED', 'ARCHIVED'] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export interface StatusFactors {
  onlineFactor: number;
  offlineFactor: number;
}

export function computeStatus(
  device: { isActive: boolean; lastSeenAt: Date | null; reportingIntervalSec: number; archivedAt?: Date | null },
  factors: StatusFactors,
  now: Date = new Date(),
): DeviceStatus {
  if (device.archivedAt) return 'ARCHIVED';
  if (!device.isActive) return 'DISABLED';
  if (!device.lastSeenAt) return 'NEVER_SEEN';
  const ageSec = (now.getTime() - device.lastSeenAt.getTime()) / 1000;
  if (ageSec <= device.reportingIntervalSec * factors.onlineFactor) return 'ONLINE';
  if (ageSec <= device.reportingIntervalSec * factors.offlineFactor) return 'STALE';
  return 'OFFLINE';
}

/** Same rule as SQL, for filtering and counting in the database (alias d = devices). */
export function statusSql(factors: StatusFactors): Prisma.Sql {
  return Prisma.sql`CASE
    WHEN d.archived_at IS NOT NULL THEN 'ARCHIVED'
    WHEN NOT d.is_active THEN 'DISABLED'
    WHEN d.last_seen_at IS NULL THEN 'NEVER_SEEN'
    WHEN now() - d.last_seen_at <= make_interval(secs => d.reporting_interval_sec * ${factors.onlineFactor}::int) THEN 'ONLINE'
    WHEN now() - d.last_seen_at <= make_interval(secs => d.reporting_interval_sec * ${factors.offlineFactor}::int) THEN 'STALE'
    ELSE 'OFFLINE' END`;
}
