import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AlertSeverity, ChannelType, NotificationStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { toUpper } from '../../common/http/transforms';

export class CreateChannelDto {
  @ApiProperty({ example: 'Ops on-call webhook' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ enum: ChannelType })
  @Transform(toUpper)
  @IsEnum(ChannelType)
  type!: ChannelType;

  @ApiProperty({
    description: 'https URL (WEBHOOK), e-mail address (EMAIL) or E.164 phone number (SMS, WHATSAPP)',
    example: 'https://hooks.example.com/pod-iot',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  target!: string;

  @ApiPropertyOptional({ enum: AlertSeverity, default: AlertSeverity.WARNING, description: 'Only alerts at or above this severity' })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(AlertSeverity)
  minSeverity?: AlertSeverity;

  @ApiPropertyOptional({ default: true, description: 'Also notify when an alert resolves' })
  @IsOptional()
  @IsBoolean()
  notifyResolved?: boolean;
}

export class UpdateChannelDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  target?: string;

  @ApiPropertyOptional({ enum: AlertSeverity })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(AlertSeverity)
  minSeverity?: AlertSeverity;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  notifyResolved?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ListNotificationsQuery {
  @ApiPropertyOptional({ enum: NotificationStatus })
  @IsOptional()
  @Transform(toUpper)
  @IsEnum(NotificationStatus)
  status?: NotificationStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  channelId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  alertId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 50, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 50;
}
