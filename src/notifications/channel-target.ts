import { ChannelType } from '@prisma/client';
import { isIP } from 'node:net';

const EMAIL = /^[^\s@<>()",;:]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const E164 = /^\+[1-9]\d{6,14}$/;

function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const kind = isIP(h);
  if (kind === 4) {
    const [a, b] = h.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (kind === 6) return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:');
  return false;
}

/**
 * Checks and normalises a channel target. Returns an error text, or the normalised target.
 * Webhooks: https only and no private/loopback addresses (the API must not be usable to reach the
 * internal network), unless NOTIFY_ALLOW_INSECURE_WEBHOOKS=true (local development and tests).
 */
export function checkTarget(type: ChannelType, raw: string, allowInsecure: boolean): { target?: string; error?: string } {
  const value = raw.trim();
  switch (type) {
    case 'WEBHOOK': {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return { error: 'target must be a valid URL' };
      }
      if (url.username || url.password) return { error: 'webhook URL must not contain credentials' };
      if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) {
        return { error: 'webhook URL must use https' };
      }
      if (!allowInsecure && isPrivateHost(url.hostname)) {
        return { error: 'webhook URL must not point to a private or loopback address' };
      }
      return { target: url.toString() };
    }
    case 'EMAIL':
      return EMAIL.test(value) && value.length <= 254 ? { target: value.toLowerCase() } : { error: 'target must be an e-mail address' };
    case 'SMS':
    case 'WHATSAPP': {
      const phone = value.replace(/[\s-]/g, '');
      return E164.test(phone) ? { target: phone } : { error: 'target must be a phone number in E.164 format, e.g. +2348012345678' };
    }
  }
}
