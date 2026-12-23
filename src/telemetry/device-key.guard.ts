import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { AuthDevice } from '../common/decorators/current-device.decorator';
import { hmacHex, parseDeviceKey, safeEqualHex } from '../common/utils/crypto';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { AppRequest } from '../common/http/app-request';

/**
 * Device authentication for telemetry: header "X-Device-Key: pod_dk_<prefix>_<secret>".
 * 1. look the key up by its public prefix (unique index)
 * 2. compare HMAC-SHA256(secret, pepper) with the stored hash in constant time
 * 3. key must be neither revoked nor past its rotation grace period; device must be active
 * 4. the key must belong to the device in the URL (a device can only write its own telemetry) -> else 403
 * User JWTs are NOT accepted here and device keys are not accepted on dashboard routes.
 */
@Injectable()
export class DeviceKeyGuard implements CanActivate {
  private readonly logger = new Logger(DeviceKeyGuard.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const header = req.headers['x-device-key'];
    if (typeof header !== 'string' || !header) throw new UnauthorizedException('Missing X-Device-Key header');

    const parsed = parseDeviceKey(header.trim());
    if (!parsed) throw new UnauthorizedException('Invalid device key');

    const key = await this.prisma.deviceKey.findUnique({
      where: { prefix: parsed.prefix },
      include: { device: { select: { id: true, deviceUid: true, isActive: true } } },
    });
    const valid =
      key &&
      safeEqualHex(key.keyHash, hmacHex(parsed.secret, this.config.auth.deviceKeyPepper)) &&
      !key.revokedAt &&
      (!key.expiresAt || key.expiresAt > new Date()) &&
      key.device.isActive;
    if (!valid) {
      this.logger.warn({ event: 'device_auth_failed', keyPrefix: parsed.prefix }, 'Device authentication failed');
      throw new UnauthorizedException('Invalid device key');
    }

    const pathDevice = String(req.params.deviceId ?? '').toUpperCase();
    if (pathDevice !== key.device.deviceUid) {
      this.logger.warn({ event: 'device_key_wrong_device', keyPrefix: parsed.prefix, pathDevice }, 'Device key used for another device');
      throw new ForbiddenException('This key is not allowed to submit telemetry for this device');
    }

    req.device = { id: key.device.id, deviceUid: key.device.deviceUid, keyId: key.id } satisfies AuthDevice;
    return true;
  }
}
