import { generateDeviceKey, hmacHex, parseDeviceKey } from '../../src/common/utils/crypto';
import { computeStatus } from '../../src/devices/device-status';
import { parseEnvelope } from '../../src/telemetry/telemetry-envelope';
import { isBreached } from '../../src/alerts/rule-compare';

describe('device status rule', () => {
  const factors = { onlineFactor: 2, offlineFactor: 5 };
  const now = new Date('2026-12-23T12:00:00Z');
  const device = (secondsAgo: number | null, isActive = true) => ({
    isActive,
    reportingIntervalSec: 60,
    lastSeenAt: secondsAgo === null ? null : new Date(now.getTime() - secondsAgo * 1000),
  });

  it.each([
    [null, 'NEVER_SEEN'],
    [30, 'ONLINE'],
    [120, 'ONLINE'],
    [121, 'STALE'],
    [300, 'STALE'],
    [301, 'OFFLINE'],
  ])('last seen %s s ago -> %s', (ago, expected) => {
    expect(computeStatus(device(ago as number | null), factors, now)).toBe(expected);
  });

  it('disabled wins over everything', () => {
    expect(computeStatus(device(10, false), factors, now)).toBe('DISABLED');
  });
});

describe('device keys', () => {
  it('generates a parseable key whose hash verifies, and never stores the secret', () => {
    const key = generateDeviceKey('pepper-pepper-pepper-pepper-pepper-1');
    const parsed = parseDeviceKey(key.plaintext);
    expect(parsed?.prefix).toBe(key.prefix);
    expect(hmacHex(parsed!.secret, 'pepper-pepper-pepper-pepper-pepper-1')).toBe(key.hash);
    expect(key.hash).not.toContain(parsed!.secret);
  });

  it('rejects malformed keys', () => {
    expect(parseDeviceKey('pod_dk_123_abc')).toBeNull();
    expect(parseDeviceKey('Bearer xyz')).toBeNull();
  });
});

describe('telemetry envelope', () => {
  it('accepts a batch', () => {
    expect(parseEnvelope({ deviceId: 'X', readings: [{}, {}] }, 10).readings).toHaveLength(2);
  });

  it('wraps a single reading', () => {
    const e = parseEnvelope({ deviceId: 'X', parameter: 'ph', value: 7, unit: 'pH', recordedAt: 'x' }, 10);
    expect(e.readings).toEqual([{ parameter: 'ph', value: 7, unit: 'pH', recordedAt: 'x' }]);
  });

  it.each([[null], [[]], [{ readings: 'x' }], [{ readings: [] }], [{ foo: 1 }], [{ readings: [1, 2, 3] }]])(
    'rejects %j',
    (body) => {
      expect(() => parseEnvelope(body, 2)).toThrow();
    },
  );
});

describe('rule comparison', () => {
  it.each([
    [9, 'GT', 8.5, true],
    [8.5, 'GT', 8.5, false],
    [8.5, 'GTE', 8.5, true],
    [6, 'LT', 6.5, true],
    [6.5, 'LTE', 6.5, true],
  ] as const)('%s %s %s -> %s', (value, op, threshold, expected) => {
    expect(isBreached(value, op, threshold)).toBe(expected);
  });
});
