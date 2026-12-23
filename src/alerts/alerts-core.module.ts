import { Module } from '@nestjs/common';
import { NotificationsCoreModule } from '../notifications/notifications-core.module';
import { AlertEvaluatorService } from './alert-evaluator.service';
import { OfflineMonitorService } from './offline-monitor.service';

/** Alert processing (no HTTP) - shared by the worker process and the tests. */
@Module({
  imports: [NotificationsCoreModule],
  providers: [AlertEvaluatorService, OfflineMonitorService],
  exports: [AlertEvaluatorService, OfflineMonitorService],
})
export class AlertsCoreModule {}
