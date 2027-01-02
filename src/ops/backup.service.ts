import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';

export const BACKUP_FORMAT = 'pod-iot-backup';
export const BACKUP_VERSION = 1;
const MAX_READINGS = 1_000_000;
const CHUNK = 5_000;

/** Reading as stored in a backup file: [deviceId, parameter, value, unit, recordedAt, receivedAt, isLate] (compact). */
type ReadingRow = [string, string, number, string, string, string, boolean];

interface BackupFile {
  format: string;
  version: number;
  createdAt: string;
  devices: {
    deviceId: string;
    name: string;
    site: string;
    location: string | null;
    metadata: unknown;
    reportingIntervalSec: number;
    isActive: boolean;
    archivedAt?: string | null;
    lastSeenAt: string | null;
    createdAt: string;
    keys: { prefix: string; keyHash: string; expiresAt: string | null; revokedAt: string | null; createdAt: string }[];
  }[];
  alertRules: {
    id: string;
    name: string;
    parameter: string;
    deviceId: string | null;
    operator: string;
    threshold: number;
    severity: string;
    isActive: boolean;
  }[];
  alerts: Record<string, unknown>[];
  readings: ReadingRow[];
}

/**
 * Device data backup as ONE JSON file an admin can download from the dashboard and upload again
 * (to the same server after a wipe, or to a new server). Test devices are not included.
 *
 * - keys are stored as their hashes: restored keys keep working only if the new server uses the same
 *   DEVICE_KEY_PEPPER (keep the .env with the backups); otherwise rotate the keys after a restore
 * - restore MERGES: anything that already exists (same device id, key prefix, rule id, alert id,
 *   reading device+parameter+time) is skipped, so uploading the same file twice changes nothing
 * - restored readings are marked evaluated: history does not re-open alerts or send notifications
 * - users and notification channels are not in the file (passwords, provider secrets); the full
 *   database dump (scripts/backup.sh) contains everything
 */
@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);

  constructor(private readonly prisma: PrismaService) {}

  async export(days: number): Promise<BackupFile & { days: number; counts: Record<string, number>; truncated: boolean }> {
    const devices = await this.prisma.device.findMany({
      where: { isTest: false },
      orderBy: { deviceUid: 'asc' },
      include: { keys: { orderBy: { createdAt: 'asc' } } },
    });
    const uid = new Map(devices.map((d) => [d.id, d.deviceUid]));
    const ids = devices.map((d) => d.id);

    const rules = await this.prisma.alertRule.findMany({
      where: { OR: [{ deviceId: null }, { deviceId: { in: ids } }] },
      orderBy: { createdAt: 'asc' },
    });
    const alerts = await this.prisma.alert.findMany({ where: { deviceId: { in: ids } }, orderBy: { openedAt: 'asc' } });

    const since = days > 0 ? new Date(Date.now() - days * 86_400_000) : new Date(0);
    const raw = await this.prisma.reading.findMany({
      where: { deviceId: { in: ids }, recordedAt: { gte: since } },
      orderBy: [{ deviceId: 'asc' }, { recordedAt: 'asc' }],
      take: MAX_READINGS + 1,
      select: { deviceId: true, parameter: true, value: true, unit: true, recordedAt: true, receivedAt: true, isLate: true },
    });
    const truncated = raw.length > MAX_READINGS;
    const readings: ReadingRow[] = raw
      .slice(0, MAX_READINGS)
      .map((r) => [uid.get(r.deviceId)!, r.parameter, r.value, r.unit, r.recordedAt.toISOString(), r.receivedAt.toISOString(), r.isLate]);

    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      createdAt: new Date().toISOString(),
      days,
      truncated,
      counts: {
        devices: devices.length,
        keys: devices.reduce((n, d) => n + d.keys.length, 0),
        alertRules: rules.length,
        alerts: alerts.length,
        readings: readings.length,
      },
      devices: devices.map((d) => ({
        deviceId: d.deviceUid,
        name: d.name,
        site: d.site,
        location: d.location,
        metadata: d.metadata,
        reportingIntervalSec: d.reportingIntervalSec,
        isActive: d.isActive,
        archivedAt: d.archivedAt?.toISOString() ?? null,
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        createdAt: d.createdAt.toISOString(),
        keys: d.keys.map((k) => ({
          prefix: k.prefix,
          keyHash: k.keyHash,
          expiresAt: k.expiresAt?.toISOString() ?? null,
          revokedAt: k.revokedAt?.toISOString() ?? null,
          createdAt: k.createdAt.toISOString(),
        })),
      })),
      alertRules: rules.map((r) => ({
        id: r.id,
        name: r.name,
        parameter: r.parameter,
        deviceId: r.deviceId ? (uid.get(r.deviceId) ?? null) : null,
        operator: r.operator,
        threshold: r.threshold,
        severity: r.severity,
        isActive: r.isActive,
      })),
      alerts: alerts.map((a) => ({
        id: a.id,
        deviceId: uid.get(a.deviceId),
        ruleId: a.ruleId,
        type: a.type,
        dedupKey: a.dedupKey,
        parameter: a.parameter,
        severity: a.severity,
        status: a.status,
        message: a.message,
        triggerValue: a.triggerValue,
        triggerCount: a.triggerCount,
        openedAt: a.openedAt.toISOString(),
        lastTriggeredAt: a.lastTriggeredAt.toISOString(),
        acknowledgedAt: a.acknowledgedAt?.toISOString() ?? null,
        resolvedAt: a.resolvedAt?.toISOString() ?? null,
        resolvedReason: a.resolvedReason,
      })),
      readings,
    };
  }

  async restore(body: unknown) {
    const file = validate(body);
    const started = Date.now();
    const result = await this.write(file);
    const inFile = {
      devices: file.devices.length,
      keys: file.devices.reduce((n, d) => n + d.keys.length, 0),
      alertRules: file.alertRules.length,
      alerts: file.alerts.length,
      readings: file.readings.length,
    };
    this.logger.log({ event: 'backup_restored', added: result, inFile }, 'Backup restored');
    return {
      added: result,
      skippedExisting: Object.fromEntries(Object.entries(inFile).map(([k, v]) => [k, v - result[k as keyof typeof result]])),
      inFile,
      durationMs: Date.now() - started,
      note: 'Existing records were kept. Restored device keys work only if this server has the same DEVICE_KEY_PEPPER; otherwise rotate them.',
    };
  }

  private async write(file: BackupFile) {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const devices = await tx.$queryRaw<{ n: number }[]>`
          WITH ins AS (
            INSERT INTO devices (id, device_uid, name, site, location, metadata, reporting_interval_sec, is_active, archived_at, last_seen_at, created_at, updated_at)
            SELECT gen_random_uuid(), upper(x."deviceId"), x.name, x.site, x.location, COALESCE(x.metadata, '{}'::jsonb),
                   COALESCE(x."reportingIntervalSec", 60), COALESCE(x."isActive", true), x."archivedAt", x."lastSeenAt", COALESCE(x."createdAt", now()), now()
            FROM jsonb_to_recordset(${json(file.devices)}::jsonb) AS x(
              "deviceId" text, name text, site text, location text, metadata jsonb, "reportingIntervalSec" int,
              "isActive" boolean, "archivedAt" timestamptz, "lastSeenAt" timestamptz, "createdAt" timestamptz)
            ON CONFLICT (device_uid) DO NOTHING
            RETURNING 1)
          SELECT count(*)::int AS n FROM ins`;

          const keyRows = file.devices.flatMap((d) => d.keys.map((k) => ({ ...k, deviceId: d.deviceId.toUpperCase() })));
          const keys = await tx.$queryRaw<{ n: number }[]>`
          WITH ins AS (
            INSERT INTO device_keys (id, device_id, prefix, key_hash, expires_at, revoked_at, created_at)
            SELECT gen_random_uuid(), d.id, x.prefix, x."keyHash", x."expiresAt", x."revokedAt", COALESCE(x."createdAt", now())
            FROM jsonb_to_recordset(${json(keyRows)}::jsonb) AS x(
              "deviceId" text, prefix text, "keyHash" text, "expiresAt" timestamptz, "revokedAt" timestamptz, "createdAt" timestamptz)
            JOIN devices d ON d.device_uid = x."deviceId"
            ON CONFLICT (prefix) DO NOTHING
            RETURNING 1)
          SELECT count(*)::int AS n FROM ins`;

          const rules = await tx.$queryRaw<{ n: number }[]>`
          WITH ins AS (
            INSERT INTO alert_rules (id, name, parameter, device_id, operator, threshold, severity, is_active)
            SELECT x.id, x.name, x.parameter, d.id, x.operator::"ComparisonOperator", x.threshold, x.severity::"AlertSeverity", COALESCE(x."isActive", true)
            FROM jsonb_to_recordset(${json(file.alertRules)}::jsonb) AS x(
              id uuid, name text, parameter text, "deviceId" text, operator text, threshold float8, severity text, "isActive" boolean)
            LEFT JOIN devices d ON d.device_uid = upper(x."deviceId")
            WHERE x."deviceId" IS NULL OR d.id IS NOT NULL
            ON CONFLICT (id) DO NOTHING
            RETURNING 1)
          SELECT count(*)::int AS n FROM ins`;

          // ON CONFLICT without a target also skips an alert that would be a 2nd unresolved one for the same problem
          const alerts = await tx.$queryRaw<{ n: number }[]>`
          WITH ins AS (
            INSERT INTO alerts (id, device_id, rule_id, type, dedup_key, parameter, severity, status, message, trigger_value, trigger_count,
                                opened_at, last_triggered_at, acknowledged_at, resolved_at, resolved_reason)
            SELECT x.id, d.id, r.id, x.type::"AlertType", x."dedupKey", x.parameter, x.severity::"AlertSeverity", x.status::"AlertStatus", x.message,
                   x."triggerValue", COALESCE(x."triggerCount", 1), x."openedAt", COALESCE(x."lastTriggeredAt", x."openedAt"),
                   x."acknowledgedAt", x."resolvedAt", x."resolvedReason"
            FROM jsonb_to_recordset(${json(file.alerts)}::jsonb) AS x(
              id uuid, "deviceId" text, "ruleId" uuid, type text, "dedupKey" text, parameter text, severity text, status text, message text,
              "triggerValue" float8, "triggerCount" int, "openedAt" timestamptz, "lastTriggeredAt" timestamptz,
              "acknowledgedAt" timestamptz, "resolvedAt" timestamptz, "resolvedReason" text)
            JOIN devices d ON d.device_uid = upper(x."deviceId")
            LEFT JOIN alert_rules r ON r.id = x."ruleId"
            ON CONFLICT DO NOTHING
            RETURNING 1)
          SELECT count(*)::int AS n FROM ins`;

          const batchId = randomUUID();
          let readings = 0;
          for (let i = 0; i < file.readings.length; i += CHUNK) {
            const chunk = file.readings.slice(i, i + CHUNK);
            const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
            WITH ins AS (
              INSERT INTO readings (device_id, parameter, value, unit, recorded_at, received_at, is_late, batch_id, evaluated)
              SELECT d.id, x->>1, (x->>2)::float8, x->>3, (x->>4)::timestamptz, COALESCE((x->>5)::timestamptz, now()),
                     COALESCE((x->>6)::boolean, false), ${batchId}::uuid, true
              FROM jsonb_array_elements(${json(chunk)}::jsonb) AS x
              JOIN devices d ON d.device_uid = upper(x->>0)
              ON CONFLICT (device_id, parameter, recorded_at) DO NOTHING
              RETURNING 1)
            SELECT count(*)::int AS n FROM ins`;
            readings += n;
          }
          return { devices: devices[0].n, keys: keys[0].n, alertRules: rules[0].n, alerts: alerts[0].n, readings };
        },
        { timeout: 300_000, maxWait: 10_000 },
      );
    } catch (e) {
      // one bad row (e.g. an invalid device id) rolls the whole restore back: say so instead of a 500
      if (e instanceof Prisma.PrismaClientKnownRequestError) {
        const reason = (e.meta as { message?: string } | undefined)?.message ?? e.message.split('\n').pop();
        throw new BadRequestException(`The backup contains data this database refuses; nothing was restored (${reason})`);
      }
      throw e;
    }
  }
}

function json(v: unknown): string {
  return JSON.stringify(v ?? []);
}

function validate(body: unknown): BackupFile {
  const b = body as Partial<BackupFile> | null;
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT) {
    throw new BadRequestException(`Not a backup file (expected "format": "${BACKUP_FORMAT}")`);
  }
  if (b.version !== BACKUP_VERSION) throw new BadRequestException(`Unsupported backup version ${String(b.version)}`);
  for (const k of ['devices', 'alertRules', 'alerts', 'readings'] as const) {
    if (!Array.isArray(b[k])) throw new BadRequestException(`Backup field "${k}" must be an array`);
  }
  for (const d of b.devices!) {
    if (!d || typeof d.deviceId !== 'string' || typeof d.name !== 'string' || typeof d.site !== 'string') {
      throw new BadRequestException('Every device needs deviceId, name and site');
    }
    if (!Array.isArray(d.keys)) d.keys = [];
  }
  if (b.readings!.some((r) => !Array.isArray(r) || r.length < 5)) {
    throw new BadRequestException('Every reading must be [deviceId, parameter, value, unit, recordedAt, receivedAt?, isLate?]');
  }
  return b as BackupFile;
}

export type BackupExport = Awaited<ReturnType<BackupService['export']>>;
