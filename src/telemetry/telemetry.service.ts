import { ConflictException, Inject, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuthDevice } from '../common/decorators/current-device.decorator';
import { sha256Hex } from '../common/utils/crypto';
import { APP_CONFIG, AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { ParametersService } from './parameters.service';
import { NormalisedReading, validateReading } from './reading-validator';
import { TelemetryEnvelope } from './telemetry-envelope';

export interface IngestResult {
  batchId: string;
  deviceId: string;
  receivedAt: string;
  received: number;
  accepted: number;
  duplicates: number;
  quarantined: number;
  late: number;
  rejected: { index: number; reason: string }[];
}

export interface IngestResponse {
  statusCode: number;
  body: IngestResult;
  replayed: boolean;
}

/**
 * Ingestion is SYNCHRONOUS: when the device gets 200, its readings are committed.
 * All writes of one request happen in ONE transaction (readings, quarantine, last_seen_at,
 * idempotency record) so a crash never leaves half a batch.
 *
 * Duplicates are handled at two levels:
 * 1. Idempotency-Key header (optional): same key + same body -> the stored response is replayed
 *    (Idempotent-Replayed: true); same key + different body -> 409.
 * 2. Natural key (device, parameter, recorded_at) unique in the database: a reading sent again
 *    (with or without an idempotency key) is skipped with ON CONFLICT DO NOTHING and counted as
 *    a duplicate. The first stored value wins. The device still gets 200 so it stops retrying.
 *
 * Alert evaluation is NOT done here: readings are stored with evaluated=false and the alert
 * worker picks them up. A failure in alerting can therefore never lose telemetry.
 */
@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly parameters: ParametersService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async ingest(device: AuthDevice, envelope: TelemetryEnvelope, idempotencyKey?: string): Promise<IngestResponse> {
    if (envelope.deviceId !== undefined && envelope.deviceId.trim().toUpperCase() !== device.deviceUid) {
      throw new UnprocessableEntityException('deviceId in the body does not match the device in the URL');
    }

    const requestHash = sha256Hex(JSON.stringify(envelope.readings));
    if (idempotencyKey) {
      const replay = await this.findReplay(device.id, idempotencyKey, requestHash);
      if (replay) return replay;
    }

    const now = new Date();
    const batchId = randomUUID();
    const { valid, invalid, inBatchDuplicates } = await this.validate(envelope.readings, now);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        let ingestId: string | undefined;
        if (idempotencyKey) {
          // Claims the key. A concurrent request with the same key blocks here until this
          // transaction ends, then fails with P2002 and is answered from the stored response.
          ingestId = (
            await tx.ingestRequest.create({ data: { deviceId: device.id, idempotencyKey, requestHash } })
          ).id;
        }

        const inserted = valid.length
          ? (
              await tx.reading.createMany({
                data: valid.map((r) => ({ ...r, deviceId: device.id, batchId, receivedAt: now })),
                skipDuplicates: true, // ON CONFLICT (device_id, parameter, recorded_at) DO NOTHING
              })
            ).count
          : 0;

        if (invalid.length) {
          await tx.quarantinedReading.createMany({
            data: invalid.map((q) => ({
              deviceId: device.id,
              batchId,
              payload: sanitisePayload(q.raw),
              reason: q.reason.slice(0, 200),
              receivedAt: now,
            })),
          });
        }

        // last_seen_at = server receive time; only moves forward.
        await tx.device.updateMany({
          where: { id: device.id, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: now } }] },
          data: { lastSeenAt: now },
        });
        await tx.deviceKey.update({ where: { id: device.keyId }, data: { lastUsedAt: now } });

        const body: IngestResult = {
          batchId,
          deviceId: device.deviceUid,
          receivedAt: now.toISOString(),
          received: envelope.readings.length,
          accepted: inserted,
          duplicates: valid.length - inserted + inBatchDuplicates,
          quarantined: invalid.length,
          late: valid.filter((r) => r.isLate).length,
          rejected: invalid.map(({ index, reason }) => ({ index, reason })),
        };

        if (ingestId) {
          await tx.ingestRequest.update({
            where: { id: ingestId },
            data: { statusCode: 200, responseBody: body as unknown as Prisma.InputJsonValue },
          });
        }
        return body;
      });

      this.logger.log(
        {
          event: 'telemetry_ingested',
          deviceId: device.deviceUid,
          batchId,
          received: result.received,
          accepted: result.accepted,
          duplicates: result.duplicates,
          quarantined: result.quarantined,
          late: result.late,
        },
        'Telemetry ingested',
      );
      return { statusCode: 200, body: result, replayed: false };
    } catch (err) {
      if (idempotencyKey && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const replay = await this.findReplay(device.id, idempotencyKey, requestHash);
        if (replay) return replay;
        throw new ConflictException('A request with this Idempotency-Key is still being processed; retry shortly');
      }
      throw err;
    }
  }

  private async findReplay(deviceId: string, idempotencyKey: string, requestHash: string): Promise<IngestResponse | null> {
    const existing = await this.prisma.ingestRequest.findUnique({
      where: { deviceId_idempotencyKey: { deviceId, idempotencyKey } },
    });
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw new ConflictException('Idempotency-Key was already used with a different request body');
    }
    if (existing.statusCode === null || existing.responseBody === null) return null;
    return { statusCode: existing.statusCode, body: existing.responseBody as unknown as IngestResult, replayed: true };
  }

  private async validate(readings: unknown[], now: Date) {
    const parameters = await this.parameters.all();
    const rules = {
      now,
      maxFutureSkewSeconds: this.config.telemetry.maxFutureSkewSeconds,
      lateAfterSeconds: this.config.telemetry.lateAfterSeconds,
      maxAgeDays: this.config.telemetry.maxAgeDays,
    };
    const valid: NormalisedReading[] = [];
    const invalid: { index: number; reason: string; raw: unknown }[] = [];
    const seen = new Set<string>();
    let inBatchDuplicates = 0;

    readings.forEach((raw, index) => {
      const result = validateReading(raw, parameters, rules);
      if (!result.ok) {
        invalid.push({ index, reason: result.reason, raw });
        return;
      }
      const key = `${result.reading.parameter}|${result.reading.recordedAt.getTime()}`;
      if (seen.has(key)) {
        inBatchDuplicates++; // same reading twice in one batch: keep the first
        return;
      }
      seen.add(key);
      valid.push(result.reading);
    });
    return { valid, invalid, inBatchDuplicates };
  }
}

/** Keeps quarantined payloads bounded (a hostile device cannot store megabytes per reading). */
function sanitisePayload(raw: unknown): Prisma.InputJsonValue {
  const json = JSON.stringify(raw ?? null) ?? 'null';
  if (json.length <= 2000) return JSON.parse(json) as Prisma.InputJsonValue;
  return { truncated: true, preview: json.slice(0, 2000) };
}
