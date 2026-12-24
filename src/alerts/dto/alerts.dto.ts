import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlertSeverity, AlertStatus, AlertType, ComparisonOperator } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { toTrimmedLower, toUpper } from '../../common/http/transforms';

export class ListAlertsQuery {
  @ApiPropertyOptional({ enum: AlertStatus })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(AlertStatus)
  status?: AlertStatus;

  @ApiPropertyOptional({ enum: AlertSeverity })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(AlertSeverity)
  severity?: AlertSeverity;

  @ApiPropertyOptional({ enum: AlertType })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(AlertType)
  type?: AlertType;

  @ApiPropertyOptional({ description: 'Filter by device, e.g. POD-LOOP-001' })
  @IsOptional()
  @Transform(toUpper)
  @IsString()
  @MaxLength(64)
  deviceId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class CreateAlertRuleDto {
  @ApiProperty({ example: 'Turbidity high' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: 'turbidity' })
  @Transform(toTrimmedLower)
  @Matches(/^[a-z0-9_]{1,40}$/)
  parameter: string;

  @ApiPropertyOptional({ example: 'POD-LOOP-001', description: 'Omit for a rule that applies to every device' })
  @IsOptional()
  @Transform(toUpper)
  @IsString()
  @MaxLength(64)
  deviceId?: string;

  @ApiProperty({ enum: ComparisonOperator, example: 'GT' })
  @Transform(toUpper)
  @IsEnum(ComparisonOperator)
  operator: ComparisonOperator;

  @ApiProperty({ example: 50, description: "In the parameter's canonical unit" })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  threshold: number;

  @ApiPropertyOptional({ enum: AlertSeverity, default: 'WARNING' })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(AlertSeverity)
  severity?: AlertSeverity;
}
