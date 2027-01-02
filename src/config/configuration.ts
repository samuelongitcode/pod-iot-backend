/**
 * Typed application configuration, read once from the environment.
 * The app refuses to start when a required secret is missing or still a placeholder,
 * so a misconfigured deployment fails fast instead of running with weak secrets.
 */
export interface AppConfig {
  env: string;
  port: number;
  logLevel: string;
  trustProxy: number;
  corsOrigins: string[];
  databaseUrl: string;
  auth: {
    jwtAccessSecret: string;
    jwtAccessTtlSeconds: number;
    refreshTokenTtlDays: number;
    deviceKeyPepper: string;
    deviceKeyRotationGraceHours: number;
  };
  telemetry: {
    maxBatch: number;
    maxFutureSkewSeconds: number;
    lateAfterSeconds: number;
    maxAgeDays: number;
    idempotencyTtlHours: number;
  };
  status: {
    onlineFactor: number;
    offlineFactor: number;
  };
  devices: {
    /** Archived devices are deleted permanently this many days after archiving (0 = only by hand). */
    archiveRetentionDays: number;
  };
  alerts: {
    evalIntervalMs: number;
    offlineSweepIntervalMs: number;
    resolveAfterOkReadings: number;
  };
  notifications: {
    /** HMAC key from which every webhook channel's signing secret is derived. */
    signingKey: string;
    dispatchIntervalMs: number;
    maxAttempts: number;
    /** Allows http:// and private-network webhook URLs (tests and local development only). */
    allowInsecureWebhooks: boolean;
    smtpUrl?: string;
    smtpFrom?: string;
    twilio?: { accountSid: string; authToken: string; smsFrom?: string; whatsappFrom?: string };
  };
  rateLimit: {
    defaultPerMin: number;
    loginPerMin: number;
    telemetryPerMin: number;
  };
}

function int(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`Config ${name} must be an integer >= ${min}`);
  }
  return value;
}

function secret(name: string): string {
  const value = process.env[name] ?? '';
  if (value.length < 32 || /replace-with|change-me/i.test(value)) {
    throw new Error(`Config ${name} must be set to a random value of at least 32 characters`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function twilioConfig(): AppConfig['notifications']['twilio'] {
  const accountSid = optional('TWILIO_ACCOUNT_SID');
  const authToken = optional('TWILIO_AUTH_TOKEN');
  if (!accountSid || !authToken) return undefined;
  return { accountSid, authToken, smsFrom: optional('TWILIO_SMS_FROM'), whatsappFrom: optional('TWILIO_WHATSAPP_FROM') };
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Config ${name} is required`);
  return value;
}

export function loadConfig(): AppConfig {
  const onlineFactor = int('STATUS_ONLINE_FACTOR', 2, 1);
  const offlineFactor = int('STATUS_OFFLINE_FACTOR', 5, 1);
  if (offlineFactor <= onlineFactor) {
    throw new Error('STATUS_OFFLINE_FACTOR must be greater than STATUS_ONLINE_FACTOR');
  }
  return {
    env: process.env.NODE_ENV ?? 'development',
    port: int('PORT', 3000, 1),
    logLevel: process.env.LOG_LEVEL ?? 'info',
    trustProxy: int('TRUST_PROXY', 0),
    corsOrigins: (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    databaseUrl: required('DATABASE_URL'),
    auth: {
      jwtAccessSecret: secret('JWT_ACCESS_SECRET'),
      jwtAccessTtlSeconds: int('JWT_ACCESS_TTL_SECONDS', 900, 60),
      refreshTokenTtlDays: int('REFRESH_TOKEN_TTL_DAYS', 7, 1),
      deviceKeyPepper: secret('DEVICE_KEY_PEPPER'),
      deviceKeyRotationGraceHours: int('DEVICE_KEY_ROTATION_GRACE_HOURS', 24),
    },
    telemetry: {
      maxBatch: int('TELEMETRY_MAX_BATCH', 500, 1),
      maxFutureSkewSeconds: int('TELEMETRY_MAX_FUTURE_SKEW_SECONDS', 300),
      lateAfterSeconds: int('TELEMETRY_LATE_AFTER_SECONDS', 3600, 1),
      maxAgeDays: int('TELEMETRY_MAX_AGE_DAYS', 7, 1),
      idempotencyTtlHours: int('IDEMPOTENCY_TTL_HOURS', 24, 1),
    },
    status: { onlineFactor, offlineFactor },
    devices: { archiveRetentionDays: int('ARCHIVE_RETENTION_DAYS', 30) },
    alerts: {
      evalIntervalMs: int('ALERT_EVAL_INTERVAL_MS', 10000, 1000),
      offlineSweepIntervalMs: int('OFFLINE_SWEEP_INTERVAL_MS', 30000, 1000),
      resolveAfterOkReadings: int('ALERT_RESOLVE_AFTER_OK_READINGS', 2, 1),
    },
    notifications: {
      signingKey: secret('NOTIFY_SIGNING_KEY'),
      dispatchIntervalMs: int('NOTIFY_DISPATCH_INTERVAL_MS', 5000, 500),
      maxAttempts: int('NOTIFY_MAX_ATTEMPTS', 8, 1),
      allowInsecureWebhooks: process.env.NOTIFY_ALLOW_INSECURE_WEBHOOKS === 'true',
      smtpUrl: optional('SMTP_URL'),
      smtpFrom: optional('SMTP_FROM'),
      twilio: twilioConfig(),
    },
    rateLimit: {
      defaultPerMin: int('RATE_LIMIT_DEFAULT_PER_MIN', 120, 1),
      loginPerMin: int('RATE_LIMIT_LOGIN_PER_MIN', 5, 1),
      telemetryPerMin: int('RATE_LIMIT_TELEMETRY_PER_MIN', 60, 1),
    },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
