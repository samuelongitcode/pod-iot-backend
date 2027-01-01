-- Operations support: test devices, a log of server errors and worker heartbeats.

-- Devices created by the self-test (or marked as test by an admin). Excluded from the summary,
-- never notified, and removable in one click (DELETE /admin/test-data).
ALTER TABLE "devices" ADD COLUMN "is_test" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "devices_is_test_idx" ON "devices" ("is_test") WHERE "is_test";

-- Unexpected errors (HTTP 5xx and failed worker jobs), kept 30 days, shown on the System page.
CREATE TABLE "app_errors" (
    "id" BIGSERIAL NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "request_id" VARCHAR(100),
    "method" VARCHAR(10),
    "path" VARCHAR(300),
    "status" INTEGER,
    "message" VARCHAR(1000) NOT NULL,
    "stack" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "app_errors_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "app_errors_created_at_idx" ON "app_errors" ("created_at" DESC);

-- One row per worker job, updated after every run: proves the worker is alive and shows its last error.
CREATE TABLE "worker_heartbeats" (
    "job" VARCHAR(60) NOT NULL,
    "last_run_at" TIMESTAMPTZ(3) NOT NULL,
    "last_ok_at" TIMESTAMPTZ(3),
    "ok" BOOLEAN NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "last_error" VARCHAR(1000),
    "runs" BIGINT NOT NULL DEFAULT 0,
    "failures" BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT "worker_heartbeats_pkey" PRIMARY KEY ("job")
);
