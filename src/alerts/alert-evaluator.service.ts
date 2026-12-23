import { Inject, Injectable, Logger } from '@nestjs/common';
import { AlertRule, Prisma } from '@prisma/client';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { isBreached, OPERATOR_SYMBOL } from './rule-compare';

/** Advisory lock id: only one evaluator runs at a time, even with several worker replicas. */
const EVALUATOR_LOCK = 734_001;

interface PendingReading {
  id: bigint;
  deviceId: string;
  parameter: string;
  value: number;
  recordedAt: Date;
  isLate: boolean;
}

interface OpenAlert {
  id: string;
  okStreak: number;
}

/**
 * Threshold alerts, evaluated asynchronously from the readings table used as a work queue
 * (evaluated = false, partial index). Ingestion never waits for alerting and never fails because of it.
 *
 * Reliability:
 * - readings are marked evaluated in the SAME transaction as the alert writes: if alerting fails,
 *   nothing is marked and the next tick retries (at-least-once, no lost alerts).
 * - one unresolved alert per (device, rule): a repeated breach increments trigger_count instead of
 *   creating a new alert; the partial unique index guarantees this even if the code had a bug.
 * - hysteresis: an alert resolves only after N consecutive in-range readings (no flapping).
 * - late readings (older than TELEMETRY_LATE_AFTER_SECONDS) are stored but do not open or resolve
 *   alerts: they describe the past, not the current state of the device.
 * - notifications for opened/resolved alerts are queued in the outbox in the SAME transaction.
 */
@Injectable()
export class AlertEvaluatorService {
  private readonly logger = new Logger(AlertEvaluatorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: NotificationOutboxService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Processes one batch; returns how many readings were evaluated (0 = queue empty or locked). */
  async evaluatePending(batchSize = 1000): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${EVALUATOR_LOCK}) AS locked`;
        if (!locked) return 0;

        const readings = await tx.$queryRaw<PendingReading[]>`
          SELECT id, device_id AS "deviceId", parameter, value, recorded_at AS "recordedAt", is_late AS "isLate"
          FROM readings
          WHERE evaluated = false
          ORDER BY id
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED`;
        if (!readings.length) return 0;

        const deviceIds = [...new Set(readings.map((r) => r.deviceId))];
        const rules = await tx.alertRule.findMany({
          where: {
            isActive: true,
            parameter: { in: [...new Set(readings.map((r) => r.parameter))] },
            OR: [{ deviceId: null }, { deviceId: { in: deviceIds } }],
          },
        });
        const open = new Map<string, OpenAlert>(
          (
            await tx.alert.findMany({
              where: { type: 'THRESHOLD', deviceId: { in: deviceIds }, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
              select: { id: true, deviceId: true, dedupKey: true, okStreak: true },
            })
          ).map((a) => [`${a.deviceId}|${a.dedupKey}`, { id: a.id, okStreak: a.okStreak }]),
        );

        // per device in time order, so "back in range" follows the breach it resolves
        readings.sort((a, b) => (a.deviceId === b.deviceId ? a.recordedAt.getTime() - b.recordedAt.getTime() : a.deviceId.localeCompare(b.deviceId)));

        const openedIds: string[] = [];
        const resolvedIds: string[] = [];
        for (const reading of readings) {
          if (reading.isLate) continue;
          for (const rule of rules) {
            if (rule.parameter !== reading.parameter) continue;
            if (rule.deviceId && rule.deviceId !== reading.deviceId) continue;
            const result = await this.apply(tx, reading, rule, open);
            if (result.change === 'opened') openedIds.push(result.alertId);
            if (result.change === 'resolved') resolvedIds.push(result.alertId);
          }
        }
        const opened = openedIds.length;
        const resolved = resolvedIds.length;

        // same transaction: an alert and its notifications commit (or roll back) together
        await this.outbox.enqueueForAlerts(tx, openedIds, 'OPENED');
        await this.outbox.enqueueForAlerts(tx, resolvedIds, 'RESOLVED');

        await tx.reading.updateMany({
          where: { id: { in: readings.map((r) => r.id) } },
          data: { evaluated: true },
        });

        if (opened || resolved) {
          this.logger.log({ event: 'alerts_evaluated', readings: readings.length, opened, resolved }, 'Threshold alerts evaluated');
        }
        return readings.length;
      },
      { timeout: 60_000 },
    );
  }

  private async apply(
    tx: Prisma.TransactionClient,
    reading: PendingReading,
    rule: AlertRule,
    open: Map<string, OpenAlert>,
  ): Promise<{ change: 'opened' | 'updated' | 'resolved' | 'none'; alertId: string }> {
    const dedupKey = `threshold:${rule.id}`;
    const mapKey = `${reading.deviceId}|${dedupKey}`;
    const existing = open.get(mapKey);

    if (isBreached(reading.value, rule.operator, rule.threshold)) {
      if (existing) {
        await tx.alert.update({
          where: { id: existing.id },
          data: {
            triggerCount: { increment: 1 },
            lastTriggeredAt: reading.recordedAt,
            triggerValue: reading.value,
            okStreak: 0,
          },
        });
        existing.okStreak = 0;
        return { change: 'updated', alertId: existing.id };
      }
      const alert = await tx.alert.create({
        data: {
          deviceId: reading.deviceId,
          ruleId: rule.id,
          type: 'THRESHOLD',
          dedupKey,
          parameter: reading.parameter,
          severity: rule.severity,
          message: `${rule.name}: ${reading.parameter} = ${reading.value} (${OPERATOR_SYMBOL[rule.operator]} ${rule.threshold})`.slice(0, 300),
          triggerValue: reading.value,
          openedAt: reading.recordedAt,
          lastTriggeredAt: reading.recordedAt,
        },
      });
      open.set(mapKey, { id: alert.id, okStreak: 0 });
      return { change: 'opened', alertId: alert.id };
    }

    if (!existing) return { change: 'none', alertId: '' };
    existing.okStreak++;
    if (existing.okStreak >= this.config.alerts.resolveAfterOkReadings) {
      await tx.alert.update({
        where: { id: existing.id },
        data: {
          status: 'RESOLVED',
          okStreak: existing.okStreak,
          resolvedAt: new Date(),
          resolvedReason: `back in range for ${existing.okStreak} readings`,
        },
      });
      open.delete(mapKey);
      return { change: 'resolved', alertId: existing.id };
    }
    await tx.alert.update({ where: { id: existing.id }, data: { okStreak: existing.okStreak } });
    return { change: 'updated', alertId: existing.id };
  }
}
