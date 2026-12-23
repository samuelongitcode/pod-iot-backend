import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiParam, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { AuthDevice, CurrentDevice } from '../common/decorators/current-device.decorator';
import { Public } from '../common/decorators/public.decorator';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { DeviceKeyGuard } from './device-key.guard';
import { parseEnvelope } from './telemetry-envelope';
import { IngestResult, TelemetryService } from './telemetry.service';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,100}$/;
const telemetryLimit = () => Number(process.env.RATE_LIMIT_TELEMETRY_PER_MIN ?? 60);

@ApiTags('telemetry')
@Controller('devices')
export class TelemetryController {
  constructor(
    private readonly telemetry: TelemetryService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public() // no user JWT: authenticated by DeviceKeyGuard instead
  @UseGuards(DeviceKeyGuard)
  @Throttle({ default: { limit: telemetryLimit, ttl: 60_000 } })
  @Post(':deviceId/telemetry')
  @HttpCode(200)
  @ApiSecurity('device-key')
  @ApiParam({ name: 'deviceId', example: 'POD-LOOP-001' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional. Same key + same body within 24 h returns the original response.',
  })
  @ApiBody({
    schema: {
      example: {
        deviceId: 'POD-LOOP-001',
        readings: [
          { parameter: 'ph', value: 7.2, unit: 'pH', recordedAt: '2026-12-23T06:30:00Z' },
          { parameter: 'temperature', value: 28.4, unit: '°C', recordedAt: '2026-12-23T06:30:00Z' },
        ],
      },
    },
  })
  @ApiOkResponse({ description: 'Batch processed: counts of accepted, duplicate and quarantined readings' })
  async submit(
    @CurrentDevice() device: AuthDevice,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IngestResult> {
    if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new BadRequestException('Idempotency-Key must be 1-100 characters: letters, digits, . _ : -');
    }
    const envelope = parseEnvelope(body, this.config.telemetry.maxBatch);
    const result = await this.telemetry.ingest(device, envelope, idempotencyKey);
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.statusCode);
    return result.body;
  }
}
