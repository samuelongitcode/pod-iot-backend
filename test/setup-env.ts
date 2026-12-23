// Test environment: deterministic, fast, never the production database.
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'silent';
// 1 proxy hop: lets the rate-limit test act as its own client IP via X-Forwarded-For
process.env.TRUST_PROXY = '1';
// generous limits; the rate-limit test lowers them for itself
process.env.RATE_LIMIT_DEFAULT_PER_MIN = '100000';
process.env.RATE_LIMIT_LOGIN_PER_MIN = '100000';
process.env.RATE_LIMIT_TELEMETRY_PER_MIN = '100000';
process.env.ALERT_RESOLVE_AFTER_OK_READINGS = '2';
// test-only secrets when the runner did not provide any
if (!process.env.JWT_ACCESS_SECRET || /replace-with/.test(process.env.JWT_ACCESS_SECRET)) {
  process.env.JWT_ACCESS_SECRET = 'test-only-jwt-secret-0123456789abcdef0123456789abcdef';
}
if (!process.env.DEVICE_KEY_PEPPER || /replace-with/.test(process.env.DEVICE_KEY_PEPPER)) {
  process.env.DEVICE_KEY_PEPPER = 'test-only-device-pepper-0123456789abcdef0123456789ab';
}
if (!process.env.NOTIFY_SIGNING_KEY || /replace-with/.test(process.env.NOTIFY_SIGNING_KEY)) {
  process.env.NOTIFY_SIGNING_KEY = 'test-only-notify-signing-key-0123456789abcdef012345';
}
// webhook tests post to a receiver on 127.0.0.1 over http
process.env.NOTIFY_ALLOW_INSECURE_WEBHOOKS = 'true';
// no real providers in tests
delete process.env.SMTP_URL;
delete process.env.TWILIO_ACCOUNT_SID;
delete process.env.TWILIO_AUTH_TOKEN;
