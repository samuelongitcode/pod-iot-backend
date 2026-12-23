import * as argon2 from 'argon2';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Passwords are low-entropy secrets chosen by people -> argon2id (slow, memory-hard, salted).
 * Device keys and refresh tokens are 256-bit random values -> a fast keyed hash is enough
 * (brute force is impossible), and it keeps per-request verification cheap for high-volume telemetry.
 */

const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP minimum recommendation)
  timeCost: 2,
  parallelism: 1,
};

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacHex(value: string, pepper: string): string {
  return createHmac('sha256', pepper).update(value).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export const DEVICE_KEY_PREFIX = 'pod_dk';

export interface GeneratedDeviceKey {
  /** Full key, returned to the caller exactly once and never stored. */
  plaintext: string;
  /** Public lookup part (also used as the rate-limit identity). */
  prefix: string;
  /** HMAC-SHA256 of the secret part, keyed with the server pepper. */
  hash: string;
}

/** Device key format: pod_dk_<12 hex prefix>_<43 char base64url secret>. */
export function generateDeviceKey(pepper: string): GeneratedDeviceKey {
  const prefix = randomBytes(6).toString('hex');
  const secret = randomToken(32);
  return {
    plaintext: `${DEVICE_KEY_PREFIX}_${prefix}_${secret}`,
    prefix,
    hash: hmacHex(secret, pepper),
  };
}

/** Splits a presented key into prefix and secret; null when the format is wrong. */
export function parseDeviceKey(key: string): { prefix: string; secret: string } | null {
  const match = /^pod_dk_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/.exec(key);
  return match ? { prefix: match[1], secret: match[2] } : null;
}
