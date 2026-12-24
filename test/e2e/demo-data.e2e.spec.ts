import { createDemoData } from '../../src/database/demo-data';
import { createTestApp, login, resetDatabase, sendTelemetry, TestContext } from './helpers';

describe('Demo data (e2e)', () => {
  let ctx: TestContext;
  let admin: string;

  const run = (reset = false) =>
    createDemoData(ctx.prisma, { evaluator: ctx.evaluator, offline: ctx.offline }, { reset, pepper: ctx.config.auth.deviceKeyPepper });

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDatabase(ctx);
    await ctx.prisma.alertRule.create({
      data: { name: 'Low dissolved oxygen', parameter: 'dissolved_oxygen', operator: 'LT', threshold: 4, severity: 'CRITICAL' },
    });
    admin = await login(ctx, 'admin');
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('creates a fleet in every status, with alerts produced by the real evaluator and sweep', async () => {
    const { keys } = await run();
    expect(keys).toHaveLength(8);

    const devices = await ctx.http.get('/api/v1/devices?limit=50').set('Authorization', `Bearer ${admin}`).expect(200);
    const status = Object.fromEntries(devices.body.data.map((d: { deviceId: string; status: string }) => [d.deviceId, d.status]));
    expect(status).toEqual({
      'POD-LOOP-001': 'ONLINE',
      'POD-LOOP-002': 'ONLINE',
      'POD-ENV-003': 'ONLINE',
      'POD-TANK-004': 'ONLINE',
      'POD-TANK-005': 'STALE',
      'POD-LOOP-006': 'OFFLINE',
      'POD-TANK-007': 'NEVER_SEEN',
      'POD-ENV-008': 'DISABLED',
    });

    const alerts = await ctx.prisma.alert.findMany({ include: { device: true } });
    const find = (uid: string, type: string) => alerts.find((a) => a.device.deviceUid === uid && a.type === type);
    expect(find('POD-LOOP-002', 'THRESHOLD')).toMatchObject({ severity: 'WARNING', status: 'OPEN', parameter: 'ph' });
    expect(find('POD-LOOP-002', 'THRESHOLD')!.triggerCount).toBeGreaterThanOrEqual(10);
    expect(find('POD-TANK-004', 'THRESHOLD')).toMatchObject({ severity: 'CRITICAL', status: 'ACKNOWLEDGED', parameter: 'temperature' });
    const oxygen = find('POD-LOOP-001', 'THRESHOLD')!;
    expect(oxygen).toMatchObject({ status: 'RESOLVED', parameter: 'dissolved_oxygen' });
    expect(oxygen.resolvedAt!.getTime()).toBeLessThan(Date.now() - 2 * 3_600_000); // resolved in the story, not "now"
    expect(find('POD-LOOP-006', 'OFFLINE')).toMatchObject({ status: 'OPEN', severity: 'CRITICAL' });
    expect(alerts).toHaveLength(4);

    expect(await ctx.prisma.reading.count({ where: { evaluated: false } })).toBe(0);
    expect(await ctx.prisma.reading.count({ where: { isLate: true } })).toBeGreaterThan(0);
    expect(await ctx.prisma.quarantinedReading.count()).toBe(3);

    // the printed keys really work
    const [uid, , , key] = keys[0].split('\t');
    await sendTelemetry(ctx, uid, key, { parameter: 'ph', value: 7.1, unit: 'pH', recordedAt: new Date().toISOString() }).expect(200);
  });

  it('refuses to run twice unless reset is asked for', async () => {
    await expect(run()).rejects.toThrow(/already exist/);
    await run(true);
    expect(await ctx.prisma.device.count()).toBe(8);
    expect(await ctx.prisma.alert.count()).toBe(4);
  });
});
