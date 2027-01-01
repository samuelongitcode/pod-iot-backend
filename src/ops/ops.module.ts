import { Module } from '@nestjs/common';
import { BackupService } from './backup.service';
import { DiagnosticsService } from './diagnostics.service';
import { OpsController } from './ops.controller';
import { SelfTestService } from './self-test.service';
import { TestDataService } from './test-data.service';

@Module({
  controllers: [OpsController],
  providers: [SelfTestService, TestDataService, DiagnosticsService, BackupService],
})
export class OpsModule {}
