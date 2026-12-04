# AI Development Log (`PROMPTS.md`)

This document tracks the key prompts, architectural design decisions, potential pitfalls caught during implementation, and corrections applied while building the **Limited-Capacity Event Booking System (SeatGuard)**.

---

## 1. Initial Requirements & Architecture Analysis

**Prompt / Goal:**
> Analyze the complete requirements for a production-quality Limited-Capacity Event Booking System using FastAPI, PostgreSQL, SQLAlchemy, JWT, bcrypt, Pytest, and HTML/CSS/JS, ensuring all 5 database guarantees (G1–G5).

**Design Decisions & Pitfall Prevention:**
- **Avoided `passlib` for bcrypt:** Many older FastAPI tutorials suggest `passlib[bcrypt]`, which raises compatibility errors with `bcrypt >= 4.1` and Python 3.13/3.14 (`AttributeError: module 'bcrypt' has no attribute '__about__'`). **Correction:** Used the `bcrypt` library directly in `backend/auth.py` and enforced password max length `72` bytes in Pydantic validation.
- **Render/Neon `postgres://` URL Compatibility:** Hosted PostgreSQL providers often supply `postgres://` or `postgresql://` connection strings, whereas SQLAlchemy defaults `postgresql://` to `psycopg2`. **Correction:** Added `normalize_database_url()` in `backend/config.py` so `postgres://` and `postgresql://` automatically normalize to `postgresql+psycopg://` for `psycopg` v3.
- **Supabase Direct Host IPv6 & Pool Limits:** Supabase's direct `db.<project-ref>.supabase.co` host resolves only to IPv6 (`AAAA`), which fails on IPv4-only Windows networks, and free-tier poolers enforce strict session limits. **Correction:** Configured SQLAlchemy in `backend/database.py` with `pool_size=5`, `max_overflow=10`, `pool_recycle=300`, automatic `sslmode=require` for Supabase hosts, and documented using the **Session Pooler** on port `5432` (never `6543` Transaction mode, which conflicts with `SELECT ... FOR UPDATE` session semantics). Also added a safety assertion in `backend/tests/conftest.py` blocking Pytest from running if `TEST_DATABASE_URL == DATABASE_URL`.

---

## 2. Concurrency & Database Guarantees (G1–G5)

**Issue Identified During Design — Lock Ordering & Deadlocks:**
- If `create_hold` locks `events`, while `confirm_hold_to_booking` locks `holds` first and then `events`, concurrent transactions can deadlock under load.
- **Correction:** Standardized a strict global lock hierarchy across `backend/services/booking_service.py`: every mutating seat operation (`create_hold`, `cancel_hold`, `confirm_hold_to_booking`, `cancel_booking`) acquires `SELECT ... FROM events WHERE id = :event_id FOR UPDATE` **first**, before touching `holds` or `bookings`.

**Issue Identified During Design — Concurrent Duplicate Confirmations with the Same Idempotency Key:**
- Checking `idempotency_keys` only *before* acquiring locks has a race window: two simultaneous requests with the same `Idempotency-Key` could both pass the initial `SELECT` check before either commits.
- **Correction:** Implemented a two-layer defense in `confirm_hold_to_booking`:
  1. Re-check `idempotency_keys` *after* acquiring the `Event` `FOR UPDATE` lock (so a serialized second request sees the first request's committed record immediately).
  2. Enforce `UniqueConstraint("user_id", "endpoint", "key")` in PostgreSQL plus an `IntegrityError` fallback handler that rolls back and replays the stored `response_body`.

**Issue Identified During Design — Cached Seat Counters Drifting:**
- Storing an `available_seats` integer column on `events` creates risk of drift if a hold expires asynchronously or a cancellation races.
- **Correction (G5):** Computed inventory transactionally from source-of-truth rows (`total_capacity - active_holds - confirmed_bookings`) inside the locked transaction, combined with lazy hold expiration before every calculation and atomic `hold.status = 'confirmed'` + `Booking` insertion in one transaction.

---

## 3. Frontend Routing & Split Deployment Compatibility

**Issue Identified During Design:**
- Using HTML5 history paths (`/events/123`) can 404 on static hosts without SPA rewrite rules, and hardcoded `http://localhost:8000` API URLs break when deployed publicly.
- **Correction:** Used hash routing (`#/events/:id`, `#/confirm/:holdId`) with relative asset paths and a dedicated `frontend/config.js` (`window.APP_CONFIG.API_BASE_URL`) defaulting to `""` for same-origin FastAPI serving and configurable for Netlify/Render Static Site deployment.

---

## 4. Bugs Caught & Fixed During Real PostgreSQL Testing

**Bug 1 — `FOR UPDATE` on Outer Join (`FeatureNotSupported`):**
- Initial Pytest run against Supabase PostgreSQL failed 9/14 tests with `psycopg.errors.FeatureNotSupported: FOR UPDATE cannot be applied to the nullable side of an outer join`.
- **Root Cause:** `create_hold`, `cancel_hold`, `confirm_hold_to_booking`, and `cancel_booking` combined `.options(joinedload(...))` with `.with_for_update()`, causing SQLAlchemy to emit `LEFT OUTER JOIN ... FOR UPDATE`.
- **Correction:** Removed `joinedload(...)` from all `.with_for_update()` queries in `backend/services/booking_service.py` and attached the already-locked `event` object directly to the `hold`/`booking` instance. Re-running Pytest passed 14/14 tests.

**Bug 2 — Test Lifespan Isolation:**
- `TestClient(app)` runs FastAPI's `lifespan()`, which by default called `init_db()` and started `_hold_expiration_worker` against the global `engine`/`SessionLocal` (`DATABASE_URL`).
- **Correction:** Parameterized `create_app(db_engine=..., session_factory=..., run_init_db=...)` in `backend/main.py` and injected `test_engine` and `TestSessionLocal` in `backend/tests/conftest.py` so automated tests never touch `DATABASE_URL`.

**Adjustment 3 — Per-Hold Seat Cap & Render Blueprint Alignment:**
- Removed the arbitrary `le=50` cap on `HoldCreateRequest.seat_count` (`backend/schemas.py` & `frontend/js/pages.js`), aligning it with `total_capacity` (`le=100000`) since available capacity is enforced atomically in PostgreSQL.
- Simplified `render.yaml` to deploy a single `seatguard-event-booking` Web Service serving both the FastAPI API and `frontend/` connected to the external Supabase Session Pooler `DATABASE_URL` (`sync: false`).
