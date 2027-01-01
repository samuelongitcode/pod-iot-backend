import { Injectable } from '@nestjs/common';
import { NotificationEvent, Prisma } from '@prisma/client';

/**
 * Transactional outbox: writes the notifications for alert changes INSIDE the caller's transaction.
 *
 * - the alert change and its notifications commit together or not at all: a crash can never leave an
 *   alert without its notification, or a notification for an alert that was rolled back
 * - nothing is sent here (no network call inside a database transaction); the worker's dispatcher
 *   delivers the rows afterwards, with retries
 * - unique (alert_id, channel_id, event) + ON CONFLICT DO NOTHING: re-running a step can never queue
 *   the same message twice
 * - the payload is a snapshot of the alert at the moment of the event, so a retry hours later still
 *   describes what happened, not the alert's current state
 * - test devices (devices.is_test) never notify anyone: the self-test cannot page the on-call team
 * - a channel receives an alert only if its severity is at least the channel's min_severity
 *   (PostgreSQL compares enum values in declaration order: INFO < WARNING < CRITICAL)
 */
@Injectable()
export class NotificationOutboxService {
  async enqueueForAlerts(tx: Prisma.TransactionClient, alertIds: string[], event: Exclude<NotificationEvent, 'TEST'>): Promise<number> {
    if (!alertIds.length) return 0;
    return tx.$executeRaw`
      INSERT INTO notification_outbox (id, alert_id, channel_id, event, payload)
      SELECT gen_random_uuid(), a.id, c.id, ${event}::"NotificationEvent",
             jsonb_build_object(
               'event', ${event}::text,
               'alert', jsonb_build_object(
                 'id', a.id, 'type', a.type, 'severity', a.severity, 'status', a.status,
                 'message', a.message, 'parameter', a.parameter, 'value', a.trigger_value,
                 'triggerCount', a.trigger_count, 'openedAt', a.opened_at,
                 'resolvedAt', a.resolved_at, 'resolvedReason', a.resolved_reason),
               'device', jsonb_build_object('deviceId', d.device_uid, 'name', d.name, 'site', d.site),
               'occurredAt', now())
      FROM alerts a
      JOIN devices d ON d.id = a.device_id AND NOT d.is_test
      JOIN notification_channels c
        ON c.is_active
       AND a.severity >= c.min_severity
       AND (${event}::text = 'OPENED' OR c.notify_resolved)
      WHERE a.id = ANY(${alertIds}::uuid[])
      ON CONFLICT (alert_id, channel_id, event) DO NOTHING`;
  }
}
