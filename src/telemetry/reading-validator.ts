import { Parameter } from '@prisma/client';
import { acceptedUnits, toCanonical } from './parameter-catalog';

/** Pure validation/normalisation of one reading - no I/O, unit-tested directly. */

export interface ValidationRules {
  now: Date;
  maxFutureSkewSeconds: number;
  lateAfterSeconds: number;
  maxAgeDays: number;
}

export interface NormalisedReading {
  parameter: string;
  value: number;
  unit: string;
  recordedAt: Date;
  isLate: boolean;
}

export type ReadingResult = { ok: true; reading: NormalisedReading } | { ok: false; reason: string };

const ALLOWED_FIELDS = new Set(['parameter', 'value', 'unit', 'recordedAt']);
// ISO 8601 date-time WITH an explicit timezone (Z or +hh:mm). Local times are ambiguous -> rejected.
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

export function validateReading(
  raw: unknown,
  parameters: Map<string, Parameter>,
  rules: ValidationRules,
): ReadingResult {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('reading must be an object');
  }
  const r = raw as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !ALLOWED_FIELDS.has(k));
  if (extra.length) return fail(`unexpected field(s): ${extra.slice(0, 3).join(', ')}`);

  // parameter
  if (typeof r.parameter !== 'string' || !r.parameter.trim()) return fail('parameter is required (string)');
  const name = r.parameter.trim().toLowerCase();
  const param = parameters.get(name);
  if (!param) return fail(`unsupported parameter "${truncate(r.parameter)}"`);

  // value
  if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return fail('value must be a finite number');

  // unit
  if (typeof r.unit !== 'string' || !r.unit.trim()) return fail('unit is required (string)');
  const value = toCanonical(param.canonicalUnit, r.unit, r.value);
  if (value === null) {
    return fail(`unit "${truncate(r.unit)}" not accepted for ${name} (use ${acceptedUnits(param.canonicalUnit).join(', ')})`);
  }
  if (value < param.minValue || value > param.maxValue) {
    return fail(`${name} ${value} ${param.canonicalUnit} outside plausible range ${param.minValue}..${param.maxValue}`);
  }

  // recordedAt
  if (typeof r.recordedAt !== 'string' || !ISO_WITH_ZONE.test(r.recordedAt)) {
    return fail('recordedAt must be an ISO 8601 timestamp with timezone, e.g. 2026-12-23T06:30:00Z');
  }
  const recordedAt = new Date(r.recordedAt);
  if (Number.isNaN(recordedAt.getTime()) || !isRealCalendarTime(r.recordedAt)) {
    return fail('recordedAt is not a valid date');
  }
  const nowMs = rules.now.getTime();
  if (recordedAt.getTime() > nowMs + rules.maxFutureSkewSeconds * 1000) {
    return fail(`recordedAt is more than ${rules.maxFutureSkewSeconds}s in the future (device clock?)`);
  }
  if (recordedAt.getTime() < nowMs - rules.maxAgeDays * 86_400_000) {
    return fail(`recordedAt is older than ${rules.maxAgeDays} days`);
  }

  return {
    ok: true,
    reading: {
      parameter: name,
      value,
      unit: param.canonicalUnit,
      recordedAt,
      isLate: recordedAt.getTime() < nowMs - rules.lateAfterSeconds * 1000,
    },
  };
}

/** JavaScript rolls impossible dates over (Feb 30 -> Mar 2); reject them instead. */
function isRealCalendarTime(iso: string): boolean {
  const [y, mo, d, h, mi, sec] = iso.match(/\d+/g)!.slice(0, 6).map(Number);
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth && h <= 23 && mi <= 59 && (sec ?? 0) <= 59;
}

function fail(reason: string): ReadingResult {
  return { ok: false, reason };
}

function truncate(value: string, max = 40): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}
