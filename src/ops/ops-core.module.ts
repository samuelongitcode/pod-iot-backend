import { Global, Module } from '@nestjs/common';
import { ErrorLogService } from './error-log.service';
import { HeartbeatService } from './heartbeat.service';

/** Shared by the API and the worker process: error records and worker heartbeats. */
@Global()
@Module({ providers: [ErrorLogService, HeartbeatService], exports: [ErrorLogService, HeartbeatService] })
export class OpsCoreModule {}
