import { Inject, Injectable } from '@nestjs/common';
import { NotificationChannel } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../config/configuration';
import { DeliveryError, NotificationSender, OutboundMessage } from './sender.types';

const TIMEOUT_MS = 10_000;

/**
 * HTTPS POST with a JSON body, signed so the receiver can check that it came from this platform:
 *   X-POD-Signature: sha256=hex(HMAC-SHA256(channel secret, `${X-POD-Timestamp}.${raw body}`))
 * The timestamp is inside the signature, so a receiver can also reject old replays (e.g. > 5 min).
 * Redirects are not followed (a redirect could point the request at an internal address).
 */
@Injectable()
export class WebhookSender implements NotificationSender {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Per-channel secret, derived (not stored): the database alone does not reveal it. */
  secretFor(channelId: string): string {
    return 'whsec_' + createHmac('sha256', this.config.notifications.signingKey).update(`webhook:${channelId}`).digest('hex');
  }

  async send(channel: NotificationChannel, message: OutboundMessage): Promise<void> {
    const body = JSON.stringify({ id: message.id, event: message.event, ...message.payload });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', this.secretFor(channel.id)).update(`${timestamp}.${body}`).digest('hex');

    let res: Response;
    try {
      res = await fetch(channel.target, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'pod-iot-notifier/1.0',
          'x-pod-event': message.event,
          'x-pod-delivery': message.id,
          'x-pod-timestamp': timestamp,
          'x-pod-signature': `sha256=${signature}`,
        },
        body,
      });
    } catch (err) {
      throw new DeliveryError(`webhook request failed: ${(err as Error).message}`);
    }
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return;
    // 408/429 and 5xx are temporary; any other 3xx/4xx will not change by retrying
    const temporary = res.status === 408 || res.status === 429 || res.status >= 500;
    throw new DeliveryError(`webhook answered HTTP ${res.status}`, !temporary);
  }
}
