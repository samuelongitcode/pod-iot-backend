import { Module } from '@nestjs/common';
import { AlertsCoreModule } from './alerts-core.module';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';

@Module({
  imports: [AlertsCoreModule],
  controllers: [AlertsController],
  providers: [AlertsService],
})
export class AlertsModule {}
