/* eslint-disable no-console -- command-line script: prints a summary of what it created */
/**
 * Demo data: a realistic fleet with 24 hours of history, so the dashboard has something to explain.
 *
 *   node dist/database/demo-data.js             refuses if devices already exist
 *   node dist/database/demo-data.js --reset     first deletes devices, readings, alerts, notifications
 *   ... --print-keys                            also prints each device's API key (tab-separated, for the simulator)
 *   (docker: docker compose exec api node dist/database/demo-data.js --reset)
 *
 * Users, parameters and alert rules are kept (run the normal seed first). Alerts are NOT written by hand:
 * the history is inserted as unevaluated readings and the real alert evaluator and offline sweep process
 * it, so every alert on screen was produced by the same code as in production.
 *
 * Fleet (8 devices, 3 sites) and the stories it tells:
 *   POD-LOOP-001  online   dissolved oxygen dropped 3 h ago for 15 min -> CRITICAL alert, auto-resolved
 *   POD-LOOP-002  online   pH too high for the last 12 min -> WARNING alert OPEN, trigger count ~12
 *                          (interval 1 min: STALE after 2 min, OFFLINE after 5 min unless the simulator runs it)
 *   POD-ENV-003   online   room sensor, all normal
 *   POD-TANK-004  online   temperature high since 20 min -> CRITICAL alert ACKNOWLEDGED by the operator;
 *                          a connectivity gap 13 h ago -> readings that arrived late (isLate) + quarantined ones
 *   POD-TANK-005  STALE    last report 25 min ago (interval 10 min: stays STALE ~25 min after a run)
 *   POD-LOOP-006  OFFLINE  last report 2 h ago -> OFFLINE alert from the sweep
 *   POD-TANK-007  NEVER_SEEN  registered yesterday, no data yet
 *   POD-ENV-008   DISABLED  switched off by an admin 20 h ago (history kept)
 */
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { PrismaClient, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AlertEvaluatorService } from '../alerts/alert-evaluator.service';
import { AlertsCoreModule } from '../alerts/alerts-core.module';
import { OfflineMonitorService } from '../alerts/offline-monitor.service';
import { generateDeviceKey } from '../common/utils/crypto';
import { AppConfigModule } from '../config/config.module';
import { PrismaModule } from '../prisma/prisma.module';

const MIN = 60_000;
const HOUR = 60 * MIN;

interface Signal {
  parameter: string;
  unit: string;
  base: number;
  noise: number;
  lo: number;
  hi: number;
  daily?: number; // amplitude of a day/night swing (temperature)
}

const PROFILES: Record<string, Signal[]> = {
  water_loop: [
    { parameter: 'ph', unit: 'pH', base: 7.2, noise: 0.06, lo: 6.7, hi: 8.1 },
    { parameter: 'temperature', unit: '°C', base: 27, noise: 0.25, lo: 22, hi: 32, daily: 2 },
    { parameter: 'dissolved_oxygen', unit: 'mg/L', base: 7, noise: 0.15, lo: 5, hi: 9 },
    { parameter: 'turbidity', unit: 'NTU', base: 3, noise: 0.3, lo: 0.5, hi: 8 },
  ],
  storage_tank: [
    { parameter: 'ph', unit: 'pH', base: 7.4, noise: 0.04, lo: 6.8, hi: 8 },
    { parameter: 'temperature', unit: '°C', base: 25, noise: 0.2, lo: 20, hi: 30, daily: 1.5 },
    { parameter: 'pressure', unit: 'kPa', base: 150, noise: 1.5, lo: 120, hi: 180 },
    { parameter: 'battery_voltage', unit: 'V', base: 12.4, noise: 0.02, lo: 11.8, hi: 12.8 },
  ],
  environment: [
    { parameter: 'temperature', unit: '°C', base: 29, noise: 0.3, lo: 24, hi: 34, daily: 3 },
    { parameter: 'humidity', unit: '%', base: 60, noise: 1.2, lo: 40, hi: 85 },
    { parameter: 'battery_voltage', unit: 'V', base: 3.7, noise: 0.01, lo: 3.4, hi: 4.1 },
  ],
};

interface Episode {
  parameter: string;
  fromMinAgo: number;
  toMinAgo: number; // 0 = still going on
  value: (progress: number) => number;
}

interface DemoDevice {
  deviceUid: string;
  name: string;
  site: string;
  location: string;
  profile: keyof typeof PROFILES;
  interval: number;
  model: string;
  firmware: string;
  /** minutes ago of the last report; null = never reported */
  lastReportMinAgo: number | null;
  isActive?: boolean;
  createdDaysAgo?: number;
  episodes?: Episode[];
  /** readings recorded in this window arrived late (connectivity gap), in minutes ago */
  lateWindow?: { fromMinAgo: number; toMinAgo: number; arrivedMinAgo: number };
}

const FLEET: DemoDevice[] = [
  {
    deviceUid: 'POD-LOOP-001',
    name: 'Treatment loop 1',
    site: 'Lagos Plant A',
    location: 'Line 1 outlet',
    profile: 'water_loop',
    interval: 60,
    model: 'PX-200',
    firmware: '1.4.2',
    lastReportMinAgo: 0.2,
    episodes: [{ parameter: 'dissolved_oxygen', fromMinAgo: 185, toMinAgo: 170, value: (p) => 3.6 - Math.sin(p * Math.PI) * 0.9 }],
  },
  {
    deviceUid: 'POD-LOOP-002',
    name: 'Treatment loop 2',
    site: 'Lagos Plant A',
    location: 'Line 2 outlet',
    profile: 'water_loop',
    interval: 60,
    model: 'PX-200',
    firmware: '1.4.2',
    lastReportMinAgo: 0.4,
    episodes: [{ parameter: 'ph', fromMinAgo: 12, toMinAgo: 0, value: (p) => 8.7 + p * 0.5 }],
  },
  {
    deviceUid: 'POD-ENV-003',
    name: 'Control room sensor',
    site: 'Lagos Plant A',
    location: 'Control room',
    profile: 'environment',
    interval: 300,
    model: 'EN-10',
    firmware: '3.1.0',
    lastReportMinAgo: 1.5,
  },
  {
    deviceUid: 'POD-TANK-004',
    name: 'Storage tank 4',
    site: 'Abeokuta Depot',
    location: 'Tank 4',
    profile: 'storage_tank',
    interval: 600,
    model: 'TX-50',
    firmware: '2.0.1',
    lastReportMinAgo: 0.8,
    episodes: [{ parameter: 'temperature', fromMinAgo: 20, toMinAgo: 0, value: (p) => 35.8 + p * 1.6 }],
    lateWindow: { fromMinAgo: 13 * 60, toMinAgo: 12 * 60 - 10, arrivedMinAgo: 10 * 60 },
  },
  {
    deviceUid: 'POD-TANK-005',
    name: 'Storage tank 5',
    site: 'Abeokuta Depot',
    location: 'Tank 5',
    profile: 'storage_tank',
    interval: 600,
    model: 'TX-50',
    firmware: '2.0.1',
    lastReportMinAgo: 25,
  },
  {
    deviceUid: 'POD-LOOP-006',
    name: 'Treatment loop 6',
    site: 'Ibadan Station',
    location: 'Clarifier outlet',
    profile: 'water_loop',
    interval: 60,
    model: 'PX-200',
    firmware: '1.3.9',
    lastReportMinAgo: 120,
  },
  {
    deviceUid: 'POD-TANK-007',
    name: 'Storage tank 7',
    site: 'Ibadan Station',
    location: 'Reservoir',
    profile: 'storage_tank',
    interval: 300,
    model: 'TX-50',
    firmware: '2.0.1',
    lastReportMinAgo: null,
    createdDaysAgo: 1,
  },
  {
    deviceUid: 'POD-ENV-008',
    name: 'Pump house sensor',
    site: 'Ibadan Station',
    location: 'Pump house',
    profile: 'environment',
    interval: 300,
    model: 'EN-10',
    firmware: '3.0.4',
    lastReportMinAgo: 20 * 60,
    isActive: false,
  },
];

const HISTORY_HOURS = 24;

/** Small seeded random generator: the same data on every run. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value: number, unit: string): number {
  const digits = unit === 'kPa' || unit === '%' ? 1 : 2;
  return Number(value.toFixed(digits));
}

/** Report times: every 5 minutes in older history, the device's real interval in the last hour. */
function reportTimes(d: DemoDevice, now: number): number[] {
  if (d.lastReportMinAgo === null) return [];
  const last = now - d.lastReportMinAgo * MIN;
  const start = now - HISTORY_HOURS * HOUR;
  const times: number[] = [];
  for (let t = last; t >= start;) {
    times.push(t);
    t -= now - t < HOUR ? d.interval * 1000 : Math.max(d.interval * 1000, 5 * MIN);
  }
  return times.reverse();
}

function valueAt(sig: Signal, d: DemoDevice, t: number, now: number, random: () => number): number {
  const minAgo = (now - t) / MIN;
  for (const ep of d.episodes ?? []) {
    if (ep.parameter === sig.parameter && minAgo <= ep.fromMinAgo && minAgo >= ep.toMinAgo) {
      const progress = (ep.fromMinAgo - minAgo) / Math.max(1, ep.fromMinAgo - ep.toMinAgo);
      return round(ep.value(progress) + (random() - 0.5) * sig.noise, sig.unit);
    }
  }
  const hour = new Date(t).getUTCHours() + new Date(t).getUTCMinutes() / 60;
  const daily = sig.daily ? sig.daily * Math.sin(((hour - 9) / 24) * 2 * Math.PI) : 0; // warmest mid-afternoon (WAT)
  const noise = (random() + random() + random() - 1.5) * sig.noise * 2;
  return round(Math.min(sig.hi, Math.max(sig.lo, sig.base + daily + noise)), sig.unit);
}

@Module({ imports: [AppConfigModule, PrismaModule, AlertsCoreModule] })
class DemoModule {}

export interface DemoDeps {
  evaluator: Pick<AlertEvaluatorService, 'evaluatePending'>;
  offline: Pick<OfflineMonitorService, 'sweep'>;
}

/** Creates the demo fleet and its history, then lets the real evaluator and offline sweep produce the alerts. */
export async function createDemoData(
  prisma: PrismaClient,
  deps: DemoDeps,
  opts: { reset: boolean; pepper: string; log?: (line: string) => void },
): Promise<{ keys: string[] }> {
  const log = opts.log ?? (() => undefined);
  const { reset, pepper } = opts;
  const existing = await prisma.device.count();
  if (existing && !reset) {
    throw new Error(`${existing} devices already exist: run with --reset to replace all devices, readings and alerts`);
  }
  if ((await prisma.alertRule.count()) === 0) log('warning: no alert rules - run the seed first, or no threshold alerts will appear');
  if (reset) {
    await prisma.$transaction([
      prisma.$executeRawUnsafe(
        'TRUNCATE notification_outbox, notification_channels, alerts, readings, quarantined_readings, ingest_requests, device_keys',
      ),
      prisma.device.deleteMany(),
    ]);
    log('reset: devices, readings, alerts and notifications deleted');
  }

  const now = Date.now();
  const random = rng(20261224);
  const keys: string[] = [];
  let readingCount = 0;

  for (const d of FLEET) {
    const key = generateDeviceKey(pepper);
    const created = new Date(now - (d.createdDaysAgo ?? 7) * 24 * HOUR);
    const device = await prisma.device.create({
      data: {
        deviceUid: d.deviceUid,
        name: d.name,
        site: d.site,
        location: d.location,
        metadata: { model: d.model, firmware: d.firmware, serial: `${d.model}-${d.deviceUid.slice(-3)}${d.deviceUid.length}` },
        reportingIntervalSec: d.interval,
        isActive: d.isActive ?? true,
        createdAt: created,
        keys: { create: { prefix: key.prefix, keyHash: key.hash, createdAt: created } },
      },
    });
    keys.push([d.deviceUid, d.profile, d.interval, key.plaintext].join('\t'));

    // history in time order (ids ascend with time: the evaluator processes them like live traffic)
    const rows: Prisma.ReadingCreateManyInput[] = [];
    let lastReceived: Date | null = null;
    for (const t of reportTimes(d, now)) {
      const minAgo = (now - t) / MIN;
      const late = d.lateWindow && minAgo <= d.lateWindow.fromMinAgo && minAgo >= d.lateWindow.toMinAgo;
      const receivedAt = new Date(late ? now - d.lateWindow!.arrivedMinAgo * MIN : t + 800 + random() * 1500);
      const batchId = randomUUID();
      for (const sig of PROFILES[d.profile]) {
        rows.push({
          deviceId: device.id,
          parameter: sig.parameter,
          value: valueAt(sig, d, t, now, random),
          unit: sig.unit,
          recordedAt: new Date(t),
          receivedAt,
          isLate: Boolean(late),
          batchId,
        });
      }
      if (!lastReceived || receivedAt > lastReceived) lastReceived = receivedAt;
    }
    for (let i = 0; i < rows.length; i += 2000) await prisma.reading.createMany({ data: rows.slice(i, i + 2000) });
    readingCount += rows.length;
    await prisma.device.update({ where: { id: device.id }, data: { lastSeenAt: lastReceived } });

    if (d.lateWindow) {
      const at = new Date(now - d.lateWindow.arrivedMinAgo * MIN);
      const batchId = randomUUID();
      await prisma.quarantinedReading.createMany({
        data: [
          {
            deviceId: device.id,
            batchId,
            receivedAt: at,
            payload: { parameter: 'ph', value: 19.2, unit: 'pH', recordedAt: new Date(now - 12.5 * HOUR).toISOString() },
            reason: 'ph 19.2 pH outside plausible range 0..14',
          },
          {
            deviceId: device.id,
            batchId,
            receivedAt: at,
            payload: { parameter: 'temperature', value: 24.8, unit: '°C', recordedAt: new Date(now - 4 * HOUR).toISOString() },
            reason: 'recordedAt is more than 300s in the future (device clock?)',
          },
          {
            deviceId: device.id,
            batchId,
            receivedAt: at,
            payload: { parameter: 'chlorine', value: 0.8, unit: 'mg/L', recordedAt: new Date(now - 12.4 * HOUR).toISOString() },
            reason: 'unsupported parameter "chlorine"',
          },
        ],
      });
    }
  }
  log(`created ${FLEET.length} devices and ${readingCount} readings (${HISTORY_HOURS} h of history)`);

  // let the production code turn the history into alerts
  const started = Date.now();
  while ((await prisma.reading.count({ where: { evaluated: false } })) > 0) {
    if ((await deps.evaluator.evaluatePending(2000)) === 0) await new Promise((r) => setTimeout(r, 500)); // the live worker holds the lock
    if (Date.now() - started > 180_000) throw new Error('alert evaluation did not finish in 3 minutes');
  }
  await deps.offline.sweep();

  // the evaluator stamps "now" on resolutions and sweeps: move them to when they happened in the story
  await prisma.$executeRaw`
    UPDATE alerts a SET resolved_at = (
      SELECT r.recorded_at FROM readings r
      WHERE r.device_id = a.device_id AND r.parameter = a.parameter AND r.recorded_at > a.last_triggered_at
      ORDER BY r.recorded_at OFFSET 1 LIMIT 1)
    WHERE a.type = 'THRESHOLD' AND a.status = 'RESOLVED'`;
  await prisma.$executeRaw`
    UPDATE alerts a SET opened_at = d.last_seen_at + make_interval(secs => d.reporting_interval_sec * 5),
                        last_triggered_at = d.last_seen_at + make_interval(secs => d.reporting_interval_sec * 5)
    FROM devices d WHERE a.device_id = d.id AND a.type = 'OFFLINE' AND a.status = 'OPEN'`;
  const operator = await prisma.user.findFirst({ where: { role: 'OPERATOR' } });
  const tank = await prisma.device.findUniqueOrThrow({ where: { deviceUid: 'POD-TANK-004' } });
  await prisma.alert.updateMany({
    where: { deviceId: tank.id, status: 'OPEN', type: 'THRESHOLD' },
    data: { status: 'ACKNOWLEDGED', acknowledgedAt: new Date(now - 14 * MIN), acknowledgedBy: operator?.id },
  });

  const alerts = await prisma.alert.findMany({
    orderBy: { openedAt: 'asc' },
    select: { type: true, severity: true, status: true, message: true, triggerCount: true, device: { select: { deviceUid: true } } },
  });
  log(`alerts produced by the evaluator and the offline sweep: ${alerts.length}`);
  for (const a of alerts) {
    log(`  ${a.device.deviceUid}  ${a.type} ${a.severity} ${a.status}  x${a.triggerCount}  ${a.message}`);
  }
  log(`quarantined readings: ${await prisma.quarantinedReading.count()}, late readings: ${await prisma.reading.count({ where: { isLate: true } })}`);
  return { keys };
}

async function main(): Promise<void> {
  const reset = process.argv.includes('--reset');
  const printKeys = process.argv.includes('--print-keys');
  const pepper = process.env.DEVICE_KEY_PEPPER;
  if (!pepper) throw new Error('DEVICE_KEY_PEPPER is required');
  const app = await NestFactory.createApplicationContext(DemoModule, { logger: ['error', 'warn'] });
  const prisma = new PrismaClient();
  try {
    const { keys } = await createDemoData(
      prisma,
      { evaluator: app.get(AlertEvaluatorService), offline: app.get(OfflineMonitorService) },
      { reset, pepper, log: (line) => console.log(line) },
    );
    if (printKeys) {
      console.log('device keys (deviceId, profile, interval, key):');
      for (const line of keys) console.log(`DEMO_KEY\t${line}`);
    } else {
      console.log('device keys not printed (add --print-keys to connect the devices in the simulator)');
    }
  } finally {
    await prisma.$disconnect();
    await app.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('demo data failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
