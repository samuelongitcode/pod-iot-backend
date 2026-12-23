import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { AlertEvaluatorService } from '../alerts/alert-evaluator.service';
import { OfflineMonitorService } from '../alerts/offline-monitor.service';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { NotificationDispatcherService } from '../notifications/notification-dispatcher.service';

/**
 * The scheduled process. Runs as its own container/process (not inside the API) so slow alerting
 * never affects ingestion latency and the two scale independently.
 * Each job skips a tick if its previous run is still going; errors are logged and retried next tick.
 */
@Injectable()
export class AlertsWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AlertsWorker.name);
  private readonly running = new Set<string>();
  private stopping = false;

  constructor(
    private readonly evaluator: AlertEvaluatorService,
    private readonly offline: OfflineMonitorService,
    private readonly dispatcher: NotificationDispatcherService,
    private readonly scheduler: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.every('threshold-evaluator', this.config.alerts.evalIntervalMs, async () => {
      // drain the queue in batches, but yield between ticks
      for (let i = 0; i < 20 && !this.stopping; i++) {
        if ((await this.evaluator.evaluatePending()) === 0) break;
      }
    });
    this.every('offline-sweep', this.config.alerts.offlineSweepIntervalMs, () => this.offline.sweep());
    this.every('notification-dispatch', this.config.notifications.dispatchIntervalMs, async () => {
      for (let i = 0; i < 10 && !this.stopping; i++) {
        if ((await this.dispatcher.dispatchDue()) === 0) break;
      }
    });
    this.every('cleanup', 3_600_000, () => this.offline.cleanup());
    this.logger.log(
      { evalIntervalMs: this.config.alerts.evalIntervalMs, offlineSweepIntervalMs: this.config.alerts.offlineSweepIntervalMs },
      'Alert worker started',
    );
  }

  onApplicationShutdown(): void {
    this.stopping = true;
  }

  private every(name: string, ms: number, job: () => Promise<unknown>): void {
    const run = async () => {
      if (this.running.has(name) || this.stopping) return;
      this.running.add(name);
      try {
        await job();
      } catch (err) {
        this.logger.error({ err, job: name }, 'Worker job failed; will retry next tick');
      } finally {
        this.running.delete(name);
      }
    };
    this.scheduler.addInterval(
      name,
      setInterval(() => void run(), ms),
    );
    void run(); // first run immediately
  }
}
