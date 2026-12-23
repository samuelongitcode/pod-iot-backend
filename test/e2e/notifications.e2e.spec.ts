import { createHmac } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { createServer, IncomingHttpHeaders, Server } from 'node:http';
import { NotificationDispatcherService } from '../../src/notifications/notification-dispatcher.service';
import { NotificationOutboxService } from '../../src/notifications/notification-outbox.service';
import { createTestApp, login, minutesAgo, registerDevice, resetDatabase, sendTelemetry, TestContext } from './helpers';

/** A local webhook receiver: answers with the queued status codes (200 when the queue is empty). */
class Receiver {
  readonly requests: { headers: IncomingHttpHeaders; body: string }[] = [];
  readonly statuses: number[] = [];
  private server!: Server;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        this.requests.push({ headers: req.headers, body });
        res.statusCode = this.statuses.shift() ?? 200;
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/hook`;
  }

  reset(): void {
    this.requests.length = 0;
    this.statuses.length = 0;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

describe('Alert notifications - transactional outbox (e2e)', () => {
  let ctx: TestContext;
  let admin: string;
  let key: string;
  let dispatcher: NotificationDispatcherService;
  const receiver = new Receiver();

  const ph = (value: number, min = 1) => ({ parameter: 'ph', value, unit: 'pH', recordedAt: minutesAgo(min) });
  const auth = () => ({ Authorization: `Bearer ${admin}` });

  async function createChannel(body: Record<string, unknown>) {
    const res = await ctx.http.post('/api/v1/notifications/channels').set(auth()).send(body).expect(201);
    return res.body as { id: string; signingSecret?: string };
  }

  async function breach(value = 9.2) {
    await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(value)] }).expect(200);
    await ctx.evaluator.evaluatePending();
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    dispatcher = ctx.app.get(NotificationDispatcherService, { strict: false });
    await receiver.start();
  });
  beforeEach(async () => {
    receiver.reset();
    await resetDatabase(ctx);
    admin = await login(ctx, 'admin');
    key = await registerDevice(ctx, admin, 'POD-LOOP-001');
  });
  afterAll(async () => {
    await receiver.stop();
    await ctx.app.close();
  });

  describe('channels API', () => {
    it('lets only admins manage channels and refuses providers that are not configured', async () => {
      const operator = await login(ctx, 'operator');
      await ctx.http.get('/api/v1/notifications/channels').set('Authorization', `Bearer ${operator}`).expect(403);
      await ctx.http.get('/api/v1/notifications').set('Authorization', `Bearer ${operator}`).expect(403);

      const channel = await createChannel({ name: 'Ops hook', type: 'webhook', target: receiver.url });
      expect(channel.signingSecret).toMatch(/^whsec_[0-9a-f]{64}$/);

      const list = await ctx.http.get('/api/v1/notifications/channels').set(auth()).expect(200);
      expect(list.body.providers).toEqual({ WEBHOOK: true, EMAIL: false, SMS: false, WHATSAPP: false });
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).not.toHaveProperty('signingSecret');

      await ctx.http.post('/api/v1/notifications/channels').set(auth()).send({ name: 'Mail', type: 'EMAIL', target: 'ops@example.com' }).expect(422);
      await ctx.http.post('/api/v1/notifications/channels').set(auth()).send({ name: 'WA', type: 'WHATSAPP', target: '+2348012345678' }).expect(422);
      await ctx.http.post('/api/v1/notifications/channels').set(auth()).send({ name: 'Bad', type: 'WEBHOOK', target: 'ftp://x.example' }).expect(422);
      await ctx.http.post('/api/v1/notifications/channels').set(auth()).send({ name: 'Bad', type: 'PIGEON', target: 'x' }).expect(422);

      const secret = await ctx.http.get(`/api/v1/notifications/channels/${channel.id}/secret`).set(auth()).expect(200);
      expect(secret.body.signingSecret).toBe(channel.signingSecret);
      await ctx.http.patch(`/api/v1/notifications/channels/${channel.id}`).set(auth()).send({ minSeverity: 'critical' }).expect(200);
      await ctx.http.delete(`/api/v1/notifications/channels/${channel.id}`).set(auth()).expect(204);
      await ctx.http.delete(`/api/v1/notifications/channels/${channel.id}`).set(auth()).expect(404);
    });

    it('delivers a test message through the outbox', async () => {
      const channel = await createChannel({ name: 'Ops hook', type: 'WEBHOOK', target: receiver.url });
      await ctx.http.post(`/api/v1/notifications/channels/${channel.id}/test`).set(auth()).expect(202);
      expect(await dispatcher.dispatchDue()).toBe(1);
      expect(receiver.requests).toHaveLength(1);
      expect(receiver.requests[0].headers['x-pod-event']).toBe('TEST');
      const log = await ctx.http.get('/api/v1/notifications?status=SENT').set(auth()).expect(200);
      expect(log.body.meta.total).toBe(1);
    });
  });

  describe('enqueueing (same transaction as the alert)', () => {
    it('queues one notification per matching channel, filtered by severity, never twice', async () => {
      await createChannel({ name: 'All warnings', type: 'WEBHOOK', target: receiver.url, minSeverity: 'WARNING' });
      await createChannel({ name: 'Critical only', type: 'WEBHOOK', target: receiver.url, minSeverity: 'CRITICAL' });
      const off = await createChannel({ name: 'Disabled', type: 'WEBHOOK', target: receiver.url, minSeverity: 'INFO' });
      await ctx.http.patch(`/api/v1/notifications/channels/${off.id}`).set(auth()).send({ isActive: false }).expect(200);

      await breach(9.2); // pH rule = WARNING
      await breach(9.4); // same alert, trigger_count 2: no new notification
      await ctx.evaluator.evaluatePending(); // nothing left: still no duplicate

      const rows = await ctx.prisma.notification.findMany({ include: { channel: true } });
      expect(rows).toHaveLength(1);
      expect(rows[0].channel.name).toBe('All warnings');
      expect(rows[0].event).toBe('OPENED');
      expect(rows[0].status).toBe('PENDING');
      expect(rows[0].payload).toMatchObject({
        event: 'OPENED',
        alert: { severity: 'WARNING', parameter: 'ph', value: 9.2 },
        device: { deviceId: 'POD-LOOP-001' },
      });
    });

    it('rolls back the alert when its notification cannot be written, then catches up', async () => {
      await createChannel({ name: 'Ops hook', type: 'WEBHOOK', target: receiver.url });
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(9.9)] }).expect(200);
      const outbox = ctx.app.get(NotificationOutboxService, { strict: false });
      const spy = jest.spyOn(outbox, 'enqueueForAlerts').mockRejectedValueOnce(new Error('outbox write failed'));
      await expect(ctx.evaluator.evaluatePending()).rejects.toThrow('outbox write failed');
      spy.mockRestore();
      // nothing half-done: no alert without its notification, the reading is still queued
      expect(await ctx.prisma.alert.count()).toBe(0);
      expect(await ctx.prisma.reading.count({ where: { evaluated: false } })).toBe(1);

      await ctx.evaluator.evaluatePending();
      expect(await ctx.prisma.alert.count()).toBe(1);
      expect(await ctx.prisma.notification.count()).toBe(1);
    });

    it('queues RESOLVED on automatic and manual resolve, unless the channel opted out', async () => {
      await createChannel({ name: 'Opened and resolved', type: 'WEBHOOK', target: receiver.url });
      await createChannel({ name: 'Opened only', type: 'WEBHOOK', target: receiver.url, notifyResolved: false });

      await breach(9.2);
      await sendTelemetry(ctx, 'POD-LOOP-001', key, { readings: [ph(7.1), ph(7.2, 0)] }).expect(200);
      await ctx.evaluator.evaluatePending(); // 2 in-range readings -> resolved by hysteresis
      expect(await ctx.prisma.notification.count({ where: { event: 'RESOLVED' } })).toBe(1);

      await breach(9.5); // a new alert
      const alert = await ctx.prisma.alert.findFirstOrThrow({ where: { status: 'OPEN' } });
      await ctx.http.post(`/api/v1/alerts/${alert.id}/resolve`).set(auth()).expect(200);
      const forAlert = await ctx.prisma.notification.findMany({ where: { alertId: alert.id }, orderBy: { createdAt: 'asc' } });
      expect(forAlert.map((n) => n.event).sort()).toEqual(['OPENED', 'OPENED', 'RESOLVED']);
    });

    it('queues offline alerts from the sweep', async () => {
      await createChannel({ name: 'Critical only', type: 'WEBHOOK', target: receiver.url, minSeverity: 'CRITICAL' });
      await ctx.prisma.device.update({ where: { deviceUid: 'POD-LOOP-001' }, data: { lastSeenAt: new Date(Date.now() - 600_000) } });
      await ctx.offline.sweep();
      await ctx.offline.sweep();
      const rows = await ctx.prisma.notification.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0].payload).toMatchObject({ alert: { type: 'OFFLINE', severity: 'CRITICAL' } });
    });
  });

  describe('dispatching', () => {
    it('signs webhooks so the receiver can verify them', async () => {
      const channel = await createChannel({ name: 'Ops hook', type: 'WEBHOOK', target: receiver.url });
      await breach(9.2);
      expect(await dispatcher.dispatchDue()).toBe(1);

      const { headers, body } = receiver.requests[0];
      const expected = createHmac('sha256', channel.signingSecret!)
        .update(`${String(headers['x-pod-timestamp'])}.${body}`)
        .digest('hex');
      expect(headers['x-pod-signature']).toBe(`sha256=${expected}`);
      const row = await ctx.prisma.notification.findFirstOrThrow();
      expect(headers['x-pod-delivery']).toBe(row.id);
      expect(JSON.parse(body)).toMatchObject({ id: row.id, event: 'OPENED', device: { deviceId: 'POD-LOOP-001' } });
      expect(row.status).toBe('SENT');
      expect(row.sentAt).not.toBeNull();
      expect(await dispatcher.dispatchDue()).toBe(0); // nothing sent twice
    });

    it('retries temporary errors with backoff and fails permanent ones at once', async () => {
      await createChannel({ name: 'Ops hook', type: 'WEBHOOK', target: receiver.url });
      await breach(9.2);

      receiver.statuses.push(503);
      await dispatcher.dispatchDue();
      let row = await ctx.prisma.notification.findFirstOrThrow();
      expect(row).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'webhook answered HTTP 503' });
      expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 10_000);
      expect(await dispatcher.dispatchDue()).toBe(0); // not due yet

      await ctx.prisma.notification.update({ where: { id: row.id }, data: { nextAttemptAt: new Date() } });
      await dispatcher.dispatchDue();
      row = await ctx.prisma.notification.findFirstOrThrow();
      expect(row).toMatchObject({ status: 'SENT', attempts: 2 });

      // a 4xx will not get better by retrying
      await breach(9.3);
      await ctx.prisma.alert.updateMany({ data: { status: 'RESOLVED' } });
      await breach(9.6);
      receiver.statuses.push(400);
      await dispatcher.dispatchDue();
      const failed = await ctx.prisma.notification.findFirstOrThrow({ where: { status: 'FAILED' } });
      expect(failed.attempts).toBe(1);

      // the admin retries it after fixing the receiver
      const retried = await ctx.http.post(`/api/v1/notifications/${failed.id}/retry`).set(auth()).expect(200);
      expect(retried.body).toMatchObject({ status: 'PENDING', attempts: 0 });
      await ctx.http.post(`/api/v1/notifications/${failed.id}/retry`).set(auth()).expect(409);
      await dispatcher.dispatchDue();
      expect((await ctx.prisma.notification.findUniqueOrThrow({ where: { id: failed.id } })).status).toBe('SENT');
    });

    it('gives up after the maximum number of attempts', async () => {
      await createChannel({ name: 'Ops hook', type: 'WEBHOOK', target: receiver.url });
      await breach(9.2);
      const row = await ctx.prisma.notification.findFirstOrThrow();
      await ctx.prisma.notification.update({ where: { id: row.id }, data: { attempts: ctx.config.notifications.maxAttempts - 1 } });
      receiver.statuses.push(500);
      await dispatcher.dispatchDue();
      expect(await ctx.prisma.notification.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        status: 'FAILED',
        attempts: ctx.config.notifications.maxAttempts,
      });
    });

    it('takes over a claim whose dispatcher died (expired lease), never a live one', async () => {
      await createChannel({ name: 'Ops hook', type: 'WEBHOOK', target: receiver.url });
      await breach(9.2);
      const row = await ctx.prisma.notification.findFirstOrThrow();
      await ctx.prisma.notification.update({
        where: { id: row.id },
        data: { status: 'SENDING', attempts: 1, lockedUntil: new Date(Date.now() + 30_000) },
      });
      expect(await dispatcher.dispatchDue()).toBe(0);
      await ctx.prisma.notification.update({ where: { id: row.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
      expect(await dispatcher.dispatchDue()).toBe(1);
      expect(await ctx.prisma.notification.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'SENT', attempts: 2 });
    });

    it('lets two dispatchers run at once without sending anything twice', async () => {
      await createChannel({ name: 'Hook A', type: 'WEBHOOK', target: receiver.url });
      await createChannel({ name: 'Hook B', type: 'WEBHOOK', target: receiver.url });
      await createChannel({ name: 'Hook C', type: 'WEBHOOK', target: receiver.url });
      await breach(9.2);
      const counts = await Promise.all([dispatcher.dispatchDue(1), dispatcher.dispatchDue(1), dispatcher.dispatchDue(1), dispatcher.dispatchDue(1)]);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(3);
      expect(receiver.requests).toHaveLength(3);
      expect(new Set(receiver.requests.map((r) => r.headers['x-pod-delivery'])).size).toBe(3);
    });
  });
});
