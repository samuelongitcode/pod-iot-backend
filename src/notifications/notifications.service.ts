import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { ChannelType, NotificationChannel, Prisma } from '@prisma/client';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { checkTarget } from './channel-target';
import { CreateChannelDto, ListNotificationsQuery, UpdateChannelDto } from './dto/notifications.dto';
import { EmailSender } from './senders/email.sender';
import { TwilioSender } from './senders/twilio.sender';
import { WebhookSender } from './senders/webhook.sender';

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhook: WebhookSender,
    private readonly email: EmailSender,
    private readonly twilio: TwilioSender,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Which channel types can deliver with the current server configuration. */
  providers(): Record<ChannelType, boolean> {
    return { WEBHOOK: true, EMAIL: this.email.configured, SMS: this.twilio.configured('SMS'), WHATSAPP: this.twilio.configured('WHATSAPP') };
  }

  async listChannels() {
    const channels = await this.prisma.notificationChannel.findMany({ orderBy: [{ createdAt: 'asc' }] });
    const counts = await this.prisma.notification.groupBy({ by: ['channelId', 'status'], _count: { _all: true } });
    return {
      providers: this.providers(),
      data: channels.map((c) => ({
        ...c,
        counts: Object.fromEntries(counts.filter((x) => x.channelId === c.id).map((x) => [x.status, x._count._all])),
      })),
    };
  }

  async createChannel(dto: CreateChannelDto) {
    if (!this.providers()[dto.type]) {
      throw new UnprocessableEntityException(`${dto.type} channels are not available: the provider is not configured on the server`);
    }
    const target = this.validTarget(dto.type, dto.target);
    const channel = await this.prisma.notificationChannel.create({
      data: { name: dto.name.trim(), type: dto.type, target, minSeverity: dto.minSeverity, notifyResolved: dto.notifyResolved },
    });
    return this.withSecret(channel);
  }

  async updateChannel(id: string, dto: UpdateChannelDto) {
    const channel = await this.findChannel(id);
    const target = dto.target === undefined ? undefined : this.validTarget(channel.type, dto.target);
    return this.prisma.notificationChannel.update({
      where: { id },
      data: { name: dto.name?.trim(), target, minSeverity: dto.minSeverity, notifyResolved: dto.notifyResolved, isActive: dto.isActive },
    });
  }

  async deleteChannel(id: string): Promise<void> {
    await this.findChannel(id);
    await this.prisma.notificationChannel.delete({ where: { id } });
  }

  /** Webhook signing secret (derived from NOTIFY_SIGNING_KEY; ADMIN only). */
  async channelSecret(id: string) {
    const channel = await this.findChannel(id);
    if (channel.type !== 'WEBHOOK') throw new UnprocessableEntityException('Only webhook channels have a signing secret');
    return { channelId: id, signingSecret: this.webhook.secretFor(id) };
  }

  /** Queues a test message; the worker delivers it like any other notification. */
  async sendTest(id: string) {
    const channel = await this.findChannel(id);
    return this.prisma.notification.create({
      data: { channelId: channel.id, event: 'TEST', payload: { test: true, channel: channel.name, occurredAt: new Date().toISOString() } },
      select: { id: true, status: true, event: true, createdAt: true },
    });
  }

  async list(q: ListNotificationsQuery) {
    const where: Prisma.NotificationWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.channelId ? { channelId: q.channelId } : {}),
      ...(q.alertId ? { alertId: q.alertId } : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        select: {
          id: true,
          alertId: true,
          event: true,
          status: true,
          attempts: true,
          nextAttemptAt: true,
          lastError: true,
          createdAt: true,
          sentAt: true,
          payload: true,
          channel: { select: { id: true, name: true, type: true } },
        },
      }),
    ]);
    return { data: rows, meta: { page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) } };
  }

  /** FAILED -> PENDING with a fresh set of attempts (e.g. after fixing the receiver). */
  async retry(id: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { id, status: 'FAILED' },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null },
    });
    if (!count) {
      const row = await this.prisma.notification.findUnique({ where: { id }, select: { status: true } });
      if (!row) throw new NotFoundException('Notification not found');
      throw new ConflictException(`Notification is ${row.status}; only FAILED notifications can be retried`);
    }
    return this.prisma.notification.findUniqueOrThrow({ where: { id }, select: { id: true, status: true, attempts: true } });
  }

  private validTarget(type: ChannelType, raw: string): string {
    const { target, error } = checkTarget(type, raw, this.config.notifications.allowInsecureWebhooks);
    if (error) throw new UnprocessableEntityException(error);
    return target!;
  }

  private async findChannel(id: string): Promise<NotificationChannel> {
    const channel = await this.prisma.notificationChannel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Channel not found');
    return channel;
  }

  private withSecret(channel: NotificationChannel) {
    return channel.type === 'WEBHOOK' ? { ...channel, signingSecret: this.webhook.secretFor(channel.id) } : channel;
  }
}
