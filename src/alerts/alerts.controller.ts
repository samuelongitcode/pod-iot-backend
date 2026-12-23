import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AuthUser, CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AlertsService } from './alerts.service';
import { CreateAlertRuleDto, ListAlertsQuery } from './dto/alerts.dto';

@ApiTags('alerts')
@ApiBearerAuth()
@Controller()
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get('alerts')
  list(@Query() query: ListAlertsQuery) {
    return this.alerts.list(query);
  }

  @Get('alerts/:id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.alerts.get(id);
  }

  @Roles(Role.ADMIN, Role.OPERATOR)
  @Post('alerts/:id/acknowledge')
  @HttpCode(200)
  acknowledge(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) {
    return this.alerts.acknowledge(id, user);
  }

  @Roles(Role.ADMIN, Role.OPERATOR)
  @Post('alerts/:id/resolve')
  @HttpCode(200)
  resolve(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) {
    return this.alerts.resolve(id, user);
  }

  @Get('alert-rules')
  listRules() {
    return this.alerts.listRules();
  }

  @Roles(Role.ADMIN)
  @Post('alert-rules')
  createRule(@Body() dto: CreateAlertRuleDto) {
    return this.alerts.createRule(dto);
  }
}
