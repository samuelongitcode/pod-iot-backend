import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { DEVICE_STATUSES, DeviceStatus } from '../device-status';
import { IsSmallJsonObject } from './small-json.validator';
import { toTrimmedUpper, toUpper } from '../../common/http/transforms';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const DEVICE_UID_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,63}$/;

export class CreateDeviceDto {
  @ApiProperty({ example: 'POD-LOOP-004', description: 'Unique device identifier (upper-cased, A-Z 0-9 _ -)' })
  @Transform(toTrimmedUpper)
  @IsString()
  @Matches(DEVICE_UID_PATTERN, { message: 'deviceId must be 3-64 characters: A-Z, 0-9, _ or -' })
  deviceId: string;

  @ApiProperty({ example: 'Treatment loop 4' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: 'Lagos Plant A' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  site: string;

  @ApiPropertyOptional({ example: 'Line 4 outlet' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({ example: { model: 'PX-200', firmware: '1.4.2' } })
  @IsOptional()
  @IsSmallJsonObject()
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 60, description: 'Expected seconds between reports (5-86400)' })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(86400)
  reportingIntervalSec?: number;

  @ApiPropertyOptional({ default: false, description: 'Test device: no notifications, left out of the summary, removed by DELETE /admin/test-data' })
  @IsOptional()
  @IsBoolean()
  isTest?: boolean;
}

export class UpdateDeviceDto extends PartialType(OmitType(CreateDeviceDto, ['deviceId', 'isTest'] as const)) {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class DeleteDeviceQuery {
  @ApiProperty({ example: 'POD-LOOP-004', description: 'Must repeat the device id: a permanent delete cannot be undone' })
  @Transform(toTrimmedUpper)
  @IsString()
  confirm: string;
}

export class ListDevicesQuery {
  @ApiPropertyOptional({ description: 'Filter by site, e.g. Lagos Plant A' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  site?: string;

  @ApiPropertyOptional({ enum: DEVICE_STATUSES })
  @IsOptional()
  @Transform(toUpper)
  @IsIn(DEVICE_STATUSES)
  status?: DeviceStatus;

  @ApiPropertyOptional({ default: false, description: 'true = list the archive (soft-deleted devices) instead of the active list' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  archived: boolean = false;

  @ApiPropertyOptional({ description: 'Search in device id and name' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
