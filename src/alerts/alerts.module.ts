import { Module } from '@nestjs/common';
import { NotificationsCoreModule } from '../notifications/notifications-core.module';
import { AlertsCoreModule } from './alerts-core.module';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';

@Module({
  imports: [AlertsCoreModule, NotificationsCoreModule],
  controllers: [AlertsController],
  providers: [AlertsService],
})
export class AlertsModule {}
