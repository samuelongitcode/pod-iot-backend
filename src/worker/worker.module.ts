import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { AlertsCoreModule } from '../alerts/alerts-core.module';
import { buildLoggerParams } from '../common/logging/logger.config';
import { AppConfigModule } from '../config/config.module';
import { APP_CONFIG } from '../config/configuration';
import { NotificationsCoreModule } from '../notifications/notifications-core.module';
import { OpsCoreModule } from '../ops/ops-core.module';
import { PrismaModule } from '../prisma/prisma.module';
import { AlertsWorker } from './alerts.worker';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({ inject: [APP_CONFIG], useFactory: buildLoggerParams }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AlertsCoreModule,
    NotificationsCoreModule,
    OpsCoreModule,
  ],
  providers: [AlertsWorker],
})
export class WorkerModule {}
