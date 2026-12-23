import { Module } from '@nestjs/common';
import { AlertEvaluatorService } from './alert-evaluator.service';
import { OfflineMonitorService } from './offline-monitor.service';

/** Alert processing (no HTTP) - shared by the worker process and the tests. */
@Module({
  providers: [AlertEvaluatorService, OfflineMonitorService],
  exports: [AlertEvaluatorService, OfflineMonitorService],
})
export class AlertsCoreModule {}
