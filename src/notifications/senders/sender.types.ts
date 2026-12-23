import { NotificationChannel } from '@prisma/client';

export interface OutboundMessage {
  /** outbox row id: receivers can use it to drop duplicates (delivery is at-least-once) */
  id: string;
  event: string;
  payload: Record<string, unknown>;
  subject: string;
  text: string;
}

export interface NotificationSender {
  send(channel: NotificationChannel, message: OutboundMessage): Promise<void>;
}

/**
 * A delivery error. permanent = retrying cannot help (bad address, 4xx from the receiver, provider not
 * configured): the dispatcher marks the row FAILED at once instead of using up its attempts.
 */
export class DeliveryError extends Error {
  constructor(
    message: string,
    readonly permanent = false,
  ) {
    super(message);
  }
}

/** Short human text for e-mail subjects, SMS and WhatsApp. */
export function renderMessage(event: string, payload: Record<string, unknown>): { subject: string; text: string } {
  if (event === 'TEST') {
    return {
      subject: '[POD IoT] Test notification',
      text: 'POD IoT test notification: this channel is set up correctly.',
    };
  }
  const alert = (payload.alert ?? {}) as Record<string, unknown>;
  const device = (payload.device ?? {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  const state = event === 'RESOLVED' ? 'RESOLVED' : str(alert.severity) || 'ALERT';
  const subject = `[POD IoT] ${state}: ${str(device.deviceId)} ${alert.type === 'OFFLINE' ? 'offline' : str(alert.parameter)}`.trim();
  const lines = [
    `${state} - ${str(alert.message)}`,
    `Device: ${str(device.deviceId)} (${str(device.name)}, ${str(device.site)})`,
    event === 'RESOLVED' ? `Resolved: ${str(alert.resolvedReason)}` : `Opened: ${str(alert.openedAt)}`,
  ];
  return { subject, text: lines.join('\n') };
}
