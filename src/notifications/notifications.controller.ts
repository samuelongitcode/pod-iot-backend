import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateChannelDto, ListNotificationsQuery, UpdateChannelDto } from './dto/notifications.dto';
import { NotificationsService } from './notifications.service';

/** Alert notification channels and the delivery log. Channels contain contact details: ADMIN only. */
@ApiTags('notifications')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('channels')
  @ApiOperation({ summary: 'List channels, with delivery counts and which providers are configured' })
  listChannels() {
    return this.notifications.listChannels();
  }

  @Post('channels')
  @ApiOperation({ summary: 'Create a channel (webhook channels return their signing secret)' })
  createChannel(@Body() dto: CreateChannelDto) {
    return this.notifications.createChannel(dto);
  }

  @Patch('channels/:id')
  updateChannel(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateChannelDto) {
    return this.notifications.updateChannel(id, dto);
  }

  @Delete('channels/:id')
  @HttpCode(204)
  deleteChannel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.notifications.deleteChannel(id);
  }

  @Get('channels/:id/secret')
  @ApiOperation({ summary: 'Webhook signing secret, to verify X-POD-Signature on the receiver' })
  secret(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.notifications.channelSecret(id);
  }

  @Post('channels/:id/test')
  @HttpCode(202)
  @ApiOperation({ summary: 'Queue a test message for this channel' })
  test(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.notifications.sendTest(id);
  }

  @Get()
  @ApiOperation({ summary: 'Delivery log (outbox), newest first' })
  list(@Query() query: ListNotificationsQuery) {
    return this.notifications.list(query);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retry a FAILED notification' })
  retry(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.notifications.retry(id);
  }
}
