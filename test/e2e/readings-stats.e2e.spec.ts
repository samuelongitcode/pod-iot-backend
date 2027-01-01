import { createTestApp, login, minutesAgo, registerDevice, resetDatabase, sendTelemetry, TestContext } from './helpers';

describe('Reading statistics for charts (e2e)', () => {
  let ctx: TestContext;
  let viewer: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDatabase(ctx);
    const admin = await login(ctx, 'admin');
    viewer = await login(ctx, 'viewer');
    const key = await registerDevice(ctx, admin, 'POD-STAT-001');
    await registerDevice(ctx, admin, 'POD-STAT-002');
    // pH: 7.0, 7.2, 7.4 in one old bucket and 9.0 recently; temperature once
    // three readings inside ONE minute (aligned), so they always share a 60 s bucket
    const minute = Math.floor(Date.now() / 60_000) * 60_000 - 50 * 60_000;
    const at = (sec: number) => new Date(minute + sec * 1000).toISOString();
    const readings = [
      { parameter: 'ph', value: 7.0, unit: 'pH', recordedAt: at(5) },
      { parameter: 'ph', value: 7.2, unit: 'pH', recordedAt: at(20) },
      { parameter: 'ph', value: 7.4, unit: 'pH', recordedAt: at(35) },
      { parameter: 'ph', value: 9.0, unit: 'pH', recordedAt: minutesAgo(5) },
      { parameter: 'temperature', value: 82.4, unit: '°F', recordedAt: minutesAgo(5) },
    ];
    await sendTelemetry(ctx, 'POD-STAT-001', key, { readings }).expect(200);
    await ctx.prisma.alertRule.create({
      data: {
        name: 'Stat device pH low',
        parameter: 'ph',
        operator: 'LT',
        threshold: 6.8,
        severity: 'WARNING',
        deviceId: (await ctx.prisma.device.findUniqueOrThrow({ where: { deviceUid: 'POD-STAT-001' } })).id,
      },
    });
    const other = await ctx.prisma.device.findUniqueOrThrow({ where: { deviceUid: 'POD-STAT-002' } });
    await ctx.prisma.alertRule.create({
      data: { name: 'Other device only', parameter: 'ph', operator: 'GT', threshold: 7, severity: 'INFO', deviceId: other.id },
    });
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  const stats = (qs = '') => ctx.http.get(`/api/v1/devices/POD-STAT-001/readings/stats${qs}`).set('Authorization', `Bearer ${viewer}`);

  it('summarises each parameter in time buckets with overall statistics', async () => {
    const from = minutesAgo(60);
    const res = await stats(`?from=${from}&points=60`).expect(200);
    expect(res.body.bucketSeconds).toBe(60);
    const ph = res.body.parameters.find((p: { parameter: string }) => p.parameter === 'ph');
    expect(ph).toMatchObject({ displayName: 'pH', unit: 'pH', stats: { count: 4, min: 7, max: 9, last: 9, avg: 7.65 } });
    expect(ph.series.map((b: { count: number }) => b.count).reduce((a: number, b: number) => a + b, 0)).toBe(4);
    const old = ph.series.find((b: { min: number }) => b.min === 7);
    expect(old).toMatchObject({ max: 7.4, avg: 7.2 });
    const temp = res.body.parameters.find((p: { parameter: string }) => p.parameter === 'temperature');
    expect(temp).toMatchObject({ unit: '°C', stats: { count: 1, last: 28 } });
  });

  it('includes the thresholds that apply to this device (global + its own), not other devices', async () => {
    const res = await stats('?parameter=ph').expect(200);
    expect(res.body.parameters).toHaveLength(1);
    const names = res.body.parameters[0].thresholds.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['pH too high', 'Stat device pH low']));
    expect(names).not.toContain('Other device only');
  });

  it('picks a larger bucket for a longer range and rejects bad ranges', async () => {
    const week = await stats(`?from=${minutesAgo(7 * 24 * 60)}`).expect(200);
    expect(week.body.bucketSeconds).toBe(7200);
    await stats(`?from=${minutesAgo(1)}&to=${minutesAgo(2)}`).expect(400);
    await stats(`?from=${minutesAgo(100 * 24 * 60)}`).expect(400);
    await ctx.http.get('/api/v1/devices/NOPE-000/readings/stats').set('Authorization', `Bearer ${viewer}`).expect(404);
  });
});
