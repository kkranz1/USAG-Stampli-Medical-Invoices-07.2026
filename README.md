# Receipt → Invoice v3

AI-powered receipt reader and invoice generator — now with authentication,
rate limiting, an audit trail, IRS mileage substantiation fields, duplicate
detection, and anomaly flagging.

## What changed in v3

Addressing a security/compliance review of v2:

| Area | Problem in v2 | Fix in v3 |
|---|---|---|
| **Compliance** | Mileage log only captured total miles | Now requires destination + business purpose (IRS substantiation minimums) before a mileage invoice can be generated |
| **Compliance** | Claude AI tried first for rate lookups — hallucination risk on a legally significant number | Verified IRS feeds (Revenue Bulletin RSS, IRS newsroom) tried first; AI-detected rates are quarantined as "pending" and flagged unconfirmed until a human approves them |
| **Compliance** | Nothing was ever saved | Every generated invoice is now written to a persistent audit log (`data/db.json`) with the rate used, its source, and confirmation status |
| **Security** | No authentication — anyone could call the API and burn Anthropic credits | Shared-token auth (`APP_ACCESS_TOKEN`) required on every request, with a loud startup warning if left unset |
| **Security** | No rate limiting | `express-rate-limit` on the AI analysis endpoint (20/15min) and manual refresh (10/hour) |
| **Security** | Raw error messages (stack traces etc.) returned to the client | Errors are logged server-side in full; the client gets a generic, safe message |
| **Business logic** | IRS mileage rates are USD-only, but the app let you pick GBP/EUR/etc. | Currency auto-locks to USD whenever a mileage receipt is detected |
| **Business logic** | No sanity bounds — AI misreads flowed straight through | Server flags unusually large/negative amounts, high mileage, and subtotal mismatches; the user must acknowledge them before generating a PDF |
| **Business logic** | Same receipt could be submitted twice | Every upload is hashed (SHA-256); duplicates are caught before the AI is even called (saves API cost too), with an explicit "proceed anyway" override |
| **Business logic** | "Self-updating" rate table lived only in memory and was lost on restart | Rate additions now persist to disk via `db.js` |

## How the rate confirmation system works

1. On a daily schedule, the server tries the **official IRS Revenue Bulletin RSS feed**, then the **IRS newsroom page**.
2. If either succeeds and reveals a new rate period, it's added directly to the **confirmed** table — these are official sources, so no human gate is needed.
3. Only if both fail does the server ask **Claude AI** to find the current rate. Any new rate it finds is stored as **pending** — it *is* used for real-time calculations (better than a stale number), but every invoice built with it is stamped `rateConfirmed: false`, shown in amber in the UI and PDF, and requires a human to visit `/api/mileage-rates/pending` and confirm it via `/api/mileage-rates/confirm/:id` before it's treated as authoritative.

## Setup

```bash
cp .env.example .env
# Edit .env:
#   ANTHROPIC_API_KEY=sk-ant-...
#   APP_ACCESS_TOKEN=<a long random string — required for any shared use>

npm run install:all
npm run dev
```

Open http://localhost:3000 and enter your `APP_ACCESS_TOKEN` to log in.

## New API Endpoints

| Endpoint | Method | Auth | Description |
|---|---|---|---|
| `/api/health` | GET | No | Uptime check |
| `/api/auth/login` | POST | Token in body | Validates a token |
| `/api/mileage-rates/pending` | GET | Yes | List AI-detected rates awaiting confirmation |
| `/api/mileage-rates/confirm/:id` | POST | Yes | Promote a pending rate to confirmed |
| `/api/receipts/check-duplicate` | POST | Yes | Hash-check an image before analysis |
| `/api/invoices` | GET/POST | Yes | Audit trail — list or record invoices |

## Data storage

`data/db.json` holds the audit trail and rate confirmation history. It's
gitignored by default. Back it up if you need historical record-keeping —
there's no database server to manage, but there's also no built-in backup;
for real production use, consider swapping this for a proper database.

## Still worth knowing about

This is proportionate security for a small internal team tool — a single
shared token, not per-user accounts. If you need per-user audit trails
("who generated this invoice"), or multi-instance deployment (the JSON file
store assumes one server process), those would need further work.
