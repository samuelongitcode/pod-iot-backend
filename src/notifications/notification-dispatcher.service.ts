import { Inject, Injectable, Logger } from '@nestjs/common';
import { NotificationChannel, Prisma } from '@prisma/client';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { EmailSender } from './senders/email.sender';
import { DeliveryError, NotificationSender, OutboundMessage, renderMessage } from './senders/sender.types';
import { TwilioSender } from './senders/twilio.sender';
import { WebhookSender } from './senders/webhook.sender';

/** A claim lasts this long; if the dispatcher dies mid-send, another one takes the row over afterwards. */
const LEASE_SECONDS = 60;
const BASE_BACKOFF_SECONDS = 30;
const MAX_BACKOFF_SECONDS = 3600;

interface ClaimedRow {
  id: string;
  channelId: string;
  event: string;
  attempts: number;
  payload: Prisma.JsonValue;
}

/** Wait before the next attempt: 30 s, 1 min, 2 min, 4 min ... capped at 1 h, with +-20 % jitter. */
export function backoffSeconds(attempts: number, random = Math.random()): number {
  const base = Math.min(MAX_BACKOFF_SECONDS, BASE_BACKOFF_SECONDS * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + 0.4 * random));
}

/**
 * Delivers the outbox (runs in the worker process).
 *
 * 1. claim: one short statement moves due rows to SENDING with a lease (FOR UPDATE SKIP LOCKED, so
 *    several workers never claim the same row) and counts the attempt BEFORE sending
 * 2. send: outside any transaction, with a timeout per provider
 * 3. record: SENT, or PENDING again with exponential backoff, or FAILED (permanent error / attempts used up)
 *
 * Delivery is at-least-once: a crash between "sent" and "recorded" can repeat a message after the lease
 * expires, so every message carries the outbox id (X-POD-Delivery) for receivers to drop duplicates.
 */
@Injectable()
export class NotificationDispatcherService {
  private readonly logger = new Logger(NotificationDispatcherService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhook: WebhookSender,
    private readonly email: EmailSender,
    private readonly twilio: TwilioSender,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Sends one batch of due notifications; returns how many were attempted. */
  async dispatchDue(batchSize = 20): Promise<number> {
    const rows = await this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE notification_outbox o
      SET status = 'SENDING',
          attempts = o.attempts + 1,
          locked_until = now() + make_interval(secs => ${LEASE_SECONDS})
      WHERE o.id IN (
        SELECT id FROM notification_outbox
        WHERE (status = 'PENDING' AND next_attempt_at <= now())
           OR (status = 'SENDING' AND locked_until < now())
        ORDER BY next_attempt_at
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.channel_id AS "channelId", o.event::text AS event, o.attempts, o.payload`;
    if (!rows.length) return 0;

    const channels = new Map(
      (await this.prisma.notificationChannel.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.channelId))] } } })).map((c) => [c.id, c]),
    );
    await Promise.all(rows.map((row) => this.deliver(row, channels.get(row.channelId))));
    return rows.length;
  }

  private async deliver(row: ClaimedRow, channel: NotificationChannel | undefined): Promise<void> {
    try {
      if (!channel) throw new DeliveryError('channel was deleted', true);
      if (!channel.isActive && row.event !== 'TEST') throw new DeliveryError('channel is disabled', true);
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      const message: OutboundMessage = { id: row.id, event: row.event, payload, ...renderMessage(row.event, payload) };
      await this.senderFor(channel).send(channel, message);
      await this.prisma.notification.update({
        where: { id: row.id },
        data: { status: 'SENT', sentAt: new Date(), lockedUntil: null, lastError: null },
      });
    } catch (err) {
      const permanent = err instanceof DeliveryError && err.permanent;
      const giveUp = permanent || row.attempts >= this.config.notifications.maxAttempts;
      const lastError = (err as Error).message.slice(0, 500);
      await this.prisma.notification.update({
        where: { id: row.id },
        data: giveUp
          ? { status: 'FAILED', lockedUntil: null, lastError }
          : { status: 'PENDING', lockedUntil: null, lastError, nextAttemptAt: new Date(Date.now() + backoffSeconds(row.attempts) * 1000) },
      });
      this.logger.warn(
        { event: 'notification_failed', notificationId: row.id, channelId: row.channelId, attempts: row.attempts, final: giveUp, error: lastError },
        'Notification delivery failed',
      );
    }
  }

  private senderFor(channel: NotificationChannel): NotificationSender {
    switch (channel.type) {
      case 'WEBHOOK':
        return this.webhook;
      case 'EMAIL':
        return this.email;
      case 'SMS':
      case 'WHATSAPP':
        return this.twilio;
    }
  }
}
