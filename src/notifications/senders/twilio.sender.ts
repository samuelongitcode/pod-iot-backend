import { Inject, Injectable } from '@nestjs/common';
import { NotificationChannel } from '@prisma/client';
import { APP_CONFIG, AppConfig } from '../../config/configuration';
import { DeliveryError, NotificationSender, OutboundMessage } from './sender.types';

const TIMEOUT_MS = 10_000;

/** SMS and WhatsApp through the Twilio Messages REST API (no SDK needed). */
@Injectable()
export class TwilioSender implements NotificationSender {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  configured(type: 'SMS' | 'WHATSAPP'): boolean {
    const t = this.config.notifications.twilio;
    return Boolean(t && (type === 'SMS' ? t.smsFrom : t.whatsappFrom));
  }

  async send(channel: NotificationChannel, message: OutboundMessage): Promise<void> {
    const type = channel.type as 'SMS' | 'WHATSAPP';
    const t = this.config.notifications.twilio;
    if (!t || !this.configured(type)) throw new DeliveryError(`${type} is not configured (TWILIO_*)`, true);
    const prefix = type === 'WHATSAPP' ? 'whatsapp:' : '';
    const form = new URLSearchParams({
      From: prefix + (type === 'WHATSAPP' ? t.whatsappFrom! : t.smsFrom!),
      To: prefix + channel.target,
      Body: message.text.slice(0, 1500),
    });
    let res: Response;
    try {
      res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}/Messages.json`, {
        method: 'POST',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          authorization: 'Basic ' + Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64'),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: form,
      });
    } catch (err) {
      throw new DeliveryError(`twilio request failed: ${(err as Error).message}`);
    }
    if (res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return;
    }
    const detail = await res.text().catch(() => '');
    const temporary = res.status === 429 || res.status >= 500;
    throw new DeliveryError(`twilio answered HTTP ${res.status}: ${detail.slice(0, 200)}`, !temporary);
  }
}
