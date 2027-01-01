import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Device, Prisma } from '@prisma/client';
import { generateDeviceKey } from '../common/utils/crypto';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { computeStatus } from './device-status';
import { DevicesRepository } from './devices.repository';
import { CreateDeviceDto, ListDevicesQuery, UpdateDeviceDto } from './dto/device.dto';

@Injectable()
export class DevicesService {
  private readonly logger = new Logger(DevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: DevicesRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Registers a device and its first API key in ONE transaction (no device without a key).
   * Duplicate identifiers are rejected by the unique index -> 409 (no check-then-insert race).
   * The plaintext key is returned once; only its hash is stored.
   */
  async register(dto: CreateDeviceDto) {
    const key = generateDeviceKey(this.config.auth.deviceKeyPepper);
    try {
      const device = await this.prisma.$transaction(async (tx) => {
        const created = await tx.device.create({
          data: {
            deviceUid: dto.deviceId,
            name: dto.name,
            site: dto.site,
            location: dto.location,
            metadata: (dto.metadata ?? {}) as Prisma.InputJsonValue,
            reportingIntervalSec: dto.reportingIntervalSec,
            isTest: dto.isTest ?? false,
          },
        });
        await tx.deviceKey.create({ data: { deviceId: created.id, prefix: key.prefix, keyHash: key.hash } });
        return created;
      });
      this.logger.log({ event: 'device_registered', deviceId: device.deviceUid }, 'Device registered');
      return {
        device: this.present(device),
        apiKey: key.plaintext,
        apiKeyNote: 'Store this key on the device now. It is not shown again; rotate it if lost.',
      };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(`Device ${dto.deviceId} is already registered`);
      }
      throw err;
    }
  }

  async list(query: ListDevicesQuery) {
    const { rows, total } = await this.repo.list(query, this.config.status);
    return {
      data: rows.map((r) => ({ ...this.present(r), status: r.status, openAlerts: r.openAlerts })),
      meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
    };
  }

  async get(deviceUid: string) {
    const device = await this.findOrThrow(deviceUid);
    const [keys, openAlerts, latest] = await Promise.all([
      this.prisma.deviceKey.findMany({
        where: { deviceId: device.id },
        select: { id: true, prefix: true, createdAt: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.alert.count({ where: { deviceId: device.id, status: { in: ['OPEN', 'ACKNOWLEDGED'] } } }),
      this.repo.latestReadings(device.id),
    ]);
    return {
      ...this.present(device),
      status: computeStatus(device, this.config.status),
      statusRule: {
        onlineWithinSec: device.reportingIntervalSec * this.config.status.onlineFactor,
        offlineAfterSec: device.reportingIntervalSec * this.config.status.offlineFactor,
      },
      openAlerts,
      latestReadings: latest,
      keys: keys.map((k) => ({ ...k, active: isKeyActive(k) })),
    };
  }

  async update(deviceUid: string, dto: UpdateDeviceDto) {
    const device = await this.findOrThrow(deviceUid);
    const updated = await this.prisma.device.update({
      where: { id: device.id },
      data: { ...dto, metadata: dto.metadata as Prisma.InputJsonValue | undefined },
    });
    return this.present(updated);
  }

  /**
   * Issues a new key. Existing active keys keep working for the grace period
   * (DEVICE_KEY_ROTATION_GRACE_HOURS) so the device can be updated without downtime.
   */
  async rotateKey(deviceUid: string) {
    const device = await this.findOrThrow(deviceUid);
    const key = generateDeviceKey(this.config.auth.deviceKeyPepper);
    const graceUntil = new Date(Date.now() + this.config.auth.deviceKeyRotationGraceHours * 3_600_000);
    await this.prisma.$transaction([
      this.prisma.deviceKey.updateMany({
        where: {
          deviceId: device.id,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: graceUntil } }],
        },
        data: { expiresAt: graceUntil },
      }),
      this.prisma.deviceKey.create({ data: { deviceId: device.id, prefix: key.prefix, keyHash: key.hash } }),
    ]);
    this.logger.log({ event: 'device_key_rotated', deviceId: device.deviceUid }, 'Device key rotated');
    return { apiKey: key.plaintext, previousKeysValidUntil: graceUntil.toISOString() };
  }

  /** Immediate revocation (e.g. a stolen device). */
  async revokeKey(deviceUid: string, keyId: string) {
    const device = await this.findOrThrow(deviceUid);
    const { count } = await this.prisma.deviceKey.updateMany({
      where: { id: keyId, deviceId: device.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (!count) throw new NotFoundException('Active key not found for this device');
    this.logger.log({ event: 'device_key_revoked', deviceId: device.deviceUid }, 'Device key revoked');
  }

  async findOrThrow(deviceUid: string): Promise<Device> {
    const device = await this.prisma.device.findUnique({ where: { deviceUid: deviceUid.toUpperCase() } });
    if (!device) throw new NotFoundException(`Device ${deviceUid} not found`);
    return device;
  }

  private present(d: {
    deviceUid: string;
    name: string;
    site: string;
    location: string | null;
    metadata: unknown;
    reportingIntervalSec: number;
    isActive: boolean;
    isTest: boolean;
    lastSeenAt: Date | null;
    createdAt: Date;
  }) {
    return {
      deviceId: d.deviceUid,
      name: d.name,
      site: d.site,
      location: d.location,
      metadata: d.metadata,
      reportingIntervalSec: d.reportingIntervalSec,
      isActive: d.isActive,
      isTest: d.isTest,
      lastSeenAt: d.lastSeenAt,
      createdAt: d.createdAt,
    };
  }
}

function isKeyActive(k: { revokedAt: Date | null; expiresAt: Date | null }): boolean {
  return !k.revokedAt && (!k.expiresAt || k.expiresAt > new Date());
}
