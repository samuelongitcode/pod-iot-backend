/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any --
   the self-test reads untyped HTTP responses on purpose and checks every field it uses at run time */
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { HeartbeatService } from './heartbeat.service';

export type StepResult = 'pass' | 'fail' | 'skip';

export interface SelfTestStep {
  name: string;
  result: StepResult;
  ms: number;
  detail: string;
}

export interface SelfTestReport {
  ok: boolean;
  deviceId: string;
  kept: boolean;
  startedAt: string;
  durationMs: number;
  passed: number;
  failed: number;
  skipped: number;
  steps: SelfTestStep[];
}

interface HttpResult {
  status: number;
  body: any;
  headers: Headers;
}

class StepFailed extends Error {}
class StepSkipped extends Error {}

/**
 * Runs the core flow against THIS running server over real HTTP (same guards, validation, rate limits
 * and database as any client), with the caller's own access token and a throw-away TEST device:
 * register -> duplicate -> wrong key -> telemetry (single, batch with bad readings, idempotent retry)
 * -> status -> readings + cursor -> threshold alert (needs the worker) -> summary -> no notifications
 * -> cleanup.
 * The test device is marked is_test, so it never notifies anyone and is left out of the summary.
 */
@Injectable()
export class SelfTestService {
  private readonly logger = new Logger(SelfTestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly heartbeat: HeartbeatService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async run(opts: { baseUrl: string; authorization: string; keep?: boolean; alertWaitMs?: number }): Promise<SelfTestReport> {
    const started = Date.now();
    const deviceId = `SELFTEST-${started.toString(36).toUpperCase()}`;
    const steps: SelfTestStep[] = [];
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      http(opts.baseUrl, method, path, body, { Authorization: opts.authorization, ...headers });
    const device = (path: string, key: string, body: unknown, headers: Record<string, string> = {}) =>
      http(opts.baseUrl, 'POST', `/api/v1/devices/${deviceId}${path}`, body, { 'X-Device-Key': key, ...headers });

    const step = async (name: string, fn: () => Promise<string>, critical = false): Promise<boolean> => {
      const t = Date.now();
      try {
        const detail = await fn();
        steps.push({ name, result: 'pass', ms: Date.now() - t, detail });
        return true;
      } catch (e) {
        const skipped = e instanceof StepSkipped;
        const detail = e instanceof Error ? e.message : String(e);
        steps.push({ name, result: skipped ? 'skip' : 'fail', ms: Date.now() - t, detail });
        if (critical && !skipped) throw new StepFailed(detail);
        return skipped;
      }
    };

    const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
    let apiKey = '';

    try {
      await step(
        'API and database are up',
        async () => {
          const r = await http(opts.baseUrl, 'GET', '/health/ready');
          expect(r, 200);
          return 'GET /health/ready -> 200, database up';
        },
        true,
      );

      await step(
        'Register a test device',
        async () => {
          const r = await call('POST', '/api/v1/devices', {
            deviceId,
            name: 'Self-test device',
            site: 'Self-test',
            location: 'Created by the self-test button',
            reportingIntervalSec: 60,
            metadata: { selfTest: true },
            isTest: true,
          });
          expect(r, 201);
          apiKey = r.body.apiKey;
          if (!/^pod_dk_/.test(apiKey ?? '')) throw new Error('no device API key in the response');
          return `POST /devices -> 201, ${deviceId} marked TEST, one-time key issued`;
        },
        true,
      );

      await step('Duplicate device id is refused', async () => {
        const r = await call('POST', '/api/v1/devices', { deviceId, name: 'Duplicate', site: 'Self-test', isTest: true });
        expect(r, 409);
        return 'same deviceId again -> 409 Conflict';
      });

      await step('Wrong device key is refused', async () => {
        const r = await device('/telemetry', 'pod_dk_wrongkey_0000000000000000000000', {
          parameter: 'ph',
          value: 7,
          unit: 'pH',
          recordedAt: at(200),
        });
        expect(r, 401);
        return 'bad X-Device-Key -> 401, nothing stored';
      });

      await step(
        'Telemetry: single reading accepted',
        async () => {
          const r = await device('/telemetry', apiKey, { parameter: 'ph', value: 7.2, unit: 'pH', recordedAt: at(180) });
          expect(r, 200);
          if (r.body.accepted !== 1) throw new Error(`accepted ${r.body.accepted}, expected 1`);
          return 'ph 7.2 -> 200, accepted 1';
        },
        true,
      );

      const batch = {
        readings: [
          { parameter: 'ph', value: 7.4, unit: 'pH', recordedAt: at(120) },
          { parameter: 'temperature', value: 80.6, unit: '°F', recordedAt: at(120) },
          { parameter: 'ph', value: 20, unit: 'pH', recordedAt: at(60) },
          { parameter: 'no_such_sensor', value: 1, unit: 'x', recordedAt: at(60) },
        ],
      };
      const idem = `selftest-${started}`;
      let firstBody = '';
      await step('Telemetry: batch, bad readings quarantined', async () => {
        const r = await device('/telemetry', apiKey, batch, { 'Idempotency-Key': idem });
        expect(r, 200);
        firstBody = canonical(r.body);
        if (r.body.accepted !== 2 || r.body.quarantined !== 2) {
          throw new Error(`got accepted ${r.body.accepted}, quarantined ${r.body.quarantined}; expected 2 and 2`);
        }
        return '4 readings -> 2 accepted (80.6 °F stored as °C), 2 quarantined (pH 20 out of range, unknown parameter)';
      });

      await step('Telemetry: retry with the same Idempotency-Key is not stored twice', async () => {
        const r = await device('/telemetry', apiKey, batch, { 'Idempotency-Key': idem });
        expect(r, 200);
        if (r.headers.get('idempotent-replayed') !== 'true') throw new Error('Idempotent-Replayed header missing');
        if (canonical(r.body) !== firstBody) throw new Error('replayed body differs from the first response');
        return 'same request again -> original response, header Idempotent-Replayed: true';
      });

      await step('Device shows ONLINE with latest values', async () => {
        const r = await call('GET', `/api/v1/devices/${deviceId}`);
        expect(r, 200);
        if (r.body.status !== 'ONLINE') throw new Error(`status ${r.body.status}, expected ONLINE`);
        const params = (r.body.latestReadings as { parameter: string }[]).map((x) => x.parameter).sort();
        if (params.join() !== 'ph,temperature') throw new Error(`latest values for ${params.join(', ')}`);
        const temp = (r.body.latestReadings as { parameter: string; value: number }[]).find((x) => x.parameter === 'temperature');
        if (!temp || Math.abs(temp.value - 27) > 0.01) throw new Error(`temperature ${temp?.value}, expected 27 (°C)`);
        return 'status ONLINE, latest ph and temperature (27 °C)';
      });

      await step('Readings history with cursor paging', async () => {
        const p1 = await call('GET', `/api/v1/devices/${deviceId}/readings?limit=2`);
        expect(p1, 200);
        if (p1.body.data.length !== 2 || !p1.body.page.nextCursor) throw new Error('page 1 should have 2 rows and a nextCursor');
        const p2 = await call('GET', `/api/v1/devices/${deviceId}/readings?limit=2&cursor=${encodeURIComponent(p1.body.page.nextCursor)}`);
        expect(p2, 200);
        if (p2.body.data.length !== 1 || p2.body.page.nextCursor) throw new Error(`page 2 has ${p2.body.data.length} rows, expected 1 and no cursor`);
        const q = await call('GET', `/api/v1/devices/${deviceId}/quarantine`);
        expect(q, 200);
        if (q.body.data.length !== 2) throw new Error(`quarantine has ${q.body.data.length} rows, expected 2`);
        return '3 readings over 2 pages (cursor), 2 quarantined readings with reasons';
      });

      await step('Threshold breach opens an alert (worker)', async () => {
        const rule = await call('POST', '/api/v1/alert-rules', {
          name: 'Self-test: pH above 8',
          parameter: 'ph',
          deviceId,
          operator: 'GT',
          threshold: 8,
          severity: 'WARNING',
        });
        expect(rule, 201);
        const r = await device('/telemetry', apiKey, { parameter: 'ph', value: 9.1, unit: 'pH', recordedAt: at(30) });
        expect(r, 200);

        const limit = Math.max(60, (this.config.alerts.evalIntervalMs / 1000) * 3);
        const since = await this.heartbeat.secondsSince('threshold-evaluator');
        if (since === null || since > limit) {
          throw new StepSkipped(
            `the worker is not running (last heartbeat ${since === null ? 'never' : Math.round(since) + ' s ago'}); ` +
              'alerts are created by the worker process - start it, then run the self-test again',
          );
        }
        const waitStart = Date.now();
        const deadline = waitStart + (opts.alertWaitMs ?? this.config.alerts.evalIntervalMs * 2 + 5000);
        while (Date.now() < deadline) {
          const a = await call('GET', `/api/v1/alerts?deviceId=${deviceId}&type=THRESHOLD`);
          expect(a, 200);
          const mine = (a.body.data as { message: string; status: string }[]).find((x) => x.status === 'OPEN');
          if (mine) return `ph 9.1 > 8 -> OPEN alert "${mine.message}" after ${Math.round((Date.now() - waitStart) / 1000)} s`;
          await sleep(1500);
        }
        throw new Error('no alert opened in time although the worker is running: check the System page errors');
      });

      await step('Test device is left out of the summary', async () => {
        const r = await call('GET', '/api/v1/dashboard/summary');
        expect(r, 200);
        if (!(r.body.testDevices >= 1)) throw new Error(`testDevices ${r.body.testDevices}, expected at least 1`);
        return `GET /dashboard/summary -> 200, real devices ${r.body.devices.total}, test devices ${r.body.testDevices}`;
      });

      await step('No notification is sent for a test device', async () => {
        const n = await this.prisma.notification.count({ where: { alert: { device: { deviceUid: deviceId } } } });
        if (n) throw new Error(`${n} notification(s) queued for the test device`);
        return 'outbox has 0 messages for this device';
      });
    } catch (e) {
      if (!(e instanceof StepFailed)) throw e;
      // a critical step failed: the remaining steps cannot run
    } finally {
      if (!opts.keep) {
        await step('Clean up the test device', async () => {
          const { count } = await this.prisma.device.deleteMany({ where: { deviceUid: deviceId, isTest: true } });
          return count ? `${deviceId} and its readings, rules and alerts deleted` : 'nothing to delete';
        });
      }
    }

    const count = (r: StepResult) => steps.filter((s) => s.result === r).length;
    const report: SelfTestReport = {
      ok: count('fail') === 0,
      deviceId,
      kept: !!opts.keep,
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      passed: count('pass'),
      failed: count('fail'),
      skipped: count('skip'),
      steps,
    };
    this.logger.log(
      { event: 'self_test', ok: report.ok, passed: report.passed, failed: report.failed, skipped: report.skipped },
      'Self-test finished',
    );
    return report;
  }
}

async function http(baseUrl: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<HttpResult> {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed, headers: res.headers };
}

function expect(r: HttpResult, status: number): void {
  if (r.status !== status) {
    const detail = typeof r.body === 'object' && r.body ? (r.body as { detail?: string }).detail : String(r.body ?? '').slice(0, 200);
    throw new Error(`HTTP ${r.status}, expected ${status}${detail ? ': ' + detail : ''}`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** JSON with sorted keys: the replayed response comes from a jsonb column, which does not keep key order. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  );
}
