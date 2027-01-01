import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { toTrimmedLower } from '../common/http/transforms';

export class ReadingsQuery {
  @ApiPropertyOptional({ description: 'Filter by parameter name, e.g. ph (empty = all)' })
  @IsOptional()
  @Transform(toTrimmedLower)
  @IsString()
  @Matches(/^[a-z0-9_]{1,40}$/)
  parameter?: string;

  @ApiPropertyOptional({ description: 'Inclusive start, ISO 8601 e.g. 2026-12-22T00:00:00Z (default: to - 24h)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ description: 'Exclusive end, ISO 8601 (default: now)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ enum: ['desc', 'asc'], default: 'desc', description: 'By recordedAt; newest first by default' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: 'asc' | 'desc' = 'desc';

  @ApiPropertyOptional({ default: 100, minimum: 1, maximum: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit: number = 100;

  @ApiPropertyOptional({ description: 'Opaque cursor from page.nextCursor' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class ReadingStatsQuery {
  @ApiPropertyOptional({ description: 'Only this parameter, e.g. ph (empty = every parameter the device reported)' })
  @IsOptional()
  @Transform(toTrimmedLower)
  @IsString()
  @Matches(/^[a-z0-9_]{1,40}$/)
  parameter?: string;

  @ApiPropertyOptional({ description: 'Inclusive start, ISO 8601 (default: to - 24h)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({ description: 'Exclusive end, ISO 8601 (default: now)' })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({ default: 120, minimum: 10, maximum: 500, description: 'About how many time buckets (points) per parameter' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(500)
  points: number = 120;
}

export class QuarantineQuery {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 50;
}
