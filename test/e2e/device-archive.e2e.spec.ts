import { createTestApp, login, minutesAgo, registerDevice, resetDatabase, sendTelemetry, TestContext } from './helpers';

describe('Device archive: soft delete, restore, permanent delete (e2e)', () => {
  let ctx: TestContext;
  let admin: string;
  let operator: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  beforeEach(async () => {
    await resetDatabase(ctx);
    admin = await login(ctx, 'admin');
    operator = await login(ctx, 'operator');
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const list = (qs = '') => ctx.http.get(`/api/v1/devices${qs}`).set(as(admin));

  /** A device with a reading and an open pH alert. */
  async function deviceWithAlert(id: string): Promise<string> {
    const key = await registerDevice(ctx, admin, id);
    await sendTelemetry(ctx, id, key, { parameter: 'ph', value: 9.4, unit: 'pH', recordedAt: minutesAgo(1) }).expect(200);
    await ctx.evaluator.evaluatePending();
    return key;
  }

  it('archive hides the device from the list and the summary, refuses its key and resolves its alerts', async () => {
    const key = await deviceWithAlert('POD-ARC-001');
    await registerDevice(ctx, admin, 'POD-ARC-002');
    expect((await ctx.http.get('/api/v1/dashboard/summary').set(as(admin))).body.alerts.open).toBe(1);

    const res = await ctx.http.post('/api/v1/devices/POD-ARC-001/archive').set(as(admin)).expect(200);
    expect(res.body).toMatchObject({ deviceId: 'POD-ARC-001', status: 'ARCHIVED', alertsResolved: 1, isActive: false });
    expect(res.body.deleteAfter).toBeTruthy();

    const active = await list().expect(200);
    expect(active.body.data.map((d: { deviceId: string }) => d.deviceId)).toEqual(['POD-ARC-002']);
    const archive = await list('?archived=true').expect(200);
    expect(archive.body.data).toHaveLength(1);
    expect(archive.body.data[0]).toMatchObject({ deviceId: 'POD-ARC-001', status: 'ARCHIVED' });
    expect((await list('?status=ARCHIVED')).body.meta.total).toBe(1);

    const summary = (await ctx.http.get('/api/v1/dashboard/summary').set(as(admin))).body;
    expect(summary.devices.total).toBe(1);
    expect(summary.archivedDevices).toBe(1);
    expect(summary.alerts.open).toBe(0);

    const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { device: { deviceUid: 'POD-ARC-001' } } });
    expect(alert).toMatchObject({ status: 'RESOLVED', resolvedReason: 'device archived' });

    await sendTelemetry(ctx, 'POD-ARC-001', key, { parameter: 'ph', value: 7, unit: 'pH', recordedAt: minutesAgo(0) }).expect(401);
    // history stays readable while archived
    const detail = await ctx.http.get('/api/v1/devices/POD-ARC-001').set(as(admin)).expect(200);
    expect(detail.body.status).toBe('ARCHIVED');
    await ctx.http.get('/api/v1/devices/POD-ARC-001/readings').set(as(admin)).expect(200);
  });

  it('an archived id cannot be registered again; it cannot be enabled until restored', async () => {
    await registerDevice(ctx, admin, 'POD-ARC-003');
    await ctx.http.post('/api/v1/devices/POD-ARC-003/archive').set(as(admin)).expect(200);
    await ctx.http.post('/api/v1/devices/POD-ARC-003/archive').set(as(admin)).expect(409);
    const dup = await ctx.http.post('/api/v1/devices').set(as(admin)).send({ deviceId: 'POD-ARC-003', name: 'again', site: 'x' }).expect(409);
    expect(dup.body.detail).toMatch(/archive/);
    await ctx.http.patch('/api/v1/devices/POD-ARC-003').set(as(admin)).send({ isActive: true }).expect(409);
  });

  it('restore brings it back DISABLED; enabling it makes the key work again', async () => {
    const key = await registerDevice(ctx, admin, 'POD-ARC-004');
    await ctx.http.post('/api/v1/devices/POD-ARC-004/archive').set(as(admin)).expect(200);
    const res = await ctx.http.post('/api/v1/devices/POD-ARC-004/restore').set(as(admin)).expect(200);
    expect(res.body).toMatchObject({ status: 'DISABLED', archivedAt: null, deleteAfter: null });
    expect((await list()).body.meta.total).toBe(1);
    await ctx.http.post('/api/v1/devices/POD-ARC-004/restore').set(as(admin)).expect(409);
    await sendTelemetry(ctx, 'POD-ARC-004', key, { parameter: 'ph', value: 7, unit: 'pH', recordedAt: minutesAgo(0) }).expect(401);
    await ctx.http.patch('/api/v1/devices/POD-ARC-004').set(as(admin)).send({ isActive: true }).expect(200);
    await sendTelemetry(ctx, 'POD-ARC-004', key, { parameter: 'ph', value: 7, unit: 'pH', recordedAt: minutesAgo(0) }).expect(200);
  });

  it('permanent delete needs the archive first and the device id repeated, then removes everything', async () => {
    await deviceWithAlert('POD-ARC-005');
    await ctx.http.delete('/api/v1/devices/POD-ARC-005?confirm=POD-ARC-005').set(as(admin)).expect(409);
    await ctx.http.post('/api/v1/devices/POD-ARC-005/archive').set(as(admin)).expect(200);
    await ctx.http.delete('/api/v1/devices/POD-ARC-005').set(as(admin)).expect(422);
    await ctx.http.delete('/api/v1/devices/POD-ARC-005?confirm=POD-ARC-999').set(as(admin)).expect(400);

    const res = await ctx.http.delete('/api/v1/devices/POD-ARC-005?confirm=pod-arc-005').set(as(admin)).expect(200);
    expect(res.body).toEqual({ deviceId: 'POD-ARC-005', deleted: { readings: 1, quarantined: 0, alerts: 1, keys: 1 } });
    await ctx.http.get('/api/v1/devices/POD-ARC-005').set(as(admin)).expect(404);
    expect(await ctx.prisma.reading.count()).toBe(0);
    expect(await ctx.prisma.alert.count()).toBe(0);
    // the id is free again
    await registerDevice(ctx, admin, 'POD-ARC-005');
  });

  it('only admins archive, restore or delete', async () => {
    await registerDevice(ctx, admin, 'POD-ARC-006');
    await ctx.http.post('/api/v1/devices/POD-ARC-006/archive').set(as(operator)).expect(403);
    await ctx.http.post('/api/v1/devices/POD-ARC-006/archive').set(as(admin)).expect(200);
    await ctx.http.post('/api/v1/devices/POD-ARC-006/restore').set(as(operator)).expect(403);
    await ctx.http.delete('/api/v1/devices/POD-ARC-006?confirm=POD-ARC-006').set(as(operator)).expect(403);
  });

  it('the worker deletes archived devices after ARCHIVE_RETENTION_DAYS', async () => {
    await registerDevice(ctx, admin, 'POD-ARC-007');
    await registerDevice(ctx, admin, 'POD-ARC-008');
    await ctx.http.post('/api/v1/devices/POD-ARC-007/archive').set(as(admin)).expect(200);
    await ctx.http.post('/api/v1/devices/POD-ARC-008/archive').set(as(admin)).expect(200);
    const days = ctx.config.devices.archiveRetentionDays;
    await ctx.prisma.device.update({
      where: { deviceUid: 'POD-ARC-007' },
      data: { archivedAt: new Date(Date.now() - (days + 1) * 86_400_000) },
    });
    await ctx.offline.cleanup();
    const left = await ctx.prisma.device.findMany({ select: { deviceUid: true } });
    expect(left.map((d) => d.deviceUid)).toEqual(['POD-ARC-008']);
  });
});
