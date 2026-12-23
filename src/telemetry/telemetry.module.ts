import { Module } from '@nestjs/common';
import { DeviceKeyGuard } from './device-key.guard';
import { ParametersService } from './parameters.service';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';

@Module({
  controllers: [TelemetryController],
  providers: [TelemetryService, ParametersService, DeviceKeyGuard],
  exports: [ParametersService],
})
export class TelemetryModule {}
