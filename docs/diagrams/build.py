"""
Builds the documentation diagrams (SVG + PNG, 1600x900) used in the README, the walkthrough and the demo video.

    pip install resvg-py            # renderer, no system libraries needed
    python docs/diagrams/build.py [--fonts DIR] [--extra OUT_DIR]

--fonts: folder with DejaVuSans*.ttf (only needed on machines without system fonts)
--extra: also writes the title and closing cards (video only) into OUT_DIR
"""
import argparse
import os
from xml.sax.saxutils import escape

W, H = 1600, 900
NAVY, INK, MUTE, LINE = "#14202e", "#1f2937", "#5b6878", "#d6dde6"
BLUE, GREEN, AMBER, RED, PURPLE, TEAL = "#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0d9488"
TINT = {BLUE: "#eef4ff", GREEN: "#ecfdf3", AMBER: "#fff7e8", RED: "#fef2f2", PURPLE: "#f5f0ff", TEAL: "#ecfdfa", MUTE: "#f3f5f8", NAVY: "#e9edf3"}
FOOTER = "POD IoT Operations Platform  ·  github.com/samuelongitcode/pod-iot-backend"


def t(x, y, s, size=18, weight="normal", color=INK, anchor="start", mono=False, italic=False):
    fam = "DejaVu Sans Mono" if mono else "DejaVu Sans"
    style = ' font-style="italic"' if italic else ""
    return f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" font-weight="{weight}" fill="{color}" text-anchor="{anchor}" xml:space="preserve"{style}>{escape(s)}</text>'


def box(x, y, w, h, title=None, lines=(), color=BLUE, size=17, title_size=21, align="start", fill=None, dash=False, lh=None):
    fill = fill or TINT.get(color, "#ffffff")
    d = ' stroke-dasharray="8 6"' if dash else ""
    out = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" fill="{fill}" stroke="{color}" stroke-width="2.5"{d}/>']
    cy = y + 34
    if title:
        tx = x + w / 2 if align == "middle" else x + 18
        out.append(t(tx, cy, title, title_size, "bold", color, align))
        cy += 12 + title_size * 0.5
    lh = lh or size * 1.55
    for line in lines:
        cy += lh * (0.55 if line == "" else 1)
        if line == "":
            continue
        bullet = line.startswith("• ")
        tx = x + w / 2 if align == "middle" else x + 18
        mono = line.startswith("`")
        s = line.strip("`")
        out.append(t(tx, cy, s, size - (1 if mono else 0), "normal", INK if not bullet else INK, align, mono=mono))
    return "".join(out)


def arrow(x1, y1, x2, y2, label=None, color=MUTE, dash=False, lx=None, ly=None, size=15, both=False):
    d = ' stroke-dasharray="7 6"' if dash else ""
    mid = color.strip("#")
    start = f' marker-start="url(#s{mid})"' if both else ""
    out = f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="2.5"{d} marker-end="url(#a{mid})"{start}/>'
    if label:
        lx = (x1 + x2) / 2 if lx is None else lx
        ly = (y1 + y2) / 2 - 10 if ly is None else ly
        for i, part in enumerate(label.split("\n")):
            out += t(lx, ly + i * (size + 4), part, size, "normal", color, "middle")
    return out


def pill(x, y, s, color, size=15, w=None):
    w = w or len(s) * size * 0.62 + 24
    return f'<rect x="{x}" y="{y}" width="{w}" height="{size + 14}" rx="{(size + 14) / 2}" fill="{color}"/>' + t(x + w / 2, y + size + 2, s, size, "bold", "#ffffff", "middle")


def doc(title, subtitle, body, number=None):
    colors = [MUTE, BLUE, GREEN, AMBER, RED, PURPLE, TEAL, NAVY]
    markers = "".join(
        f'<marker id="a{c.strip("#")}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{c}"/></marker>'
        f'<marker id="s{c.strip("#")}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="{c}"/></marker>'
        for c in colors
    )
    num = t(W - 40, 68, number, 22, "bold", "#7f93ad", "end") if number else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"><defs>{markers}</defs>'
        f'<rect width="{W}" height="{H}" fill="#f7f9fc"/>'
        f'<rect width="{W}" height="104" fill="{NAVY}"/>'
        + t(40, 56, title, 36, "bold", "#ffffff")
        + t(40, 88, subtitle, 19, "normal", "#b8c6d8")
        + num
        + body
        + t(40, H - 18, FOOTER, 14, "normal", "#8a97a8")
        + "</svg>"
    )


# ---------------------------------------------------------------- diagrams


def architecture():
    b = ""
    b += box(40, 150, 270, 150, "Dashboard users", ["Browser: /admin, /docs", "Email + password", "→ JWT access token"], PURPLE)
    b += box(40, 330, 270, 150, "IoT devices", ["HTTPS POST telemetry", "X-Device-Key header", "single or batch (≤ 500)"], TEAL)
    b += box(40, 510, 270, 130, "Device simulator", ["Python / FastAPI", "plays the devices"], TEAL, dash=True)
    b += box(350, 150, 130, 490, None, [], MUTE)
    b += t(415, 370, "Cloudflare", 17, "bold", MUTE, "middle") + t(415, 395, "tunnel", 17, "bold", MUTE, "middle") + t(415, 425, "TLS", 15, "normal", MUTE, "middle")
    b += box(530, 140, 450, 300, "API  (NestJS, stateless)", [
        "• helmet, CORS, body limit 256 KB",
        "• rate limits: per IP / per device key",
        "• JWT guard + roles guard (users)",
        "• device-key guard (devices)",
        "• validation → 422, RFC 9457 errors",
        "• controllers → services → Prisma / SQL",
        "• telemetry: ONE transaction per request",
    ], BLUE)
    b += box(530, 480, 450, 250, "Worker  (same code, no HTTP)", [
        "• threshold evaluator       every 10 s",
        "• offline sweep               every 30 s",
        "• notification dispatcher  every 5 s",
        "• housekeeping                every 1 h",
        "",
        "safe with many workers:",
        "  advisory lock + FOR UPDATE SKIP LOCKED",
    ], AMBER)
    b += box(1040, 200, 270, 420, "PostgreSQL 16", [
        "devices, device_keys",
        "readings",
        "  evaluated=false = queue",
        "quarantined_readings",
        "ingest_requests",
        "  (idempotency)",
        "alerts",
        "  1 open per device + rule",
        "notification_outbox",
    ], GREEN, size=16)
    b += box(1360, 470, 210, 260, "Receivers", ["Webhook", "  (HMAC-signed)", "E-mail (SMTP)", "SMS (Twilio)", "WhatsApp (Twilio)"], RED, size=16)
    b += arrow(310, 225, 350, 225, color=PURPLE) + arrow(310, 405, 350, 405, color=TEAL) + arrow(310, 575, 350, 575, color=TEAL, dash=True)
    b += arrow(480, 290, 530, 290, color=MUTE)
    b += arrow(980, 290, 1040, 290, color=GREEN)
    b += arrow(980, 600, 1040, 560, color=GREEN, both=True)
    b += arrow(980, 700, 1360, 640, "retries + backoff", RED, lx=1170, ly=700, size=14)
    b += box(40, 760, 1530, 92, None, [], NAVY, fill="#ffffff")
    b += t(70, 798, "Docker Compose:", 18, "bold", NAVY) + t(250, 798, "db  ·  migrate (one-shot: migrations + seed)  ·  api  ·  worker  ·  simulator", 18)
    b += t(70, 832, "Stack:", 18, "bold", NAVY) + t(250, 832, "Node.js 22  ·  TypeScript  ·  NestJS 11  ·  PostgreSQL 16  ·  Prisma  ·  Jest + Supertest  ·  GitHub Actions", 18)
    return doc("Current architecture", "API and worker from one codebase, PostgreSQL as the single source of truth", b, "1")


def security():
    b = ""
    b += t(60, 150, "Dashboard users", 26, "bold", PURPLE)
    b += box(60, 170, 330, 190, "1. Login", ["email + password", "argon2id hash (19 MiB)", "5 attempts / min per IP", "same error for unknown user"], PURPLE)
    b += box(430, 170, 330, 190, "2. Tokens", ["access: JWT, 15 min", "refresh: random, SHA-256 stored", "rotates on every use", "reuse ⇒ whole family revoked"], PURPLE)
    b += arrow(390, 265, 430, 265, color=PURPLE)
    b += box(60, 390, 700, 120, "3. Roles (checked by the API, not the page)", ["ADMIN: devices, keys, rules, users, notifications", "OPERATOR: acknowledge / resolve alerts   ·   VIEWER: read only"], PURPLE)
    b += t(840, 150, "Devices", 26, "bold", TEAL)
    b += box(840, 170, 330, 190, "1. Registration (ADMIN)", ["key shown ONCE:", "`pod_dk_<prefix>_<secret>`", "stored: prefix +", "HMAC-SHA256(secret, pepper)"], TEAL)
    b += box(1210, 170, 330, 190, "2. Every request", ["X-Device-Key header", "constant-time compare", "60 requests / min per key", "key ≠ device in URL ⇒ 403"], TEAL)
    b += arrow(1170, 265, 1210, 265, color=TEAL)
    b += box(840, 390, 700, 120, "3. Key lifecycle", ["rotate: new key, old one valid 24 h (no downtime)", "revoke: rejected at once   ·   disabled device ⇒ 401"], TEAL)
    b += box(60, 550, 1480, 270, "Everywhere", [
        "• Unknown fields rejected (whitelist) → 422   ·   256 KB body limit   ·   helmet headers + Content-Security-Policy",
        "• Secrets only in the environment: the app refuses to start with a missing, short or placeholder secret",
        "• Logs (JSON, request id) redact Authorization, X-Device-Key and cookies; bodies are never logged",
        "• Errors: RFC 9457 problem details, never stack traces or SQL",
        "• Containers run as a non-root user; PostgreSQL is not published; API bound to 127.0.0.1 behind the TLS tunnel",
        "• CI: npm audit (high/critical fails) + Trivy image scan; the server holds the only credentials",
    ], NAVY, size=18)
    return doc("Security: two kinds of clients", "People log in with passwords; machines use per-device API keys", b, "2")


def telemetry():
    b = ""
    steps = [
        ("1  Device key", ["valid key for THIS device?", "no ⇒ 401 / 403"], TEAL),
        ("2  Rate limit", ["60 / min per device key", "over ⇒ 429"], TEAL),
        ("3  Envelope", ["single reading or", "{ readings: [≤ 500] }", "broken ⇒ 422 (whole request)"], BLUE),
        ("4  Idempotency-Key?", ["seen before ⇒ same answer", "(Idempotent-Replayed: true)", "same key, other body ⇒ 409"], PURPLE),
    ]
    x = 40
    for i, (title, lines, c) in enumerate(steps):
        b += box(x, 140, 350, 190, title, lines, c)
        if i < 3:
            b += arrow(x + 350, 235, x + 393, 235, color=MUTE)
        x += 393
    b += arrow(1355, 330, 1355, 380, color=MUTE)
    b += box(1180, 380, 380, 250, "5  Validate each reading", ["unit conversion (°F → °C …)", "plausible range per parameter", "time > 5 min ahead ⇒ quarantine", "older than 1 h ⇒ stored, isLate", "older than 7 days ⇒ quarantine"], AMBER)
    b += arrow(1180, 505, 1100, 505, color=MUTE)
    b += box(560, 380, 540, 250, "6  ONE database transaction", [
        "INSERT readings … ON CONFLICT DO NOTHING",
        "  (unique device + parameter + time)",
        "INSERT quarantined_readings (with reason)",
        "UPDATE devices.last_seen_at = server time",
        "INSERT ingest_requests (key + response)",
    ], GREEN)
    b += arrow(560, 505, 480, 505, color=MUTE)
    b += box(40, 380, 440, 250, "7  200 OK", ["`{ accepted: 3,`", "`  duplicates: 0,`", "`  quarantined: 1,`", "`  quarantine: [ reason… ] }`"], GREEN)
    b += box(40, 670, 740, 150, "Device retries 5 times after a timeout", ["with key: stored response replayed, nothing written again", "without key: unique index skips stored readings, 200 + duplicates: N", "⇒ the device stops retrying, every reading is stored once"], PURPLE, size=16)
    b += box(820, 670, 740, 150, "Alerting is NOT part of this request", ["readings are saved with evaluated = false", "the worker evaluates them seconds later", "⇒ ingestion stays fast and never fails because of alerting"], AMBER, size=16)
    return doc("Telemetry ingestion: one request", "Every step either answers with a clear error or leads to one atomic write", b, "3")


def status():
    b = ""
    x0, x1, x2, x3 = 120, 520, 1000, 1480
    y = 230
    b += t(x0, 180, "time since the device's last report  (example: reporting interval 60 s)", 19, "bold", NAVY)
    b += f'<rect x="{x0}" y="{y}" width="{x1 - x0}" height="70" fill="{GREEN}" rx="8"/>'
    b += f'<rect x="{x1}" y="{y}" width="{x2 - x1}" height="70" fill="{AMBER}"/>'
    b += f'<rect x="{x2}" y="{y}" width="{x3 - x2}" height="70" fill="{RED}" rx="8"/>'
    b += t((x0 + x1) / 2, y + 45, "ONLINE", 26, "bold", "#fff", "middle") + t((x1 + x2) / 2, y + 45, "STALE", 26, "bold", "#fff", "middle") + t((x2 + x3) / 2, y + 45, "OFFLINE", 26, "bold", "#fff", "middle")
    for x, a, bb in [(x0, "0", "last report"), (x1, "2 × interval", "120 s"), (x2, "5 × interval", "300 s")]:
        b += f'<line x1="{x}" y1="{y - 8}" x2="{x}" y2="{y + 85}" stroke="{NAVY}" stroke-width="2"/>' + t(x, y + 112, a, 18, "bold", NAVY, "middle") + t(x, y + 136, bb, 16, "normal", MUTE, "middle")
    b += box(120, 420, 420, 200, "Other states", ["NEVER_SEEN: registered, no data yet", "DISABLED: switched off by an admin", "", "both are never alerted"], MUTE)
    b += box(590, 420, 450, 200, "Offline alert (sweep every 30 s)", ["opens once at > 5 × interval", "resolves when back within 2 × interval", "  (hysteresis: no flapping)", "one per device: INSERT … ON CONFLICT"], RED)
    b += box(1090, 420, 390, 200, "Why server time", ["last_seen = when the API", "received the request,", "not the device's clock:", "a wrong clock cannot fake it"], BLUE)
    b += box(120, 660, 1360, 150, "Same rule in two places", ["TypeScript for one device (details page)  ·  SQL for lists, filters and dashboard counts (one query, any number of devices)", "interval per device: 5 s … 24 h   ·   factors configurable (STATUS_ONLINE_FACTOR = 2, STATUS_OFFLINE_FACTOR = 5)"], NAVY, size=17)
    return doc("Device status and offline detection", "Derived from the last report and each device's own reporting interval", b, "4")


def alerts():
    b = ""
    b += pill(70, 230, "breach reading", MUTE, 17)
    b += arrow(250, 245, 330, 245, color=MUTE)
    b += box(330, 180, 260, 130, "OPEN", ["new alert, notification queued"], RED, align="middle", size=15, title_size=28)
    b += arrow(590, 245, 720, 245, "operator\nacknowledges", AMBER, ly=205)
    b += box(720, 180, 300, 130, "ACKNOWLEDGED", ["someone is on it"], AMBER, align="middle", size=15, title_size=26)
    b += arrow(1020, 245, 1150, 245, "operator\nresolves", GREEN, ly=205)
    b += box(1150, 180, 300, 130, "RESOLVED", ["notification queued"], GREEN, align="middle", size=15, title_size=28)
    b += f'<path d="M460,310 C460,400 1300,400 1300,310" fill="none" stroke="{GREEN}" stroke-width="2.5" stroke-dasharray="7 6" marker-end="url(#a{GREEN.strip("#")})"/>'
    b += t(880, 395, "auto-resolve after 2 consecutive in-range readings (hysteresis)", 17, "normal", GREEN, "middle")
    b += box(60, 450, 470, 220, "No duplicates", ["one unresolved alert per (device, rule)", "  = partial UNIQUE index in PostgreSQL", "repeat breach ⇒ trigger_count + 1", "  (one alert saying \"12 times\")"], RED, size=17)
    b += box(565, 450, 470, 220, "No lost alerts", ["readings table = work queue", "  (evaluated = false, partial index)", "alert + evaluated = true in ONE", "  transaction: crash ⇒ retried"], BLUE, size=17)
    b += box(1070, 450, 470, 220, "Correct alerts", ["late readings (> 1 h) never open", "  or resolve: they describe the past", "rules: global or per device", "  GT / GTE / LT / LTE + severity"], AMBER, size=17)
    b += box(60, 690, 1480, 130, "Several workers at once", ["advisory lock (one evaluator at a time) + FOR UPDATE SKIP LOCKED  ·  offline sweep: INSERT … ON CONFLICT DO NOTHING", "each job skips a tick if its previous run is still going"], NAVY, size=17)
    return doc("Alert lifecycle", "Threshold and offline alerts: one per problem, never lost, no flapping", b, "5")


def outbox():
    b = ""
    b += f'<rect x="40" y="140" width="600" height="420" rx="16" fill="#ffffff" stroke="{GREEN}" stroke-width="3"/>'
    b += t(60, 178, "Worker: ONE transaction", 23, "bold", GREEN)
    b += box(70, 200, 540, 80, None, [], BLUE) + t(90, 248, "1  create / update / resolve the alert", 19)
    b += box(70, 300, 540, 100, None, [], PURPLE) + t(90, 340, "2  INSERT notification_outbox rows", 19) + t(90, 370, "    one per channel ≥ its min severity", 16, color=MUTE)
    b += box(70, 420, 540, 80, None, [], AMBER) + t(90, 468, "3  mark the readings evaluated (threshold alerts)", 19)
    b += t(340, 540, "COMMIT: all three, or none", 19, "bold", GREEN, "middle")
    b += arrow(640, 350, 720, 350, color=MUTE)
    b += box(720, 140, 400, 160, "Dispatcher: claim", ["PENDING → SENDING", "lease 60 s, attempts + 1", "FOR UPDATE SKIP LOCKED"], BLUE, size=17)
    b += arrow(920, 300, 920, 340, color=MUTE)
    b += box(720, 340, 400, 220, "Send (outside any transaction)", ["Webhook: HTTPS POST, HMAC", "E-mail: SMTP", "SMS / WhatsApp: Twilio", "timeout 10 s, no redirects"], PURPLE, size=17)
    b += arrow(1120, 400, 1180, 190, color=GREEN) + arrow(1120, 450, 1180, 380, color=AMBER) + arrow(1120, 510, 1180, 570, color=RED)
    b += box(1180, 140, 380, 110, "2xx ⇒ SENT", ["sent_at recorded"], GREEN, size=17)
    b += box(1180, 300, 380, 170, "5xx / timeout / 429", ["⇒ PENDING again, retry in", "30 s, 1 m, 2 m, 4 m … max 1 h", "8 attempts ⇒ FAILED"], AMBER, size=17)
    b += box(1180, 510, 380, 120, "other 4xx ⇒ FAILED", ["at once (bad URL / address)", "admin can press Retry"], RED, size=17)
    b += box(40, 600, 700, 220, "Why an outbox", ["alert without its notification: impossible", "notification for a rolled-back alert: impossible", "slow or down receiver never blocks alert creation", "dispatcher crash mid-send ⇒ lease expires,", "  another worker takes the message over"], GREEN, size=17)
    b += box(780, 670, 780, 150, "Webhook request", ["`X-POD-Delivery: <outbox id>   (same on retries: drop duplicates)`", "`X-POD-Timestamp: 1798020000`", "`X-POD-Signature: sha256=HMAC(secret, timestamp + \".\" + body)`"], NAVY, size=16)
    return doc("Alert notifications: transactional outbox", "The alert and its notifications commit together; delivery happens afterwards, with retries", b, "6")


def tests():
    b = ""
    b += f'<rect x="40" y="140" width="420" height="300" rx="16" fill="{NAVY}"/>'
    b += t(250, 260, "99", 120, "bold", "#ffffff", "middle") + t(250, 320, "automated tests", 26, "bold", "#b8c6d8", "middle")
    b += t(250, 370, "54 end-to-end  ·  45 unit", 20, "normal", "#b8c6d8", "middle") + t(250, 405, "all passing in CI", 18, "normal", "#86efac", "middle")
    b += box(500, 140, 520, 300, "End-to-end (real PostgreSQL)", ["the real app: same guards, pipes, filters", "auth & devices   14", "telemetry   16", "readings & alerts   11", "notifications   11", "demo data   2"], BLUE)
    b += box(1060, 140, 500, 300, "Unit (pure logic, no I/O)", ["reading validator: units, ranges,", "  timestamps, real calendar dates", "status rule, rule comparison,", "  key format, backoff, targets"], PURPLE)
    b += box(40, 480, 1520, 340, "What is proven", [
        "✓ login, refresh rotation, reuse detection, 401 / 403 paths, role checks, rate limiting",
        "✓ device registration, duplicate ids, key rotation grace period, revocation, key used for another device",
        "✓ duplicate telemetry: 5 sequential retries, 5 concurrent retries, same key with another body (409)",
        "✓ quarantine, unit conversion, late and future timestamps, batch limits, malformed JSON",
        "✓ cursor pagination without gaps or repeats, time ranges",
        "✓ one alert per problem, hysteresis, late readings ignored, recovery after an alerting failure",
        "✓ offline alerts (never for never-seen devices), dashboard counts",
        "✓ outbox: rollback with the alert, HMAC signature, retry + backoff, max attempts, lease takeover, 2 dispatchers",
    ], GREEN, size=18)
    return doc("Automated tests", "Run on every push; behaviour that depends on the database is tested against PostgreSQL", b, "7")


def cicd():
    b = ""
    b += pill(40, 160, "git push", NAVY, 20, 150)
    b += arrow(190, 177, 250, 177, color=MUTE)
    b += f'<rect x="250" y="130" width="720" height="560" rx="16" fill="#ffffff" stroke="{BLUE}" stroke-width="3"/>'
    b += t(275, 168, "GitHub Actions (CI)", 24, "bold", BLUE)
    b += box(275, 190, 670, 250, "API job", ["Prettier format check  ·  ESLint (type-aware)", "TypeScript type check", "npm audit: high / critical in production deps ⇒ fail", "migrations on a PostgreSQL 16 service", "99 tests  ·  build"], BLUE, size=17)
    b += box(275, 460, 320, 100, "Simulator job", ["pytest"], TEAL, size=17)
    b += box(625, 460, 320, 210, "Images job", ["docker build API +", "  simulator", "Trivy scan (pinned)", "fixable CRITICAL", "  ⇒ fail"], RED, size=17)
    b += pill(275, 620, "✓ all green", GREEN, 20, 200)
    b += f'<rect x="1030" y="130" width="530" height="560" rx="16" fill="#ffffff" stroke="{GREEN}" stroke-width="3"/>'
    b += t(1055, 168, "Server: pull-based CD (every 2 min)", 22, "bold", GREEN)
    flow = [("git fetch: new commit on main?", MUTE), ("CI succeeded for THIS commit?", BLUE), ("checkout + docker compose up --build", PURPLE), ("migrations run first (one-shot)", PURPLE), ("/health/ready OK?", GREEN)]
    y = 195
    for i, (s, c) in enumerate(flow):
        b += box(1055, y, 480, 62, None, [], c) + t(1075, y + 39, s, 18)
        if i < len(flow) - 1:
            b += arrow(1295, y + 62, 1295, y + 82, color=MUTE)
        y += 82
    b += t(1055, 640, "yes ⇒ deployed      no ⇒ roll back to the previous", 17, "bold", GREEN)
    b += t(1055, 664, "commit and never retry the bad one", 17, "bold", GREEN)
    b += arrow(970, 410, 1030, 410, "reads CI\nresult", MUTE, lx=1000, ly=370, size=13)
    b += box(40, 720, 1520, 100, "No server credentials in GitHub", ["the server only READS from GitHub (public API + git fetch); a leaked GitHub secret cannot reach the server  ·  log: journalctl -u pod-iot-deploy"], NAVY, size=17)
    return doc("CI/CD pipeline", "Every push is checked; the server deploys only what passed, and rolls back on failure", b, "8")


def datamodel():
    b = ""

    def ent(x, y, name, cols, c, w=330):
        h = 50 + len(cols) * 25
        s = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="10" fill="#ffffff" stroke="{c}" stroke-width="2.5"/>'
        s += f'<rect x="{x}" y="{y}" width="{w}" height="38" rx="10" fill="{c}"/><rect x="{x}" y="{y + 26}" width="{w}" height="12" fill="{c}"/>'
        s += t(x + 14, y + 26, name, 18, "bold", "#ffffff")
        for i, col in enumerate(cols):
            s += t(x + 14, y + 62 + i * 25, col, 14, "normal", INK, mono=True)
        return s

    lines = [
        "M205,255 L205,300",  # users - refresh_tokens
        "M600,330 L600,390",  # devices - device_keys
        "M780,200 L830,200",  # devices - readings
        "M1170,200 L1220,200",  # readings - parameters
        "M780,300 L805,300 L805,590 L1220,575",  # devices - alerts
        "M805,370 L830,370",  # devices - quarantined
        "M805,510 L830,510",  # devices - ingest_requests
        "M1390,395 L1390,440",  # alert_rules - alerts
        "M780,660 L830,700",  # channels - outbox
        "M1390,590 L1390,705 L1230,705",  # alerts - outbox
    ]
    for d in lines:
        b += f'<path d="{d}" fill="none" stroke="#9aa6b5" stroke-width="2.5"/>'
    b += ent(40, 130, "users", ["email UNIQUE (lower-case)", "password_hash (argon2id)", "role ADMIN|OPERATOR|VIEWER"], PURPLE)
    b += ent(40, 300, "refresh_tokens", ["token_hash (sha-256) UNIQUE", "family_id, replaced_by", "expires_at, revoked_at"], PURPLE)
    b += ent(420, 130, "devices", ["device_uid UNIQUE", "name, site, location", "metadata JSON (≤ 4 KB)", "reporting_interval_sec 5..86400", "last_seen_at (server time)", "is_active"], TEAL, 360)
    b += ent(420, 390, "device_keys", ["prefix UNIQUE", "key_hash = HMAC(secret)", "expires_at, revoked_at"], TEAL, 360)
    b += ent(830, 130, "readings", ["device_id, parameter, value", "recorded_at, received_at", "is_late, evaluated", "UNIQUE(device, parameter,", "       recorded_at)"], GREEN, 340)
    b += ent(830, 330, "quarantined_readings", ["raw payload JSON", "reason"], GREEN, 340)
    b += ent(830, 460, "ingest_requests", ["UNIQUE(device, idem_key)", "request_hash, response"], GREEN, 340)
    b += ent(1220, 130, "parameters", ["name, canonical unit", "plausible min / max"], MUTE, 340)
    b += ent(1220, 270, "alert_rules", ["parameter, operator,", "threshold, severity", "device_id NULL = all"], AMBER, 340)
    b += ent(1220, 440, "alerts", ["type, severity, status", "dedup_key, trigger_count", "UNIQUE(device, dedup_key)", "  WHERE status unresolved"], RED, 340)
    b += ent(420, 600, "notification_channels", ["type WEBHOOK|EMAIL|SMS|WHATSAPP", "target, min_severity"], PURPLE, 360)
    b += ent(830, 640, "notification_outbox", ["UNIQUE(alert, channel, event)", "status, attempts, next_attempt_at", "locked_until (lease), payload"], RED, 400)
    b += box(40, 470, 330, 200, "Also enforced", ["CHECK: device id format,", "  interval 5 s … 24 h,", "  finite values, min < max,", "  lower-case e-mail", "partial indexes: work queues"], NAVY, size=15, title_size=19)
    return doc("Data model (PostgreSQL)", "Integrity in the database itself: foreign keys, unique keys, partial indexes, CHECK constraints", b, "9")


def production():
    b = ""
    b += box(40, 150, 250, 180, "Devices", ["HTTPS today", "+ MQTT broker for", "  constrained devices", "+ X.509 certs (mTLS)"], TEAL, size=16)
    b += box(40, 360, 250, 130, "Users", ["company SSO (OIDC)", "MFA for admins"], PURPLE, size=16)
    b += box(340, 150, 230, 340, "Edge", ["WAF / DDoS", "TLS", "load balancer", "rate limits", "  (Redis)"], MUTE, size=16)
    b += box(620, 140, 330, 170, "API  × N replicas", ["stateless, autoscaling", "rolling deploys", "  (zero downtime)"], BLUE, size=16)
    b += box(620, 340, 330, 160, "Stream (at high volume)", ["Kafka / Redpanda / SQS", "absorbs bursts, replay", "  ingestion ⇢ consumers"], AMBER, size=16, dash=True)
    b += box(620, 530, 330, 170, "Workers × N", ["batch writer (COPY)", "alert evaluator", "notification dispatcher"], AMBER, size=16)
    b += box(1010, 140, 300, 250, "PostgreSQL", ["managed, + TimescaleDB:", "  time partitions,", "  compression 10–20×,", "  continuous aggregates", "backups + PITR"], GREEN, size=16)
    b += box(1010, 420, 300, 110, "Read replica", ["dashboards, reports"], GREEN, size=16)
    b += box(1010, 560, 300, 140, "Object storage", ["old partitions as", "Parquet (archive,", "analytics)"], GREEN, size=16)
    b += box(1360, 140, 200, 200, "Secrets", ["Vault / cloud", "secret manager", "rotation", "per-service DB", "  users"], RED, size=15)
    b += box(1360, 370, 200, 330, "Observability", ["metrics:", " ingest rate,", " quarantine rate,", " evaluator lag", "OpenTelemetry", "  tracing", "central logs", "on-call alerts"], PURPLE, size=15)
    b += arrow(290, 240, 340, 240, color=TEAL) + arrow(290, 425, 340, 425, color=PURPLE) + arrow(570, 225, 620, 225, color=MUTE)
    b += arrow(785, 310, 785, 340, color=AMBER, dash=True) + arrow(785, 500, 785, 530, color=AMBER, dash=True)
    b += arrow(950, 225, 1010, 225, color=GREEN) + arrow(950, 615, 1010, 300, color=GREEN) + arrow(1160, 390, 1160, 420, color=GREEN) + arrow(1160, 530, 1160, 560, color=GREEN)
    b += box(40, 720, 1520, 125, "Also", ["multi-tenancy (organisation id + row-level security)  ·  audit log of admin actions  ·  staging environment", "escalation (no acknowledgement in N minutes ⇒ next channel)  ·  data retention policy"], NAVY, size=17)
    return doc("Production architecture (next steps)", "Same boundaries as today (ingest · evaluate · notify), each piece scaled independently", b, "10")


def alternatives():
    b = ""
    cols = [
        ("A  Built: modular monolith", BLUE, ["API + worker, one codebase", "PostgreSQL = data + work queue", "", "+ simple to run and to reason about", "+ transactional: no lost data", "+ cheap: one small server", "", "− one database to scale", "− polling queue, not streaming", "", "When: now, pilot, first customers", "  (thousands of devices)"]),
        ("B  Stream-based", AMBER, ["HTTP / MQTT → Kafka / Redpanda", "→ consumers → TimescaleDB", "", "+ absorbs bursts, replays history", "+ many consumers (alerts,", "  analytics, ML) scale apart", "", "− more infrastructure + skills", "− eventual consistency", "", "When: millions of readings/day,", "  several teams consuming data"]),
        ("C  Managed cloud IoT", PURPLE, ["AWS IoT Core / Azure IoT Hub", "MQTT, X.509 certs, device shadows", "→ rules → serverless → time-series DB", "", "+ device identity + fleet built in", "+ scales without servers", "+ OTA firmware, offline queues", "", "− vendor lock-in, per-message price", "− less control, harder local tests", "", "When: large fleets on MQTT, team", "  already on that cloud"]),
    ]
    x = 40
    for title, c, lines in cols:
        b += box(x, 140, 490, 555, title, lines, c, size=20, title_size=24, lh=31)
        x += 515
    b += box(40, 715, 1520, 130, "My recommendation", ["Start with A (built and tested). The boundaries ingest → evaluate → notify are already separate, so moving to B means", "putting a stream between them, not a rewrite. C fits if POD standardises on MQTT devices and one cloud provider."], GREEN, size=18)
    return doc("Architecture options", "Three ways to build the platform, and when each one is the right choice", b, "11")


def title_card():
    b = ""
    b += t(W / 2, 330, "POD IoT Operations Platform", 64, "bold", NAVY, "middle")
    b += t(W / 2, 400, "Backend API", 40, "normal", BLUE, "middle")
    b += t(W / 2, 480, "Backend Developer (Contract) assessment  ·  POD Innovations", 24, "normal", MUTE, "middle")
    b += t(W / 2, 560, "Samuel Segun Akinbowale", 32, "bold", INK, "middle")
    b += t(W / 2, 640, "NestJS 11  ·  TypeScript  ·  PostgreSQL 16  ·  Prisma  ·  Docker  ·  GitHub Actions", 22, "normal", MUTE, "middle")
    b += t(W / 2, 720, "Live: iot-api.samoney.online   ·   Code: github.com/samuelongitcode/pod-iot-backend", 20, "normal", BLUE, "middle")
    return doc("POD Innovations", "Take-home assessment: IoT platform backend", b)


def closing_card():
    b = ""
    b += t(W / 2, 220, "Thank you", 64, "bold", NAVY, "middle")
    items = [
        "User + device authentication (JWT, refresh rotation, per-device keys)",
        "Telemetry: single + batch, validation, quarantine, duplicates, late / future data",
        "Device status (online / stale / offline) and readings with pagination",
        "Threshold + offline alerts without duplicates, acknowledge / resolve",
        "Notifications via transactional outbox (webhook, e-mail, SMS, WhatsApp)",
        "99 automated tests, CI (lint, audit, image scan) and pull-based deployment",
        "One-command setup, Swagger, API docs, Postman, operations dashboard",
    ]
    for i, s in enumerate(items):
        b += t(330, 320 + i * 52, "✓  " + s, 24, "normal", INK)
    b += t(W / 2, 760, "github.com/samuelongitcode/pod-iot-backend   ·   iot-api.samoney.online", 22, "bold", BLUE, "middle")
    return doc("What was delivered", "All requirements of the task, running live", b)


DIAGRAMS = [
    ("01-architecture", architecture),
    ("02-security", security),
    ("03-telemetry-flow", telemetry),
    ("04-status-and-offline", status),
    ("05-alert-lifecycle", alerts),
    ("06-notification-outbox", outbox),
    ("07-tests", tests),
    ("08-ci-cd", cicd),
    ("09-data-model", datamodel),
    ("10-production-architecture", production),
    ("11-architecture-options", alternatives),
]
EXTRA = [("00-title", title_card), ("12-thank-you", closing_card)]


def render(items, out_dir, fonts):
    import resvg_py

    os.makedirs(out_dir, exist_ok=True)
    font_files = sorted(os.path.join(fonts, f) for f in os.listdir(fonts) if f.endswith(".ttf")) if fonts else None
    for name, fn in items:
        svg = fn()
        with open(os.path.join(out_dir, name + ".svg"), "w", encoding="utf-8") as f:
            f.write(svg)
        png = resvg_py.svg_to_bytes(svg_string=svg, font_files=font_files, sans_serif_family="DejaVu Sans", monospace_family="DejaVu Sans Mono")
        with open(os.path.join(out_dir, name + ".png"), "wb") as f:
            f.write(bytes(png))
        print("wrote", name)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--fonts")
    ap.add_argument("--extra")
    args = ap.parse_args()
    here = os.path.dirname(os.path.abspath(__file__))
    render(DIAGRAMS, here, args.fonts)
    if args.extra:
        render(EXTRA, args.extra, args.fonts)
