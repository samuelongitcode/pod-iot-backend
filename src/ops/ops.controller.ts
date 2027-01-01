import { Body, Controller, Delete, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Role } from '@prisma/client';
import { Request, Response } from 'express';
import { Roles } from '../common/decorators/roles.decorator';
import { BackupService } from './backup.service';
import { DiagnosticsService } from './diagnostics.service';
import { ErrorLogService } from './error-log.service';
import { SelfTestService } from './self-test.service';
import { TestDataService } from './test-data.service';

const intParam = (v: string | undefined, def: number, min: number, max: number) => {
  const n = v === undefined || v === '' ? def : Number(v);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : def;
};

/** Admin-only tools behind the dashboard's System page. */
@ApiTags('admin (system)')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class OpsController {
  constructor(
    private readonly selfTest: SelfTestService,
    private readonly testData: TestDataService,
    private readonly diagnostics: DiagnosticsService,
    private readonly errors: ErrorLogService,
    private readonly backup: BackupService,
  ) {}

  @Post('self-test')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Run the automated end-to-end check against this server',
    description:
      'Registers a TEST device, sends telemetry (good, bad, duplicate, wrong key), checks status, readings, alerts and the summary over real HTTP, then deletes the device. keep=true leaves the device for inspection.',
  })
  @ApiQuery({ name: 'keep', required: false, type: Boolean })
  runSelfTest(@Req() req: Request, @Query('keep') keep?: string) {
    return this.selfTest.run({
      baseUrl: `http://127.0.0.1:${req.socket.localPort}`,
      authorization: req.headers.authorization ?? '',
      keep: keep === 'true',
    });
  }

  @Get('test-data')
  @ApiOperation({ summary: 'How much test data exists (devices marked isTest)' })
  testDataCounts() {
    return this.testData.counts();
  }

  @Delete('test-data')
  @ApiOperation({ summary: 'Delete every test device with its readings, rules and alerts' })
  wipeTestData() {
    return this.testData.wipe();
  }

  @Get('diagnostics')
  @SkipThrottle()
  @ApiOperation({ summary: 'Health of API, database and worker, queue sizes, recent server errors' })
  diagnosticsReport() {
    return this.diagnostics.report();
  }

  @Get('errors')
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOperation({ summary: 'Recent server errors (HTTP 5xx, failed worker jobs) with request id and stack' })
  listErrors(@Query('limit') limit?: string) {
    return this.errors.list(intParam(limit, 50, 1, 500));
  }

  @Delete('errors')
  @ApiOperation({ summary: 'Clear the error list (after the fix is deployed)' })
  async clearErrors() {
    return { deleted: await this.errors.clear() };
  }

  @Get('backup')
  @ApiQuery({ name: 'days', required: false, type: Number, description: 'Readings of the last N days (default 30, 0 = all)' })
  @ApiOperation({ summary: 'Download device data as one JSON file (devices, key hashes, rules, alerts, readings)' })
  async download(@Res({ passthrough: true }) res: Response, @Query('days') days?: string) {
    const file = await this.backup.export(intParam(days, 30, 0, 3650));
    const stamp = file.createdAt.replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    res.setHeader('Content-Disposition', `attachment; filename="pod-iot-backup-${stamp}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    return file;
  }

  @Post('restore')
  @HttpCode(200)
  @ApiOperation({ summary: 'Upload a backup file: adds what is missing, keeps what exists (safe to repeat)' })
  @ApiBody({ schema: { type: 'object', description: 'The JSON file from GET /admin/backup' } })
  restore(@Body() body: unknown) {
    return this.backup.restore(body);
  }
}
