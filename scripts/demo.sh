#!/usr/bin/env bash
# End-to-end walkthrough of the API with curl (used for the demo video).
#   BASE_URL=http://localhost:8780 ADMIN_EMAIL=... ADMIN_PASSWORD=... ./scripts/demo.sh
# Requires: curl, jq. Creates a fresh demo device each run.
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8780}"
API="$BASE_URL/api/v1"
: "${ADMIN_EMAIL:?set ADMIN_EMAIL}"
: "${ADMIN_PASSWORD:?set ADMIN_PASSWORD}"
DEVICE="POD-DEMO-$(date +%H%M%S)"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
MIN_AGO() { date -u -d "-$1 minutes" +%Y-%m-%dT%H:%M:%SZ; }

step() { printf '\n\033[1;36m== %s ==\033[0m\n' "$*"; }
show() { printf '\033[2m$ %s\033[0m\n' "$*"; }

step "1. Health"
curl -s "$BASE_URL/health/ready" | jq .

step "2. Dashboard login (user authentication)"
TOKEN=$(curl -s -X POST "$API/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" | jq -r .accessToken)
echo "access token: ${TOKEN:0:20}... (15 min JWT)"
AUTH=(-H "Authorization: Bearer $TOKEN")

step "3. Unauthorized request -> 401 problem details"
curl -s "$API/devices" | jq .

step "4. Register device $DEVICE (admin) -> API key shown once"
REG=$(curl -s -X POST "$API/devices" "${AUTH[@]}" -H 'Content-Type: application/json' \
  -d "{\"deviceId\":\"$DEVICE\",\"name\":\"Demo loop\",\"site\":\"Lagos Plant A\",\"location\":\"Line 9\",\"metadata\":{\"model\":\"PX-200\"},\"reportingIntervalSec\":30}")
echo "$REG" | jq '.apiKey |= (.[0:20] + "...")'
KEY=$(echo "$REG" | jq -r .apiKey)

step "5. Same identifier again -> 409"
curl -s -X POST "$API/devices" "${AUTH[@]}" -H 'Content-Type: application/json' \
  -d "{\"deviceId\":\"$DEVICE\",\"name\":\"dup\",\"site\":\"x\"}" | jq .

step "6. Telemetry batch (device key, Idempotency-Key)"
BATCH="{\"deviceId\":\"$DEVICE\",\"readings\":[
  {\"parameter\":\"ph\",\"value\":7.2,\"unit\":\"pH\",\"recordedAt\":\"$(MIN_AGO 2)\"},
  {\"parameter\":\"temperature\",\"value\":28.4,\"unit\":\"°C\",\"recordedAt\":\"$(MIN_AGO 2)\"},
  {\"parameter\":\"ph\",\"value\":9.1,\"unit\":\"pH\",\"recordedAt\":\"$(MIN_AGO 1)\"},
  {\"parameter\":\"temperature\",\"value\":98.6,\"unit\":\"°F\",\"recordedAt\":\"$(MIN_AGO 1)\"}]}"
curl -s -X POST "$API/devices/$DEVICE/telemetry" -H "X-Device-Key: $KEY" -H 'Idempotency-Key: demo-batch-1' \
  -H 'Content-Type: application/json' -d "$BATCH" | jq .

step "7. Device retries the same batch (timeout) -> same answer, nothing stored twice"
curl -s -i -X POST "$API/devices/$DEVICE/telemetry" -H "X-Device-Key: $KEY" -H 'Idempotency-Key: demo-batch-1' \
  -H 'Content-Type: application/json' -d "$BATCH" | grep -iE '^(HTTP|idempotent-replayed)'
echo "--- same batch WITHOUT Idempotency-Key -> counted as duplicates"
curl -s -X POST "$API/devices/$DEVICE/telemetry" -H "X-Device-Key: $KEY" \
  -H 'Content-Type: application/json' -d "$BATCH" | jq '{accepted, duplicates}'

step "8. Invalid readings are quarantined, valid ones kept"
curl -s -X POST "$API/devices/$DEVICE/telemetry" -H "X-Device-Key: $KEY" -H 'Content-Type: application/json' -d "{
  \"readings\":[
   {\"parameter\":\"ph\",\"value\":7.0,\"unit\":\"pH\",\"recordedAt\":\"$NOW\"},
   {\"parameter\":\"radiation\",\"value\":1,\"unit\":\"Sv\",\"recordedAt\":\"$NOW\"},
   {\"parameter\":\"ph\",\"value\":\"7.1\",\"unit\":\"pH\",\"recordedAt\":\"$NOW\"},
   {\"parameter\":\"ph\",\"value\":7.1,\"unit\":\"pH\",\"recordedAt\":\"2030-01-01T00:00:00Z\"}]}" | jq .

step "9. Wrong key / key of another device"
curl -s -o /dev/null -w "no key -> %{http_code}\n" -X POST "$API/devices/$DEVICE/telemetry" -H 'Content-Type: application/json' -d "$BATCH"
curl -s -o /dev/null -w "key used for POD-LOOP-001 -> %{http_code}\n" -X POST "$API/devices/POD-LOOP-001/telemetry" \
  -H "X-Device-Key: $KEY" -H 'Content-Type: application/json' -d '{"readings":[{"parameter":"ph","value":7,"unit":"pH","recordedAt":"'"$NOW"'"}]}'

step "10. Device details and status"
curl -s "$API/devices/$DEVICE" "${AUTH[@]}" | jq '{deviceId, status, lastSeenAt, statusRule, openAlerts, latestReadings}'

step "11. Readings: pH, time range, newest first, cursor pagination"
curl -s "$API/devices/$DEVICE/readings?parameter=ph&from=$(MIN_AGO 60)&limit=2" "${AUTH[@]}" | jq .

step "12. Alert worker evaluates the pH 9.1 breach (runs every 10 s)"
sleep 12
curl -s "$API/alerts?deviceId=$DEVICE" "${AUTH[@]}" | jq '.data[] | {type, severity, status, message, triggerCount}'

step "13. Dashboard summary"
curl -s "$API/dashboard/summary" "${AUTH[@]}" | jq '{devices, alerts}'

step "14. Notification channels (which providers are configured) and the delivery log (outbox)"
curl -s "$API/notifications/channels" "${AUTH[@]}" | jq '{providers, channels: [.data[] | {name, type, minSeverity, isActive, counts}]}'
curl -s "$API/notifications?limit=5" "${AUTH[@]}" | jq '{total: .meta.total, latest: [.data[] | {event, status, attempts, channel: .channel.name, lastError}]}'
