import { createTestApp, login, minutesAgo, registerDevice, resetDatabase, sendTelemetry, TestContext } from './helpers';

describe('Readings, alerts and dashboard (e2e)', () => {
  let ctx: TestContext;
  let admin: string;
  let key: string;

  const ph = (value: number, min: number) => ({ parameter: 'ph', value, unit: 'pH', recordedAt: minutesAgo(min) });

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  beforeEach(async () => {
    await resetDatabase(ctx);
    admin = await login(ctx, 'admin');
    key = await registerDevice(ctx, admin, 'POD-LOOP-001');
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('readings API', () => {
    beforeEach(async () => {
      const readings = [];
      for (let i = 1; i <= 25; i++) {
        readings.push(ph(7 + i / 100, i));
        readings.push({ parameter: 'temperature', value: 20 + i / 10, unit: '°C', recordedAt: minutesAgo(i) });
      }
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings }).expect(200);
    });

    it('filters by parameter, newest first, and pages with a cursor without gaps or repeats', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const url: string = `/api/v1/devices/POD-LOOP-001/readings?parameter=ph&limit=10${cursor ? `&cursor=${cursor}` : ''}`;
        const res = await ctx.http.get(url).set('Authorization', `Bearer ${admin}`).expect(200);
        for (const r of res.body.data) {
          expect(r.parameter).toBe('ph');
          seen.push(r.recordedAt);
        }
        cursor = res.body.page.nextCursor;
        pages++;
      } while (cursor);
      expect(pages).toBe(3);
      expect(seen).toHaveLength(25);
      expect(new Set(seen).size).toBe(25);
      expect([...seen].sort().reverse()).toEqual(seen);
    });

    it('applies the time range (from inclusive, to exclusive) and ascending order', async () => {
      const from = minutesAgo(10.5);
      const to = minutesAgo(4.5);
      const res = await ctx.http
        .get(`/api/v1/devices/POD-LOOP-001/readings?parameter=temperature&from=${from}&to=${to}&order=asc`)
        .set('Authorization', `Bearer ${admin}`)
        .expect(200);
      expect(res.body.data).toHaveLength(6); // minutes 10..5
      const times = res.body.data.map((r: { recordedAt: string }) => r.recordedAt);
      expect([...times].sort()).toEqual(times);
    });

    it('rejects invalid ranges and cursors', async () => {
      const auth = { Authorization: `Bearer ${admin}` };
      await ctx.http
        .get(`/api/v1/devices/POD-LOOP-001/readings?from=${minutesAgo(1)}&to=${minutesAgo(5)}`)
        .set(auth)
        .expect(400);
      await ctx.http.get('/api/v1/devices/POD-LOOP-001/readings?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z').set(auth).expect(400);
      await ctx.http.get('/api/v1/devices/POD-LOOP-001/readings?cursor=garbage').set(auth).expect(400);
      await ctx.http.get('/api/v1/devices/POD-LOOP-001/readings?limit=5000').set(auth).expect(422);
    });
  });

  describe('threshold alerts', () => {
    it('opens ONE alert for repeated breaches and counts them', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.0, 5), ph(9.2, 4), ph(9.4, 3)] }).expect(200);
      await ctx.evaluator.evaluatePending();
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.5, 2)] }).expect(200);
      await ctx.evaluator.evaluatePending();

      const alerts = await ctx.http.get('/api/v1/alerts?type=threshold').set('Authorization', `Bearer ${admin}`).expect(200);
      expect(alerts.body.meta.total).toBe(1);
      expect(alerts.body.data[0]).toMatchObject({ status: 'OPEN', severity: 'WARNING', parameter: 'ph', triggerCount: 4, triggerValue: 9.5 });
    });

    it('re-running the evaluator does not duplicate alerts (idempotent processing)', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.0, 2)] }).expect(200);
      await ctx.evaluator.evaluatePending();
      await ctx.evaluator.evaluatePending();
      expect(await ctx.prisma.alert.count()).toBe(1);
      expect(await ctx.prisma.reading.count({ where: { evaluated: false } })).toBe(0);
    });

    it('resolves only after consecutive in-range readings (hysteresis)', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.0, 5), ph(7.0, 4)] }).expect(200);
      await ctx.evaluator.evaluatePending();
      expect((await ctx.prisma.alert.findFirstOrThrow()).status).toBe('OPEN');

      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(7.1, 3)] }).expect(200);
      await ctx.evaluator.evaluatePending();
      const alert = await ctx.prisma.alert.findFirstOrThrow();
      expect(alert.status).toBe('RESOLVED');
      expect(alert.resolvedReason).toContain('back in range');
    });

    it('does not raise alerts from late readings', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(10, 240)] }).expect(200);
      await ctx.evaluator.evaluatePending();
      expect(await ctx.prisma.alert.count()).toBe(0);
    });

    it('keeps telemetry when alert processing fails and catches up later', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.9, 1)] }).expect(200);
      // simulate a failure while writing the alert (inside the evaluator's transaction)
      const spy = jest.spyOn(ctx.evaluator as unknown as { apply: () => Promise<string> }, 'apply').mockRejectedValueOnce(new Error('db hiccup'));
      await expect(ctx.evaluator.evaluatePending()).rejects.toThrow('db hiccup');
      spy.mockRestore();
      expect(await ctx.prisma.reading.count({ where: { evaluated: false } })).toBe(1);
      await ctx.evaluator.evaluatePending();
      expect(await ctx.prisma.alert.count()).toBe(1);
    });

    it('lets operators acknowledge and resolve but not viewers', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.0, 1)] }).expect(200);
      await ctx.evaluator.evaluatePending();
      const alert = await ctx.prisma.alert.findFirstOrThrow();
      const viewer = await login(ctx, 'viewer');
      const operator = await login(ctx, 'operator');
      await ctx.http.post(`/api/v1/alerts/${alert.id}/acknowledge`).set('Authorization', `Bearer ${viewer}`).expect(403);
      const ack = await ctx.http.post(`/api/v1/alerts/${alert.id}/acknowledge`).set('Authorization', `Bearer ${operator}`).expect(200);
      expect(ack.body.status).toBe('ACKNOWLEDGED');
      await ctx.http.post(`/api/v1/alerts/${alert.id}/acknowledge`).set('Authorization', `Bearer ${operator}`).expect(409);
      const resolved = await ctx.http.post(`/api/v1/alerts/${alert.id}/resolve`).set('Authorization', `Bearer ${operator}`).expect(200);
      expect(resolved.body.status).toBe('RESOLVED');
    });
  });

  describe('offline alerts and dashboard', () => {
    async function setLastSeen(deviceUid: string, secondsAgo: number) {
      await ctx.prisma.device.update({
        where: { deviceUid },
        data: { lastSeenAt: new Date(Date.now() - secondsAgo * 1000) },
      });
    }

    it('opens one offline alert per device, never for never-seen devices, and resolves on recovery', async () => {
      await registerDevice(ctx, admin, 'POD-NEW-002'); // never reported
      await setLastSeen('POD-LOOP-001', 10 * 60); // 10 min > 5 x 60 s

      await ctx.offline.sweep();
      await ctx.offline.sweep(); // second sweep must not duplicate
      const open = await ctx.prisma.alert.findMany({ where: { type: 'OFFLINE' } });
      expect(open).toHaveLength(1);
      expect(open[0].status).toBe('OPEN');

      // device reports again -> resolved on the next sweep
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(7, 0)] }).expect(200);
      const { resolved } = await ctx.offline.sweep();
      expect(resolved).toBe(1);
      expect((await ctx.prisma.alert.findFirstOrThrow({ where: { type: 'OFFLINE' } })).status).toBe('RESOLVED');
    });

    it('returns summary counts for total, online, stale, offline and alerting devices', async () => {
      await registerDevice(ctx, admin, 'POD-ON-002');
      await registerDevice(ctx, admin, 'POD-STALE-003');
      await registerDevice(ctx, admin, 'POD-NEW-004');
      await setLastSeen('POD-LOOP-001', 600); // offline
      await setLastSeen('POD-ON-002', 30); // online
      await setLastSeen('POD-STALE-003', 200); // stale
      await ctx.offline.sweep();

      const viewer = await login(ctx, 'viewer');
      const res = await ctx.http.get('/api/v1/dashboard/summary').set('Authorization', `Bearer ${viewer}`).expect(200);
      expect(res.body.devices).toEqual({
        total: 4,
        online: 1,
        stale: 1,
        offline: 1,
        neverSeen: 1,
        disabled: 0,
        alerting: 1,
      });
      expect(res.body.alerts).toMatchObject({ open: 1, unresolvedBySeverity: { CRITICAL: 1 } });
    });
  });
});
