-- CreateEnum
CREATE TYPE "ChannelType" AS ENUM ('WEBHOOK', 'EMAIL', 'SMS', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "NotificationEvent" AS ENUM ('OPENED', 'RESOLVED', 'TEST');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "notification_channels" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "type" "ChannelType" NOT NULL,
    "target" VARCHAR(500) NOT NULL,
    "min_severity" "AlertSeverity" NOT NULL DEFAULT 'WARNING',
    "notify_resolved" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_outbox" (
    "id" UUID NOT NULL,
    "alert_id" UUID,
    "channel_id" UUID NOT NULL,
    "event" "NotificationEvent" NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notification_outbox_status_created_at_idx" ON "notification_outbox"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notification_outbox_channel_id_idx" ON "notification_outbox"("channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_outbox_alert_id_channel_id_event_key" ON "notification_outbox"("alert_id", "channel_id", "event");

-- AddForeignKey
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "alerts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "notification_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------- hand-written (not expressible in Prisma) ----------

-- Dispatcher work queue: only rows that still need a delivery attempt are indexed.
CREATE INDEX "notification_outbox_due_idx" ON "notification_outbox"("next_attempt_at")
  WHERE status IN ('PENDING', 'SENDING');

ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_attempts_check" CHECK (attempts >= 0);
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_test_has_no_alert"
  CHECK ((event = 'TEST') = (alert_id IS NULL));
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_name_check" CHECK (length(trim(name)) > 0);
