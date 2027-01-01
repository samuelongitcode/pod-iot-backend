import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { QuarantineQuery, ReadingsQuery, ReadingStatsQuery } from './readings.dto';
import { ReadingsService } from './readings.service';

@ApiTags('readings')
@ApiBearerAuth()
@Controller('devices')
export class ReadingsController {
  constructor(private readonly readings: ReadingsService) {}

  /** Readings of one device, filtered by parameter and time range, cursor-paginated. */
  @Get(':deviceId/readings')
  list(@Param('deviceId') deviceId: string, @Query() query: ReadingsQuery) {
    return this.readings.list(deviceId, query);
  }

  /**
   * Readings summarised per time bucket (min, avg, max, count) for charts and analysis, with overall
   * statistics per parameter and the alert thresholds that apply to this device.
   */
  @Get(':deviceId/readings/stats')
  stats(@Param('deviceId') deviceId: string, @Query() query: ReadingStatsQuery) {
    return this.readings.stats(deviceId, query);
  }

  /** Most recent readings that failed validation, with the reason (for troubleshooting devices). */
  @Get(':deviceId/quarantine')
  quarantine(@Param('deviceId') deviceId: string, @Query() query: QuarantineQuery) {
    return this.readings.quarantine(deviceId, query);
  }
}
