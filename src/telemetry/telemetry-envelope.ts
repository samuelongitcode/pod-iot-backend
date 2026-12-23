import { UnprocessableEntityException } from '@nestjs/common';

/**
 * Accepted request bodies:
 *   batch:  { "deviceId"?: "POD-LOOP-001", "readings": [ {reading}, ... ] }
 *   single: { "deviceId"?: "POD-LOOP-001", "parameter": ..., "value": ..., "unit": ..., "recordedAt": ... }
 * The envelope must be well-formed or the whole request is rejected (422). Individual readings are
 * validated one by one afterwards, so one bad reading does not lose the rest of the batch.
 */
export interface TelemetryEnvelope {
  deviceId?: string;
  readings: unknown[];
}

export function parseEnvelope(body: unknown, maxBatch: number): TelemetryEnvelope {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw invalid('body must be a JSON object');
  }
  const b = body as Record<string, unknown>;
  if (b.deviceId !== undefined && typeof b.deviceId !== 'string') throw invalid('deviceId must be a string');

  if ('readings' in b) {
    const extra = Object.keys(b).filter((k) => k !== 'readings' && k !== 'deviceId');
    if (extra.length) throw invalid(`unexpected field(s): ${extra.join(', ')}`);
    if (!Array.isArray(b.readings)) throw invalid('readings must be an array');
    if (b.readings.length === 0) throw invalid('readings must contain at least one reading');
    if (b.readings.length > maxBatch) throw invalid(`readings must contain at most ${maxBatch} readings`);
    return { deviceId: b.deviceId as string | undefined, readings: b.readings };
  }

  if ('parameter' in b) {
    const { deviceId, ...reading } = b;
    return { deviceId: deviceId as string | undefined, readings: [reading] };
  }

  throw invalid('body must contain "readings" (batch) or a single reading');
}

function invalid(detail: string) {
  return new UnprocessableEntityException({ message: 'Invalid telemetry envelope', errors: [{ field: 'body', messages: [detail] }] });
}
