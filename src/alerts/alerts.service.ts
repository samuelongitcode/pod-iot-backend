import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../common/decorators/current-user.decorator';
import { NotificationOutboxService } from '../notifications/notification-outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAlertRuleDto, ListAlertsQuery } from './dto/alerts.dto';

const ALERT_SELECT = {
  id: true,
  type: true,
  parameter: true,
  severity: true,
  status: true,
  message: true,
  triggerValue: true,
  triggerCount: true,
  openedAt: true,
  lastTriggeredAt: true,
  acknowledgedAt: true,
  resolvedAt: true,
  resolvedReason: true,
  ruleId: true,
  device: { select: { deviceUid: true, name: true, site: true } },
} satisfies Prisma.AlertSelect;

@Injectable()
export class AlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: NotificationOutboxService,
  ) {}

  async list(q: ListAlertsQuery) {
    const where: Prisma.AlertWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.severity ? { severity: q.severity } : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.deviceId ? { device: { deviceUid: q.deviceId } } : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.alert.count({ where }),
      this.prisma.alert.findMany({
        where,
        select: ALERT_SELECT,
        orderBy: [{ openedAt: 'desc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    return {
      data: rows,
      meta: { page: q.page, limit: q.limit, total, totalPages: Math.ceil(total / q.limit) },
    };
  }

  async get(id: string) {
    const alert = await this.prisma.alert.findUnique({ where: { id }, select: ALERT_SELECT });
    if (!alert) throw new NotFoundException('Alert not found');
    return alert;
  }

  async acknowledge(id: string, user: AuthUser) {
    const { count } = await this.prisma.alert.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(), acknowledgedBy: user.id },
    });
    if (!count) await this.explainStateConflict(id, 'acknowledged');
    return this.get(id);
  }

  /** Manual resolve. If the condition persists the worker opens a NEW alert on the next breach. */
  async resolve(id: string, user: AuthUser) {
    const count = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.alert.updateMany({
        where: { id, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedReason: `resolved by ${user.email}`.slice(0, 120) },
      });
      if (count) await this.outbox.enqueueForAlerts(tx, [id], 'RESOLVED');
      return count;
    });
    if (!count) await this.explainStateConflict(id, 'resolved');
    return this.get(id);
  }

  listRules() {
    return this.prisma.alertRule.findMany({
      orderBy: [{ parameter: 'asc' }, { name: 'asc' }],
      include: { device: { select: { deviceUid: true } } },
    });
  }

  async createRule(dto: CreateAlertRuleDto) {
    const parameter = await this.prisma.parameter.findUnique({ where: { name: dto.parameter } });
    if (!parameter) throw new BadRequestException(`Unknown parameter "${dto.parameter}"`);
    let deviceId: string | undefined;
    if (dto.deviceId) {
      const device = await this.prisma.device.findUnique({ where: { deviceUid: dto.deviceId } });
      if (!device) throw new NotFoundException(`Device ${dto.deviceId} not found`);
      deviceId = device.id;
    }
    return this.prisma.alertRule.create({
      data: {
        name: dto.name,
        parameter: dto.parameter,
        deviceId,
        operator: dto.operator,
        threshold: dto.threshold,
        severity: dto.severity,
      },
    });
  }

  private async explainStateConflict(id: string, action: string): Promise<never> {
    const alert = await this.prisma.alert.findUnique({ where: { id }, select: { status: true } });
    if (!alert) throw new NotFoundException('Alert not found');
    throw new ConflictException(`Alert is ${alert.status} and cannot be ${action}`);
  }
}
