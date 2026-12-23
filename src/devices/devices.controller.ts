import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiCreatedResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { DevicesService } from './devices.service';
import { CreateDeviceDto, ListDevicesQuery, UpdateDeviceDto } from './dto/device.dto';

@ApiTags('devices')
@ApiBearerAuth()
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Roles(Role.ADMIN)
  @Post()
  @ApiCreatedResponse({ description: 'Device registered; response contains the API key once' })
  @ApiConflictResponse({ description: 'Device identifier already registered' })
  register(@Body() dto: CreateDeviceDto) {
    return this.devices.register(dto);
  }

  @Get()
  list(@Query() query: ListDevicesQuery) {
    return this.devices.list(query);
  }

  @Get(':deviceId')
  get(@Param('deviceId') deviceId: string) {
    return this.devices.get(deviceId);
  }

  @Roles(Role.ADMIN)
  @Patch(':deviceId')
  update(@Param('deviceId') deviceId: string, @Body() dto: UpdateDeviceDto) {
    return this.devices.update(deviceId, dto);
  }

  @Roles(Role.ADMIN)
  @Post(':deviceId/keys/rotate')
  rotateKey(@Param('deviceId') deviceId: string) {
    return this.devices.rotateKey(deviceId);
  }

  @Roles(Role.ADMIN)
  @Delete(':deviceId/keys/:keyId')
  @HttpCode(204)
  async revokeKey(@Param('deviceId') deviceId: string, @Param('keyId', new ParseUUIDPipe()) keyId: string) {
    await this.devices.revokeKey(deviceId, keyId);
  }
}
