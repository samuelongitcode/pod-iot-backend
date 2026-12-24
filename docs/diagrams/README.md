# Diagrams

PNG and SVG (1600×900), generated from [build.py](build.py) (`pip install resvg-py && python docs/diagrams/build.py`).

| # | Diagram | Shows |
|---|---|---|
| 1 | [Current architecture](01-architecture.png) | clients, API, worker, PostgreSQL, notification receivers |
| 2 | [Security](02-security.png) | user login and tokens, device keys, protections everywhere |
| 3 | [Telemetry flow](03-telemetry-flow.png) | one request: key, rate limit, envelope, idempotency, validation, one transaction |
| 4 | [Status and offline](04-status-and-offline.png) | ONLINE / STALE / OFFLINE rule and the offline sweep |
| 5 | [Alert lifecycle](05-alert-lifecycle.png) | OPEN → ACKNOWLEDGED → RESOLVED, de-duplication, hysteresis |
| 6 | [Notification outbox](06-notification-outbox.png) | transactional outbox, dispatcher, retries, webhook signature |
| 7 | [Tests](07-tests.png) | 99 tests and what they prove |
| 8 | [CI/CD](08-ci-cd.png) | GitHub Actions jobs and the pull-based deploy with rollback |
| 9 | [Data model](09-data-model.png) | tables, keys and constraints |
| 10 | [Production architecture](10-production-architecture.png) | next steps for scale and operations |
| 11 | [Architecture options](11-architecture-options.png) | monolith vs stream-based vs managed cloud IoT |
