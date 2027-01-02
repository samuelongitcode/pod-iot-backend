import { createTestApp, login, PASSWORD, registerDevice, resetDatabase, TestContext, USERS } from './helpers';

describe('Auth and devices (e2e)', () => {
  let ctx: TestContext;
  let admin: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  beforeEach(async () => {
    await resetDatabase(ctx);
    admin = await login(ctx, 'admin');
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('authentication', () => {
    it('logs in and returns access + refresh tokens', async () => {
      const res = await ctx.http.post('/api/v1/auth/login').send({ email: 'ADMIN@test.local', password: PASSWORD }).expect(200);
      expect(res.body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
      expect(res.body.accessToken).toBeDefined();
      expect(res.body.refreshToken).toBeDefined();
    });

    it('rejects a wrong password with the same message as an unknown email', async () => {
      const wrong = await ctx.http.post('/api/v1/auth/login').send({ email: USERS.admin.email, password: 'nope-nope-nope' }).expect(401);
      const unknown = await ctx.http.post('/api/v1/auth/login').send({ email: 'ghost@test.local', password: 'nope-nope-nope' }).expect(401);
      expect(wrong.body.detail).toBe(unknown.body.detail);
      expect(wrong.headers['content-type']).toContain('application/problem+json');
    });

    it('returns 401 without a token and with a forged token', async () => {
      await ctx.http.get('/api/v1/devices').expect(401);
      await ctx.http.get('/api/v1/devices').set('Authorization', 'Bearer abc.def.ghi').expect(401);
    });

    it('rotates refresh tokens and revokes the family when an old one is reused', async () => {
      const first = await ctx.http.post('/api/v1/auth/login').send({ email: USERS.viewer.email, password: PASSWORD }).expect(200);
      const second = await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(200);
      // replaying the rotated token = theft signal -> 401 and the newest token dies too
      await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(401);
      await ctx.http.post('/api/v1/auth/refresh').send({ refreshToken: second.body.refreshToken }).expect(401);
    });

    it('stores no plaintext passwords or refresh tokens', async () => {
      const res = await ctx.http.post('/api/v1/auth/login').send({ email: USERS.viewer.email, password: PASSWORD }).expect(200);
      const user = await ctx.prisma.user.findUniqueOrThrow({ where: { email: USERS.viewer.email } });
      expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
      const tokens = await ctx.prisma.refreshToken.findMany();
      expect(tokens.some((t) => t.tokenHash === res.body.refreshToken)).toBe(false);
    });

    it('rate limits login attempts per IP', async () => {
      const previous = process.env.RATE_LIMIT_LOGIN_PER_MIN;
      process.env.RATE_LIMIT_LOGIN_PER_MIN = '3';
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 5; i++) {
          const res = await ctx.http
            .post('/api/v1/auth/login')
            .set('X-Forwarded-For', '203.0.113.7') // this client only; other tests keep their own budget
            .send({ email: 'ghost@test.local', password: 'wrong-password' });
          statuses.push(res.status);
        }
        expect(statuses).toContain(429);
      } finally {
        process.env.RATE_LIMIT_LOGIN_PER_MIN = previous;
      }
    });
  });

  describe('operations dashboard', () => {
    it('serves the dashboard page and its script without exposing data', async () => {
      const page = await ctx.http.get('/admin/').expect(200);
      expect(page.text).toContain('POD IoT Operations');
      await ctx.http
        .get('/admin/app.js')
        .expect(200)
        .expect('Content-Type', /javascript/);
      await ctx.http.get('/api/v1/devices').expect(401); // the page itself holds no data: every call needs a token
    });
  });

  describe('device registration', () => {
    it('registers a device, returns the key once and stores only a hash', async () => {
      const res = await ctx.http
        .post('/api/v1/devices')
        .set('Authorization', `Bearer ${admin}`)
        .send({ deviceId: ' pod-loop-001 ', name: 'Loop 1', site: 'Lagos Plant A', metadata: { model: 'PX-200' } })
        .expect(201);
      expect(res.body.device).toMatchObject({ deviceId: 'POD-LOOP-001', reportingIntervalSec: 60 });
      expect(res.body.apiKey).toMatch(/^pod_dk_[0-9a-f]{12}_/);
      const key = await ctx.prisma.deviceKey.findFirstOrThrow();
      expect(key.keyHash).not.toContain(res.body.apiKey.split('_')[3]);

      const details = await ctx.http.get('/api/v1/devices/POD-LOOP-001').set('Authorization', `Bearer ${admin}`).expect(200);
      expect(JSON.stringify(details.body)).not.toContain(res.body.apiKey);
      expect(details.body.status).toBe('NEVER_SEEN');
    });

    it('rejects a duplicate identifier with 409', async () => {
      await registerDevice(ctx, admin, 'POD-LOOP-001');
      const res = await ctx.http
        .post('/api/v1/devices')
        .set('Authorization', `Bearer ${admin}`)
        .send({ deviceId: 'pod-loop-001', name: 'Again', site: 'X' })
        .expect(409);
      expect(res.body).toMatchObject({ status: 409, title: 'Conflict' });
    });

    it('validates input and rejects unknown fields with 422', async () => {
      const res = await ctx.http
        .post('/api/v1/devices')
        .set('Authorization', `Bearer ${admin}`)
        .send({ deviceId: 'bad id!', site: '', isAdmin: true })
        .expect(422);
      const fields = res.body.errors.map((e: { field: string }) => e.field);
      expect(fields).toEqual(expect.arrayContaining(['deviceId', 'name', 'site', 'isAdmin']));
    });

    it('forbids viewers and operators from registering devices (least privilege)', async () => {
      for (const who of ['viewer', 'operator'] as const) {
        const token = await login(ctx, who);
        await ctx.http
          .post('/api/v1/devices')
          .set('Authorization', `Bearer ${token}`)
          .send({ deviceId: 'POD-X-1', name: 'x', site: 'y' })
          .expect(403);
      }
    });

    it('lists devices with filters and pagination', async () => {
      await registerDevice(ctx, admin, 'POD-A-001', { site: 'Site A' });
      await registerDevice(ctx, admin, 'POD-A-002', { site: 'Site A' });
      await registerDevice(ctx, admin, 'POD-B-001', { site: 'Site B' });
      const viewer = await login(ctx, 'viewer');

      const page = await ctx.http.get('/api/v1/devices?limit=2&page=1').set('Authorization', `Bearer ${viewer}`).expect(200);
      expect(page.body.data).toHaveLength(2);
      expect(page.body.meta).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2, archiveRetentionDays: 30 });

      const siteA = await ctx.http.get('/api/v1/devices?site=Site%20A').set('Authorization', `Bearer ${viewer}`).expect(200);
      expect(siteA.body.data.map((d: { deviceId: string }) => d.deviceId)).toEqual(['POD-A-001', 'POD-A-002']);

      const never = await ctx.http.get('/api/v1/devices?status=never_seen').set('Authorization', `Bearer ${viewer}`).expect(200);
      expect(never.body.meta.total).toBe(3);
    });

    it('rotates a device key with a grace period for the old key', async () => {
      const oldKey = await registerDevice(ctx, admin, 'POD-LOOP-001');
      const res = await ctx.http.post('/api/v1/devices/POD-LOOP-001/keys/rotate').set('Authorization', `Bearer ${admin}`).expect(201);
      expect(res.body.apiKey).not.toBe(oldKey);
      const keys = await ctx.prisma.deviceKey.findMany({ orderBy: { createdAt: 'asc' } });
      expect(keys).toHaveLength(2);
      expect(keys[0].expiresAt).not.toBeNull();
      expect(keys[1].expiresAt).toBeNull();
    });

    it('returns 404 problem details for an unknown device', async () => {
      const res = await ctx.http.get('/api/v1/devices/NOPE-404').set('Authorization', `Bearer ${admin}`).expect(404);
      expect(res.body).toMatchObject({ status: 404, instance: '/api/v1/devices/NOPE-404' });
      expect(res.body.requestId).toBeDefined();
    });
  });
});
