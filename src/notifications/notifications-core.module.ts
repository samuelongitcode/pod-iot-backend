import { Module } from '@nestjs/common';
import { NotificationDispatcherService } from './notification-dispatcher.service';
import { NotificationOutboxService } from './notification-outbox.service';
import { EmailSender } from './senders/email.sender';
import { TwilioSender } from './senders/twilio.sender';
import { WebhookSender } from './senders/webhook.sender';

/** Outbox writer, senders and dispatcher (no HTTP) - shared by the API, the worker and the tests. */
@Module({
  providers: [NotificationOutboxService, NotificationDispatcherService, WebhookSender, EmailSender, TwilioSender],
  exports: [NotificationOutboxService, NotificationDispatcherService, WebhookSender, EmailSender, TwilioSender],
})
export class NotificationsCoreModule {}
