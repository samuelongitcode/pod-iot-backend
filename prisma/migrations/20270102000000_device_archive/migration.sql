-- Device archive (soft delete): an archived device is hidden from lists and counts, its keys stop
-- working (is_active is set to false) and it is deleted permanently by an admin or after
-- ARCHIVE_RETENTION_DAYS. NULL = not archived.
ALTER TABLE "devices" ADD COLUMN "archived_at" TIMESTAMPTZ(3);
CREATE INDEX "devices_archived_at_idx" ON "devices" ("archived_at") WHERE "archived_at" IS NOT NULL;
