import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { DevicesService } from './devices.service';
import { CreateDeviceDto, DeleteDeviceQuery, ListDevicesQuery, UpdateDeviceDto } from './dto/device.dto';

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
  @Post(':deviceId/archive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Archive (soft delete): hidden from lists and counts, keys refused, open alerts resolved; restorable' })
  archive(@Param('deviceId') deviceId: string) {
    return this.devices.archive(deviceId);
  }

  @Roles(Role.ADMIN)
  @Post(':deviceId/restore')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore from the archive (comes back DISABLED; enable it to accept telemetry again)' })
  restore(@Param('deviceId') deviceId: string) {
    return this.devices.restore(deviceId);
  }

  @Roles(Role.ADMIN)
  @Delete(':deviceId')
  @ApiOperation({ summary: 'Delete an ARCHIVED device permanently with all its data; ?confirm=<deviceId> is required' })
  @ApiConflictResponse({ description: 'Device is not archived' })
  remove(@Param('deviceId') deviceId: string, @Query() q: DeleteDeviceQuery) {
    return this.devices.deletePermanently(deviceId, q.confirm);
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
