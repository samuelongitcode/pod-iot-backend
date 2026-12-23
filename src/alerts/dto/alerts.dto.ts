import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlertSeverity, AlertStatus, AlertType, ComparisonOperator } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsEnum, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toUpperCase() : value);

export class ListAlertsQuery {
  @ApiPropertyOptional({ enum: AlertStatus })
  @IsOptional()
  @Transform(upper)
  @IsEnum(AlertStatus)
  status?: AlertStatus;

  @ApiPropertyOptional({ enum: AlertSeverity })
  @IsOptional()
  @Transform(upper)
  @IsEnum(AlertSeverity)
  severity?: AlertSeverity;

  @ApiPropertyOptional({ enum: AlertType })
  @IsOptional()
  @Transform(upper)
  @IsEnum(AlertType)
  type?: AlertType;

  @ApiPropertyOptional({ example: 'POD-LOOP-001' })
  @IsOptional()
  @Transform(upper)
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
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @Matches(/^[a-z0-9_]{1,40}$/)
  parameter: string;

  @ApiPropertyOptional({ example: 'POD-LOOP-001', description: 'Omit for a rule that applies to every device' })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @MaxLength(64)
  deviceId?: string;

  @ApiProperty({ enum: ComparisonOperator, example: 'GT' })
  @Transform(upper)
  @IsEnum(ComparisonOperator)
  operator: ComparisonOperator;

  @ApiProperty({ example: 50, description: "In the parameter's canonical unit" })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  threshold: number;

  @ApiPropertyOptional({ enum: AlertSeverity, default: 'WARNING' })
  @IsOptional()
  @Transform(upper)
  @IsEnum(AlertSeverity)
  severity?: AlertSeverity;
}
