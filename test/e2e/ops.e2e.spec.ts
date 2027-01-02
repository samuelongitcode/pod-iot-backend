import { HttpException, NotFoundException } from '@nestjs/common';
import { ProblemDetailsFilter } from '../../src/common/filters/problem-details.filter';
import { HeartbeatService } from '../../src/ops/heartbeat.service';
import { createTestApp, login, minutesAgo, registerDevice, resetDatabase, sendTelemetry, TestContext } from './helpers';

describe('System tools: self-test, test data, diagnostics, errors, backup (e2e)', () => {
  let ctx: TestContext;
  let admin: string;
  let operator: string;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDatabase(ctx);
    admin = await login(ctx, 'admin');
    operator = await login(ctx, 'operator');
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('is for admins only', async () => {
    for (const [method, path] of [
      ['post', '/api/v1/admin/self-test'],
      ['get', '/api/v1/admin/diagnostics'],
      ['delete', '/api/v1/admin/test-data'],
      ['get', '/api/v1/admin/backup'],
      ['post', '/api/v1/admin/restore'],
    ] as const) {
      await ctx.http[method](path).set(auth(operator)).expect(403);
    }
  });

  it('diagnostics reports a missing worker as a problem', async () => {
    const res = await ctx.http.get('/api/v1/admin/diagnostics').set(auth(admin)).expect(200);
    expect(res.body.healthy).toBe(false);
    expect(res.body.worker.alive).toBe(false);
    expect(res.body.problems.join(' ')).toMatch(/Worker is not running/);
    expect(res.body.database.migrations[0].name).toMatch(/^\d{14}_/); // newest applied migration
    expect(res.body.api.version).toBeDefined();
  });

  it('self-test passes without a worker and marks the alert step as skipped; nothing is left behind', async () => {
    const res = await ctx.http.post('/api/v1/admin/self-test').set(auth(admin)).expect(200);
    const byName = Object.fromEntries(res.body.steps.map((s: { name: string; result: string }) => [s.name, s.result]));
    expect(res.body.steps.filter((s: { result: string }) => s.result === 'fail')).toEqual([]);
    expect(res.body.ok).toBe(true);
    expect(byName['Threshold breach opens an alert (worker)']).toBe('skip');
    expect(byName['Clean up the test device']).toBe('pass');
    expect(res.body.passed).toBeGreaterThanOrEqual(11);
    expect(await ctx.prisma.device.count()).toBe(0);
  }, 60_000);

  it('self-test opens a real alert when the worker runs, and never notifies for a test device', async () => {
    await ctx.app.get(HeartbeatService).beat('threshold-evaluator', true, 1);
    await ctx.prisma.notificationChannel.create({
      data: { name: 'On-call', type: 'WEBHOOK', target: 'https://example.invalid/hook', minSeverity: 'INFO' },
    });
    // stands in for the worker process: evaluate new readings every 300 ms
    const worker = setInterval(() => void ctx.evaluator.evaluatePending().catch(() => undefined), 300);
    try {
      const res = await ctx.http.post('/api/v1/admin/self-test?keep=true').set(auth(admin)).expect(200);
      const steps = Object.fromEntries(res.body.steps.map((s: { name: string; result: string }) => [s.name, s.result]));
      expect(steps['Threshold breach opens an alert (worker)']).toBe('pass');
      expect(steps['No notification is sent for a test device']).toBe('pass');
      expect(res.body.ok).toBe(true);
      expect(res.body.kept).toBe(true);
      expect(await ctx.prisma.notification.count()).toBe(0);
    } finally {
      clearInterval(worker);
    }
  }, 60_000);

  it('test devices are labelled, left out of the summary, and deleted with one call', async () => {
    await registerDevice(ctx, admin, 'POD-REAL-001');
    const list = await ctx.http.get('/api/v1/devices').set(auth(admin)).expect(200);
    const test = list.body.data.filter((d: { isTest: boolean }) => d.isTest);
    expect(test).toHaveLength(1);
    expect(test[0].deviceId).toMatch(/^SELFTEST-/);

    const summary = await ctx.http.get('/api/v1/dashboard/summary').set(auth(admin)).expect(200);
    expect(summary.body.devices.total).toBe(1);
    expect(summary.body.testDevices).toBe(1);
    expect(summary.body.alerts.open).toBe(0); // the test device's alert does not count

    const counts = await ctx.http.get('/api/v1/admin/test-data').set(auth(admin)).expect(200);
    expect(counts.body.devices).toBe(1);
    expect(counts.body.readings).toBeGreaterThan(0);

    const wiped = await ctx.http.delete('/api/v1/admin/test-data').set(auth(admin)).expect(200);
    expect(wiped.body.deleted.devices).toBe(1);
    expect(wiped.body.deleted.alerts).toBeGreaterThan(0);
    expect((await ctx.prisma.device.findMany()).map((d) => d.deviceUid)).toEqual(['POD-REAL-001']);
  });

  it('keeps server errors (5xx) for the System page, not client errors', () => {
    const seen: number[] = [];
    const filter = new ProblemDetailsFilter((_e, _req, status) => seen.push(status));
    const res = { status: () => res, type: () => res, json: () => res };
    const host = {
      switchToHttp: () => ({ getResponse: () => res, getRequest: () => ({ id: 'r1', method: 'GET', path: '/x', originalUrl: '/x' }) }),
    };
    filter.catch(new NotFoundException(), host as never);
    filter.catch(new HttpException('teapot', 418), host as never);
    filter.catch(new Error('boom'), host as never);
    expect(seen).toEqual([500]);
  });

  it('lists and clears stored errors', async () => {
    await ctx.prisma.appError.create({
      data: { source: 'api', message: 'Error: boom', requestId: 'req-1', method: 'GET', path: '/api/v1/x', status: 500 },
    });
    const list = await ctx.http.get('/api/v1/admin/errors').set(auth(admin)).expect(200);
    expect(list.body[0]).toMatchObject({ source: 'api', message: 'Error: boom', requestId: 'req-1' });
    const diag = await ctx.http.get('/api/v1/admin/diagnostics').set(auth(admin)).expect(200);
    expect(diag.body.errors.last24h).toBe(1);
    const cleared = await ctx.http.delete('/api/v1/admin/errors').set(auth(admin)).expect(200);
    expect(cleared.body.deleted).toBe(1);
  });

  describe('backup and restore', () => {
    let key: string;
    let backup: Record<string, unknown> & { counts: Record<string, number>; readings: unknown[] };

    beforeAll(async () => {
      await resetDatabase(ctx);
      admin = await login(ctx, 'admin');
      key = await registerDevice(ctx, admin, 'POD-BAK-001');
      await registerDevice(ctx, admin, 'SELFTEST-OLD', { isTest: true });
      await sendTelemetry(ctx, 'POD-BAK-001', key, {
        readings: [
          { parameter: 'ph', value: 7.1, unit: 'pH', recordedAt: minutesAgo(3) },
          { parameter: 'ph', value: 9.4, unit: 'pH', recordedAt: minutesAgo(2) },
          { parameter: 'temperature', value: 28, unit: '°C', recordedAt: minutesAgo(2) },
        ],
      }).expect(200);
      await ctx.evaluator.evaluatePending();
    });

    it('downloads devices, key hashes, rules, alerts and readings as one file (no test devices)', async () => {
      const res = await ctx.http.get('/api/v1/admin/backup?days=7').set(auth(admin)).expect(200);
      expect(res.headers['content-disposition']).toMatch(/attachment; filename="pod-iot-backup-\d{8}-\d{6}\.json"/);
      backup = res.body;
      expect(backup).toMatchObject({ format: 'pod-iot-backup', version: 1, days: 7 });
      expect(backup.counts).toEqual({ devices: 1, keys: 1, alertRules: 2, alerts: 1, readings: 3 });
      expect(JSON.stringify(backup)).not.toContain('SELFTEST-OLD');
    });

    it('restores after the data is lost; the device key keeps working; repeating it adds nothing', async () => {
      await ctx.prisma.device.deleteMany({});
      await ctx.prisma.alertRule.deleteMany({});

      const first = await ctx.http.post('/api/v1/admin/restore').set(auth(admin)).send(backup).expect(200);
      expect(first.body.added).toEqual({ devices: 1, keys: 1, alertRules: 2, alerts: 1, readings: 3 });

      const again = await ctx.http.post('/api/v1/admin/restore').set(auth(admin)).send(backup).expect(200);
      expect(again.body.added).toEqual({ devices: 0, keys: 0, alertRules: 0, alerts: 0, readings: 0 });
      expect(again.body.skippedExisting.readings).toBe(3);

      // history does not re-trigger alerts
      expect(await ctx.prisma.reading.count({ where: { evaluated: false } })).toBe(0);
      const alert = await ctx.prisma.alert.findFirstOrThrow({ include: { rule: true } });
      expect(alert.rule?.name).toBe('pH too high');

      await sendTelemetry(ctx, 'POD-BAK-001', key, { parameter: 'ph', value: 7, unit: 'pH', recordedAt: minutesAgo(1) }).expect(200);
    });

    it('accepts large files on the restore route only', async () => {
      const readings = Array.from({ length: 6000 }, (_, i) => [
        'POD-BAK-001',
        'ph',
        7,
        'pH',
        new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
      ]);
      const big = { ...backup, readings };
      expect(JSON.stringify(big).length).toBeGreaterThan(256 * 1024);
      const res = await ctx.http.post('/api/v1/admin/restore').set(auth(admin)).send(big).expect(200);
      expect(res.body.added.readings).toBe(6000);
      await ctx.http
        .post('/api/v1/devices')
        .set(auth(admin))
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ deviceId: 'POD-BIG-001', name: 'x'.repeat(300 * 1024), site: 'A' }))
        .expect(413);
    });

    it('refuses files that are not backups, and bad rows without a partial restore', async () => {
      await ctx.http.post('/api/v1/admin/restore').set(auth(admin)).send({ hello: 'world' }).expect(400);
      const bad = { ...backup, devices: [{ deviceId: 'no spaces allowed', name: 'x', site: 'y', keys: [] }], readings: [] };
      const res = await ctx.http.post('/api/v1/admin/restore').set(auth(admin)).send(bad).expect(400);
      expect(res.body.detail).toMatch(/nothing was restored/);
    });
  });
});
