# SeatGuard — Limited-Capacity Event Booking System

A production-quality limited-capacity event booking system built with **FastAPI**, **SQLAlchemy 2.0**, **PostgreSQL**, **JWT + bcrypt**, and a responsive **HTML/CSS/JavaScript** frontend.

Designed around strict transactional database guarantees so concurrent users can never oversell seats, unconfirmed holds expire automatically in 2 minutes, and booking confirmations are strictly idempotent.

---

## Core Architecture & Database Guarantees

| Guarantee | Implementation |
| --- | --- |
| **G1: No Overselling** | `create_hold` acquires a PostgreSQL row-level lock (`SELECT ... FROM events WHERE id = :id FOR UPDATE`) before counting active holds and confirmed bookings, serializing concurrent seat reservations at capacity. |
| **G2: Automatic Hold Expiration** | Dual mechanism: (1) **lazy expiration** inside every inventory read/write transaction and (2) an **asyncio background sweeper** running every `HOLD_EXPIRATION_CHECK_INTERVAL_SECONDS` (default 10s). |
| **G3: Idempotent Confirmation** | `idempotency_keys` table enforces `UNIQUE (user_id, endpoint, key)` in PostgreSQL. Repeated or concurrent confirmation requests with the same `Idempotency-Key` return the original booking without creating duplicates, and mismatched payloads return `409 Conflict`. |
| **G4: Ownership Verification** | All hold and booking mutations verify `record.user_id == current_user.id` on the backend from the verified JWT subject; organiser endpoints enforce `role == 'organiser'`. |
| **G5: Inventory Reconciliation** | Seat counts are never stored in mutable cached counters. Available seats are always computed transactionally from source rows: `total_capacity - active_holds - confirmed_bookings`. Hold-to-booking confirmation flips `hold.status = 'confirmed'` and inserts `bookings` atomically in one transaction. |

---

## Project Structure

```text
.
├── backend/
│   ├── main.py                     # FastAPI app, lifespan expiration worker, CORS, static mount
│   ├── config.py                   # Pydantic settings & Postgres URL normalization
│   ├── database.py                 # SQLAlchemy engine, session factory, Base
│   ├── models.py                   # users, events, holds, bookings, idempotency_keys
│   ├── schemas.py                  # Request/response Pydantic models
│   ├── auth.py                     # bcrypt password hashing & PyJWT tokens
│   ├── dependencies.py             # Auth & organiser role dependencies
│   ├── routers/
│   │   ├── auth.py                 # /api/auth/*
│   │   ├── events.py               # /api/events/*
│   │   ├── holds.py                # /api/holds/*
│   │   └── bookings.py             # /api/bookings/*
│   ├── services/
│   │   └── booking_service.py      # Transactional hold, confirm, cancel, expire, reconcile logic
│   └── tests/
│       ├── conftest.py             # PostgreSQL test DB fixtures
│       ├── test_auth.py
│       ├── test_events.py
│       ├── test_holds_and_expiration.py
│       ├── test_bookings_and_idempotency.py
│       └── test_concurrency_and_reconciliation.py
├── frontend/
│   ├── index.html
│   ├── config.js                   # Runtime API_BASE_URL configuration
│   ├── styles.css
│   └── js/
│       ├── api.js
│       ├── auth.js
│       ├── components.js
│       ├── pages.js
│       └── app.js
├── .env.example
├── .gitignore
├── requirements.txt
├── render.yaml                     # Render PostgreSQL + API + Static Site blueprint
├── netlify.toml                    # Optional Netlify static frontend config
├── README.md
└── PROMPTS.md
```

---

## Database Schema (PostgreSQL)

1. **`users`**: `id` (UUID PK), `name`, `email` (UNIQUE), `password_hash`, `role` (`'user' | 'organiser'`), `created_at`.
2. **`events`**: `id` (UUID PK), `organiser_id` (FK `users.id`), `name`, `description`, `venue`, `event_date`, `total_capacity` (`> 0`), `created_at`, `updated_at`.
3. **`holds`**: `id` (UUID PK), `event_id` (FK `events.id`), `user_id` (FK `users.id`), `seat_count` (`> 0`), `status` (`'active' | 'confirmed' | 'expired' | 'cancelled'`), `expires_at`, `created_at`, `updated_at`. Indexed on `(event_id, status, expires_at)`.
4. **`bookings`**: `id` (UUID PK), `booking_code` (UNIQUE), `event_id` (FK `events.id`), `user_id` (FK `users.id`), `hold_id` (FK `holds.id`, UNIQUE), `seat_count` (`> 0`), `status` (`'confirmed' | 'cancelled'`), `created_at`, `cancelled_at`.
5. **`idempotency_keys`**: `id` (UUID PK), `key`, `user_id` (FK `users.id`), `endpoint`, `request_hash`, `booking_id` (FK `bookings.id`), `response_status`, `response_body` (`JSONB`), `created_at`. Unique constraint `uq_idempotency_user_endpoint_key (user_id, endpoint, key)`.

---

## Local Setup & Execution

### 1. Prerequisites
- Python 3.11+
- PostgreSQL 14+ (local instance or hosted PostgreSQL such as Neon / Supabase / Render)

### 2. Database Setup
Create two PostgreSQL databases (one for development, one for isolated Pytest runs):

```sql
CREATE DATABASE event_booking;
CREATE DATABASE event_booking_test;
```

### 3. Install Dependencies
```bash
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements.txt
```

### 4. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your PostgreSQL credentials and a strong `JWT_SECRET_KEY`:

```bash
cp .env.example .env
```

> **Supabase Note (IPv4 & Row Locking):** Use Supabase's **Session Pooler** URI on **port `5432`** (e.g. `postgresql+psycopg://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`). Avoid the direct `db.*.supabase.co` host on IPv4-only networks, and avoid Transaction Pooler port `6543` so `SELECT ... FOR UPDATE` row locks and prepared statements work reliably. Always set `TEST_DATABASE_URL` to a separate test database (never your production `DATABASE_URL`).

### 5. Run the Application
FastAPI automatically creates the PostgreSQL tables on startup and serves both the `/api/*` endpoints and the `frontend/` interface:

```bash
uvicorn backend.main:app --reload --host 0.0.0.0 --port 8000
```

- Web UI: `http://localhost:8000/`
- Interactive OpenAPI Docs: `http://localhost:8000/docs`
- Health Check: `http://localhost:8000/api/health`

---

## Running Automated Tests (Pytest)

Ensure `TEST_DATABASE_URL` in `.env` (or your shell environment) points to a dedicated PostgreSQL test database (**never production**):

```bash
pytest -v
```

Test coverage includes:
- Registration, bcrypt password verification, JWT login, and role checks (`test_auth.py`)
- Organiser-only event creation and public inventory listing (`test_events.py`)
- Seat holding, 2-minute TTL, lazy + automatic expiration release, hold cancellation (`test_holds_and_expiration.py`)
- Hold confirmation, unique `booking_code`, idempotent replay, mismatched-payload protection, ownership (`403`) enforcement, and booking cancellation seat release (`test_bookings_and_idempotency.py`)
- Multi-threaded PostgreSQL concurrency test (`threading.Barrier`) proving simultaneous requests for the last seat never oversell, and full inventory reconciliation across hold/confirm/expire/cancel flows (`test_concurrency_and_reconciliation.py`)

---

## API Reference Summary

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Verifies API and PostgreSQL connectivity |
| `POST /api/auth/register` | Public | Register as `user` or `organiser` |
| `POST /api/auth/login` | Public | Authenticate and receive JWT token |
| `GET /api/auth/me` | Bearer JWT | Get current authenticated user |
| `GET /api/events` | Public | List events with live capacity, holds, confirmed, available |
| `GET /api/events/mine` | Organiser | List events created by current organiser |
| `POST /api/events` | Organiser | Create a new fixed-capacity event |
| `GET /api/events/{event_id}` | Public | Get event details and reconciled inventory |
| `POST /api/holds` | Bearer JWT | Hold `1..N` seats for 2 minutes (`HOLD_TTL_SECONDS`) |
| `GET /api/holds/{hold_id}` | Owner JWT | Inspect active/expired/cancelled hold & remaining seconds |
| `POST /api/holds/{hold_id}/cancel` | Owner JWT | Cancel active hold and release seats |
| `POST /api/bookings/confirm` | Owner JWT + `Idempotency-Key` | Confirm active hold into permanent booking (`201` first call, `200` replay) |
| `POST /api/bookings/{booking_id}/cancel` | Owner JWT | Cancel confirmed booking and release seats |
| `GET /api/bookings/my` | Bearer JWT | List user's active holds, confirmed, cancelled, and expired records |

---

## Deployment Guide

### Option A: Render Web Service + Supabase PostgreSQL (Recommended)
1. Push this repository to GitHub (private until deadline, then public).
2. In Render, choose **New -> Blueprint** (or **New -> Web Service**) and connect your GitHub repository (`render.yaml` deploys `seatguard-event-booking`, which serves both `/api/*` and the `frontend/` UI from a single public HTTPS URL).
3. When prompted for `DATABASE_URL`, paste your **Supabase Session Pooler URI (port `5432`)** for your primary database. Render auto-generates `JWT_SECRET_KEY` and sets `ENVIRONMENT=production`.
4. Once live, open `https://<your-service>.onrender.com/` and `https://<your-service>.onrender.com/api/health`.

### Option B: Split Frontend (Netlify / Render Static Site) + Render API
1. Deploy `seatguard-event-booking` on Render as above.
2. Update `frontend/config.js` `API_BASE_URL` to your deployed Render API URL (e.g., `https://seatguard-event-booking.onrender.com`).
3. Set `CORS_ORIGINS` on Render to your static frontend origin.
4. Deploy `frontend/` to Netlify (using `netlify.toml`) or Render Static Site.
