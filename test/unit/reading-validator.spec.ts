import { Parameter } from '@prisma/client';
import { PARAMETERS } from '../../src/telemetry/parameter-catalog';
import { validateReading, ValidationRules } from '../../src/telemetry/reading-validator';

const parameters = new Map<string, Parameter>(
  PARAMETERS.map((p) => [p.name, { ...p, createdAt: new Date() }]),
);
const now = new Date('2026-12-23T12:00:00Z');
const rules: ValidationRules = { now, maxFutureSkewSeconds: 300, lateAfterSeconds: 3600, maxAgeDays: 7 };
const base = { parameter: 'ph', value: 7.2, unit: 'pH', recordedAt: '2026-12-23T11:59:00Z' };

function check(overrides: Record<string, unknown>) {
  return validateReading({ ...base, ...overrides }, parameters, rules);
}

describe('validateReading', () => {
  it('accepts a valid reading and normalises the parameter name', () => {
    const r = check({ parameter: '  PH ' });
    expect(r).toEqual({
      ok: true,
      reading: { parameter: 'ph', value: 7.2, unit: 'pH', recordedAt: new Date('2026-12-23T11:59:00Z'), isLate: false },
    });
  });

  it('converts units to the canonical unit', () => {
    const r = check({ parameter: 'temperature', value: 82.4, unit: '°F' });
    expect(r.ok && r.reading.value).toBe(28);
    expect(r.ok && r.reading.unit).toBe('°C');
  });

  it.each([
    [{ parameter: 'radiation' }, 'unsupported parameter'],
    [{ parameter: 42 }, 'parameter is required'],
    [{ value: '7.2' }, 'finite number'],
    [{ value: null }, 'finite number'],
    [{ unit: 'kelvin-ish' }, 'not accepted'],
    [{ unit: undefined }, 'unit is required'],
    [{ value: 15 }, 'outside plausible range'],
    [{ recordedAt: '2026-12-23 11:59:00' }, 'ISO 8601'],
    [{ recordedAt: '2026-12-23T11:59:00' }, 'ISO 8601'], // no timezone
    [{ recordedAt: '2026-02-30T10:00:00Z' }, 'not a valid date'],
    [{ recordedAt: '2026-12-23T24:30:00Z' }, 'not a valid date'],
    [{ recordedAt: '2026-12-23T12:10:00Z' }, 'in the future'],
    [{ recordedAt: '2026-12-10T12:00:00Z' }, 'older than 7 days'],
    [{ extra: true }, 'unexpected field'],
  ])('rejects %j (%s)', (overrides, reason) => {
    const r = check(overrides);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain(reason);
  });

  it('accepts small future clock skew', () => {
    expect(check({ recordedAt: '2026-12-23T12:04:00Z' }).ok).toBe(true);
  });

  it('flags readings older than the late threshold but accepts them', () => {
    const r = check({ recordedAt: '2026-12-22T12:00:00Z' });
    expect(r.ok && r.reading.isLate).toBe(true);
  });

  it('rejects non-object readings', () => {
    expect(validateReading('x', parameters, rules).ok).toBe(false);
    expect(validateReading([1], parameters, rules).ok).toBe(false);
  });
});
