import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate limits per client. Devices are limited per API key (the public key prefix, never the secret),
 * so many devices behind one NAT/gateway IP do not starve each other; everything else per IP.
 * The in-memory store is per process: in production with several replicas use a shared store (Redis).
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: { headers?: Record<string, unknown>; ip?: string; ips?: string[] }): Promise<string> {
    const key = req.headers?.['x-device-key'];
    if (typeof key === 'string') {
      const prefix = key.split('_')[2];
      if (prefix) return Promise.resolve(`device:${prefix}`);
    }
    return Promise.resolve(`ip:${req.ip ?? 'unknown'}`);
  }
}
