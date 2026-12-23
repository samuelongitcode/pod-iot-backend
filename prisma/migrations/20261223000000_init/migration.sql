-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'OPERATOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "AlertType" AS ENUM ('THRESHOLD', 'OFFLINE');

-- CreateEnum
CREATE TYPE "AlertSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ComparisonOperator" AS ENUM ('GT', 'GTE', 'LT', 'LTE');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'VIEWER',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "replaced_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" UUID NOT NULL,
    "device_uid" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "site" VARCHAR(120) NOT NULL,
    "location" VARCHAR(200),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "reporting_interval_sec" INTEGER NOT NULL DEFAULT 60,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_seen_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_keys" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "prefix" VARCHAR(16) NOT NULL,
    "key_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parameters" (
    "name" VARCHAR(40) NOT NULL,
    "display_name" VARCHAR(80) NOT NULL,
    "canonical_unit" VARCHAR(16) NOT NULL,
    "min_value" DOUBLE PRECISION NOT NULL,
    "max_value" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "parameters_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "readings" (
    "id" BIGSERIAL NOT NULL,
    "device_id" UUID NOT NULL,
    "parameter" VARCHAR(40) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" VARCHAR(16) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "is_late" BOOLEAN NOT NULL DEFAULT false,
    "batch_id" UUID NOT NULL,
    "evaluated" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quarantined_readings" (
    "id" BIGSERIAL NOT NULL,
    "device_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quarantined_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingest_requests" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "status_code" INTEGER,
    "response_body" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingest_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_rules" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "parameter" VARCHAR(40) NOT NULL,
    "device_id" UUID,
    "operator" "ComparisonOperator" NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "severity" "AlertSeverity" NOT NULL DEFAULT 'WARNING',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "rule_id" UUID,
    "type" "AlertType" NOT NULL,
    "dedup_key" VARCHAR(80) NOT NULL,
    "parameter" VARCHAR(40),
    "severity" "AlertSeverity" NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'OPEN',
    "message" VARCHAR(300) NOT NULL,
    "trigger_value" DOUBLE PRECISION,
    "trigger_count" INTEGER NOT NULL DEFAULT 1,
    "ok_streak" INTEGER NOT NULL DEFAULT 0,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_triggered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledged_at" TIMESTAMPTZ(3),
    "acknowledged_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_reason" VARCHAR(120),

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE UNIQUE INDEX "devices_device_uid_key" ON "devices"("device_uid");

-- CreateIndex
CREATE INDEX "devices_site_idx" ON "devices"("site");

-- CreateIndex
CREATE INDEX "devices_last_seen_at_idx" ON "devices"("last_seen_at");

-- CreateIndex
CREATE UNIQUE INDEX "device_keys_prefix_key" ON "device_keys"("prefix");

-- CreateIndex
CREATE INDEX "device_keys_device_id_idx" ON "device_keys"("device_id");

-- CreateIndex
CREATE INDEX "readings_device_recorded_idx" ON "readings"("device_id", "recorded_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "readings_device_parameter_recorded_key" ON "readings"("device_id", "parameter", "recorded_at");

-- CreateIndex
CREATE INDEX "quarantined_readings_device_id_received_at_idx" ON "quarantined_readings"("device_id", "received_at" DESC);

-- CreateIndex
CREATE INDEX "ingest_requests_created_at_idx" ON "ingest_requests"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ingest_requests_device_id_idempotency_key_key" ON "ingest_requests"("device_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "alert_rules_parameter_is_active_idx" ON "alert_rules"("parameter", "is_active");

-- CreateIndex
CREATE INDEX "alerts_status_severity_opened_at_idx" ON "alerts"("status", "severity", "opened_at" DESC);

-- CreateIndex
CREATE INDEX "alerts_device_id_status_idx" ON "alerts"("device_id", "status");

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_keys" ADD CONSTRAINT "device_keys_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "readings" ADD CONSTRAINT "readings_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quarantined_readings" ADD CONSTRAINT "quarantined_readings_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingest_requests" ADD CONSTRAINT "ingest_requests_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "alert_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written constraints Prisma cannot express in schema.prisma
-- ---------------------------------------------------------------------------

-- At most one unresolved alert per device and dedup key: this is what stops duplicate alerts,
-- even with several workers running at once (INSERT ... ON CONFLICT DO NOTHING relies on it).
CREATE UNIQUE INDEX "alerts_one_unresolved_per_key"
  ON "alerts" ("device_id", "dedup_key")
  WHERE "status" IN ('OPEN', 'ACKNOWLEDGED');

-- Work queue for the alert worker: only readings not yet evaluated are indexed,
-- so the index stays tiny however large the readings table grows.
CREATE INDEX "readings_pending_evaluation_idx"
  ON "readings" ("id")
  WHERE "evaluated" = false;

-- Data integrity guards
ALTER TABLE "devices" ADD CONSTRAINT "devices_reporting_interval_check"
  CHECK ("reporting_interval_sec" BETWEEN 5 AND 86400);
ALTER TABLE "devices" ADD CONSTRAINT "devices_device_uid_format_check"
  CHECK ("device_uid" ~ '^[A-Z0-9][A-Z0-9_-]{2,63}$');
ALTER TABLE "parameters" ADD CONSTRAINT "parameters_range_check"
  CHECK ("min_value" < "max_value");
ALTER TABLE "readings" ADD CONSTRAINT "readings_value_finite_check"
  CHECK ("value" <> 'NaN'::double precision
     AND "value" <> 'Infinity'::double precision
     AND "value" <> '-Infinity'::double precision);
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase_check"
  CHECK ("email" = lower("email"));
