import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** Deletes every test device (devices.is_test); keys, readings, rules and alerts go with them (ON DELETE CASCADE). */
@Injectable()
export class TestDataService {
  private readonly logger = new Logger(TestDataService.name);

  constructor(private readonly prisma: PrismaService) {}

  async counts() {
    const where = { device: { isTest: true } };
    const [devices, readings, alerts] = await Promise.all([
      this.prisma.device.count({ where: { isTest: true } }),
      this.prisma.reading.count({ where }),
      this.prisma.alert.count({ where }),
    ]);
    return { devices, readings, alerts };
  }

  async wipe() {
    return this.prisma.$transaction(async (tx) => {
      const where = { device: { isTest: true } };
      const [readings, alerts] = await Promise.all([tx.reading.count({ where }), tx.alert.count({ where })]);
      const devices = await tx.device.findMany({ where: { isTest: true }, select: { deviceUid: true } });
      await tx.device.deleteMany({ where: { isTest: true } });
      this.logger.log({ event: 'test_data_deleted', devices: devices.length, readings, alerts }, 'Test data deleted');
      return { deleted: { devices: devices.length, readings, alerts }, deviceIds: devices.map((d) => d.deviceUid) };
    });
  }
}
