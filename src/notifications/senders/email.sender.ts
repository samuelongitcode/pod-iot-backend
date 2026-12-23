import { Inject, Injectable } from '@nestjs/common';
import { NotificationChannel } from '@prisma/client';
import { createTransport, Transporter } from 'nodemailer';
import { APP_CONFIG, AppConfig } from '../../config/configuration';
import { DeliveryError, NotificationSender, OutboundMessage } from './sender.types';

/** E-mail through any SMTP server (SMTP_URL; add ?pool=true to keep connections open). */
@Injectable()
export class EmailSender implements NotificationSender {
  private transport?: Transporter;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get configured(): boolean {
    return Boolean(this.config.notifications.smtpUrl && this.config.notifications.smtpFrom);
  }

  async send(channel: NotificationChannel, message: OutboundMessage): Promise<void> {
    if (!this.configured) throw new DeliveryError('e-mail is not configured (SMTP_URL / SMTP_FROM)', true);
    this.transport ??= createTransport(this.config.notifications.smtpUrl);
    try {
      await this.transport.sendMail({
        from: this.config.notifications.smtpFrom,
        to: channel.target,
        subject: message.subject,
        text: message.text,
        headers: { 'X-POD-Delivery': message.id },
      });
    } catch (err) {
      const code = (err as { responseCode?: number }).responseCode;
      // 5xx SMTP replies (unknown mailbox, rejected) are permanent; 4xx and network errors are retried
      throw new DeliveryError(`smtp: ${(err as Error).message}`, typeof code === 'number' && code >= 500);
    }
  }
}
