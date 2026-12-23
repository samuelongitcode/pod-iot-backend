import { createTestApp, login, minutesAgo, registerDevice, resetDatabase, sendTelemetry, TestContext } from './helpers';

describe('Telemetry ingestion (e2e)', () => {
  let ctx: TestContext;
  let admin: string;
  let key: string;

  const batch = (t = minutesAgo(1)) => ({
    deviceId: 'POD-LOOP-001',
    readings: [
      { parameter: 'ph', value: 7.2, unit: 'pH', recordedAt: t },
      { parameter: 'temperature', value: 28.4, unit: '°C', recordedAt: t },
    ],
  });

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

  describe('device authentication', () => {
    it('rejects a request without a device key (401)', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', undefined, batch()).expect(401);
    });

    it('rejects a wrong key (401) and a malformed key (401)', async () => {
      const forged = key.slice(0, -4) + 'AAAA';
      await sendTelemetry(ctx, 'POD-LOOP-001', forged, batch()).expect(401);
      await sendTelemetry(ctx, 'POD-LOOP-001', 'not-a-key', batch()).expect(401);
    });

    it('rejects a user JWT on the device endpoint (401)', async () => {
      await ctx.http
        .post('/api/v1/devices/POD-LOOP-001/telemetry')
        .set('Authorization', `Bearer ${admin}`)
        .send(batch())
        .expect(401);
    });

    it("forbids a device from writing another device's telemetry (403)", async () => {
      await registerDevice(ctx, admin, 'POD-LOOP-002');
      await sendTelemetry(ctx, 'POD-LOOP-002', key, { readings: batch().readings }).expect(403);
    });

    it('rejects a revoked key', async () => {
      const keyRow = await ctx.prisma.deviceKey.findFirstOrThrow();
      await ctx.http.delete(`/api/v1/devices/POD-LOOP-001/keys/${keyRow.id}`).set('Authorization', `Bearer ${admin}`).expect(204);
      await sendTelemetry(ctx, 'POD-LOOP-001', key, batch()).expect(401);
    });
  });

  describe('ingestion', () => {
    it('accepts a batch, stores readings and updates last seen', async () => {
      const res = await sendTelemetry(ctx, 'POD-LOOP-001', key, batch()).expect(200);
      expect(res.body).toMatchObject({ received: 2, accepted: 2, duplicates: 0, quarantined: 0, rejected: [] });
      expect(await ctx.prisma.reading.count()).toBe(2);
      const device = await ctx.prisma.device.findUniqueOrThrow({ where: { deviceUid: 'POD-LOOP-001' } });
      expect(device.lastSeenAt).not.toBeNull();
      const details = await ctx.http.get('/api/v1/devices/POD-LOOP-001').set('Authorization', `Bearer ${admin}`).expect(200);
      expect(details.body.status).toBe('ONLINE');
    });

    it('accepts a single reading without the batch wrapper', async () => {
      const res = await sendTelemetry(ctx, 'POD-LOOP-001', key, {
        parameter: 'ph',
        value: 7.0,
        unit: 'pH',
        recordedAt: minutesAgo(1),
      }).expect(200);
      expect(res.body.accepted).toBe(1);
    });

    it('quarantines invalid readings and keeps the valid ones', async () => {
      const t = minutesAgo(1);
      const res = await sendTelemetry(ctx, 'POD-LOOP-001', key, {
        readings: [
          { parameter: 'ph', value: 7.1, unit: 'pH', recordedAt: t },
          { parameter: 'radiation', value: 1, unit: 'Sv', recordedAt: t },
          { parameter: 'ph', value: 'high', unit: 'pH', recordedAt: t },
          { parameter: 'temperature', value: 20, unit: 'lightyears', recordedAt: t },
          { parameter: 'ph', value: 7, unit: 'pH', recordedAt: new Date(Date.now() + 3_600_000).toISOString() },
        ],
      }).expect(200);
      expect(res.body).toMatchObject({ received: 5, accepted: 1, quarantined: 4 });
      expect(res.body.rejected.map((r: { index: number }) => r.index)).toEqual([1, 2, 3, 4]);
      expect(await ctx.prisma.quarantinedReading.count()).toBe(4);

      const q = await ctx.http.get('/api/v1/devices/POD-LOOP-001/quarantine').set('Authorization', `Bearer ${admin}`).expect(200);
      expect(q.body.data).toHaveLength(4);
    });

    it('rejects a malformed envelope with 422 and malformed JSON with 400', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [] }).expect(422);
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: 'x' }).expect(422);
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { deviceId: 'POD-OTHER', readings: batch().readings }).expect(422);
      const res = await ctx.http
        .post('/api/v1/devices/POD-LOOP-001/telemetry')
        .set('X-Device-Key', key)
        .set('Content-Type', 'application/json')
        .send('{"readings": [')
        .expect(400);
      expect(res.body.title).toBe('Bad Request');
    });

    it('rejects batches above the size limit', async () => {
      const readings = Array.from({ length: 501 }, (_, i) => ({
        parameter: 'ph',
        value: 7,
        unit: 'pH',
        recordedAt: new Date(Date.now() - (i + 1) * 1000).toISOString(),
      }));
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings }).expect(422);
    });

    it('converts units and flags late readings', async () => {
      const res = await sendTelemetry(ctx, 'POD-LOOP-001', key, {
        readings: [
          { parameter: 'temperature', value: 82.4, unit: '°F', recordedAt: minutesAgo(1) },
          { parameter: 'ph', value: 7, unit: 'pH', recordedAt: minutesAgo(180) },
        ],
      }).expect(200);
      expect(res.body).toMatchObject({ accepted: 2, late: 1 });
      const temp = await ctx.prisma.reading.findFirstOrThrow({ where: { parameter: 'temperature' } });
      expect(temp).toMatchObject({ value: 28, unit: '°C', isLate: false });
    });
  });

  describe('duplicates and retries', () => {
    it('stores a resent batch only once (natural key) and still answers 200', async () => {
      const body = batch();
      await sendTelemetry(ctx, 'POD-LOOP-001', key, body).expect(200);
      const again = await sendTelemetry(ctx, 'POD-LOOP-001', key, body).expect(200);
      expect(again.body).toMatchObject({ accepted: 0, duplicates: 2 });
      expect(await ctx.prisma.reading.count()).toBe(2);
    });

    it('counts duplicates inside one batch', async () => {
      const t = minutesAgo(1);
      const r = { parameter: 'ph', value: 7, unit: 'pH', recordedAt: t };
      const res = await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [r, r, r] }).expect(200);
      expect(res.body).toMatchObject({ accepted: 1, duplicates: 2 });
    });

    it('replays the original response for the same Idempotency-Key (5 retries)', async () => {
      const body = batch();
      const first = await sendTelemetry(ctx, 'POD-LOOP-001', key, body).set('Idempotency-Key', 'batch-0001').expect(200);
      for (let i = 0; i < 5; i++) {
        const retry = await sendTelemetry(ctx, 'POD-LOOP-001', key, body).set('Idempotency-Key', 'batch-0001').expect(200);
        expect(retry.headers['idempotent-replayed']).toBe('true');
        expect(retry.body).toEqual(first.body); // same batchId, same counts: delivery acknowledged
      }
      expect(await ctx.prisma.reading.count()).toBe(2);
    });

    it('handles concurrent retries with the same Idempotency-Key', async () => {
      const body = batch();
      const results = await Promise.all(
        Array.from({ length: 5 }, () => sendTelemetry(ctx, 'POD-LOOP-001', key, body).set('Idempotency-Key', 'batch-race')),
      );
      for (const r of results) expect([200, 409]).toContain(r.status);
      expect(results.filter((r) => r.status === 200).length).toBeGreaterThan(0);
      expect(await ctx.prisma.reading.count()).toBe(2);
      expect(await ctx.prisma.ingestRequest.count()).toBe(1);
    });

    it('rejects reuse of an Idempotency-Key with a different body (409)', async () => {
      await sendTelemetry(ctx, 'POD-LOOP-001', key, batch(minutesAgo(1))).set('Idempotency-Key', 'batch-0002').expect(200);
      await sendTelemetry(ctx, 'POD-LOOP-001', key, batch(minutesAgo(2))).set('Idempotency-Key', 'batch-0002').expect(409);
    });
  });
});
