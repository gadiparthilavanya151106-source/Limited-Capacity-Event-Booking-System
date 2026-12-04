from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import threading
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from backend.models import Booking, Hold
from backend.tests.conftest import auth_headers, create_sample_event, register_and_login


def test_concurrent_requests_for_last_seat_never_oversell(app, client, db_session):
    """
    G1 Concurrency Proof:
    Create an event with capacity=5, pre-book 4 seats so only 1 seat remains,
    then fire 12 concurrent threads simultaneously attempting to hold that last seat.
    Exactly 1 thread must succeed (201) and 11 must fail (409).
    """
    org = register_and_login(client, role="organiser")
    event = create_sample_event(client, org["access_token"], capacity=5)

    # Pre-confirm 4 seats so exactly 1 seat remains
    pre_user = register_and_login(client, role="user")
    pre_hold = client.post(
        "/api/holds",
        headers=auth_headers(pre_user["access_token"]),
        json={"event_id": event["id"], "seat_count": 4},
    ).json()
    pre_confirm = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(pre_user["access_token"]), "Idempotency-Key": "prebook-4-seats-key"},
        json={"hold_id": pre_hold["id"]},
    )
    assert pre_confirm.status_code == 201

    num_threads = 12
    tokens = [register_and_login(client, role="user")["access_token"] for _ in range(num_threads)]
    barrier = threading.Barrier(num_threads)

    def attempt_hold(token: str) -> int:
        with TestClient(app) as thread_client:
            barrier.wait(timeout=10)
            res = thread_client.post(
                "/api/holds",
                headers=auth_headers(token),
                json={"event_id": event["id"], "seat_count": 1},
            )
            return res.status_code

    with ThreadPoolExecutor(max_workers=num_threads) as pool:
        statuses = list(pool.map(attempt_hold, tokens))

    assert statuses.count(201) == 1, f"Expected exactly 1 winner, got statuses: {statuses}"
    assert statuses.count(409) == num_threads - 1

    # Verify directly in PostgreSQL that active holds + confirmed bookings never exceed capacity
    event_uuid = uuid.UUID(event["id"])
    active_holds_seats = db_session.scalar(
        select(func.coalesce(func.sum(Hold.seat_count), 0)).where(
            Hold.event_id == event_uuid,
            Hold.status == "active",
        )
    )
    confirmed_seats = db_session.scalar(
        select(func.coalesce(func.sum(Booking.seat_count), 0)).where(
            Booking.event_id == event_uuid,
            Booking.status == "confirmed",
        )
    )
    assert int(active_holds_seats) == 1
    assert int(confirmed_seats) == 4
    assert int(active_holds_seats) + int(confirmed_seats) <= 5

    ev = client.get(f"/api/events/{event['id']}").json()
    assert ev["available_seats"] == 0
    assert ev["reconciled"] is True


def test_concurrent_duplicate_confirmations_same_idempotency_key(app, client, db_session):
    """
    G3 Concurrency Proof:
    Fire 8 simultaneous confirmation requests for the same hold with the same Idempotency-Key.
    Only 1 booking row must exist in PostgreSQL, and all responses must share the same booking_code.
    """
    org = register_and_login(client, role="organiser")
    user = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=10)

    hold = client.post(
        "/api/holds",
        headers=auth_headers(user["access_token"]),
        json={"event_id": event["id"], "seat_count": 3},
    ).json()

    num_threads = 8
    barrier = threading.Barrier(num_threads)
    idem_key = "concurrent-confirm-idem-key-1"

    def attempt_confirm(_idx: int) -> tuple[int, str]:
        with TestClient(app) as thread_client:
            barrier.wait(timeout=10)
            res = thread_client.post(
                "/api/bookings/confirm",
                headers={**auth_headers(user["access_token"]), "Idempotency-Key": idem_key},
                json={"hold_id": hold["id"]},
            )
            return res.status_code, res.json()["booking_code"]

    with ThreadPoolExecutor(max_workers=num_threads) as pool:
        results = list(pool.map(attempt_confirm, range(num_threads)))

    codes = {code for _status, code in results}
    assert len(codes) == 1
    assert all(code.startswith("BK-") for code in codes)

    booking_count = db_session.scalar(
        select(func.count(Booking.id)).where(Booking.hold_id == uuid.UUID(hold["id"]))
    )
    assert int(booking_count) == 1


def test_inventory_reconciliation_across_full_lifecycle(client, db_session):
    """
    G5 Reconciliation Proof:
    Verify Capacity = Available + Active Holds + Confirmed across holds, expiry,
    cancellations, and confirmations.
    """
    org = register_and_login(client, role="organiser")
    u1 = register_and_login(client, role="user")
    u2 = register_and_login(client, role="user")
    u3 = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=20)

    def assert_reconciled(expected_avail, expected_held, expected_confirmed):
        ev = client.get(f"/api/events/{event['id']}").json()
        assert ev["total_capacity"] == 20
        assert ev["available_seats"] == expected_avail
        assert ev["active_holds_seats"] == expected_held
        assert ev["confirmed_seats"] == expected_confirmed
        assert ev["available_seats"] + ev["active_holds_seats"] + ev["confirmed_seats"] == 20
        assert ev["reconciled"] is True

    assert_reconciled(20, 0, 0)

    h1 = client.post(
        "/api/holds",
        headers=auth_headers(u1["access_token"]),
        json={"event_id": event["id"], "seat_count": 5},
    ).json()
    h2 = client.post(
        "/api/holds",
        headers=auth_headers(u2["access_token"]),
        json={"event_id": event["id"], "seat_count": 4},
    ).json()
    h3 = client.post(
        "/api/holds",
        headers=auth_headers(u3["access_token"]),
        json={"event_id": event["id"], "seat_count": 3},
    ).json()
    assert_reconciled(8, 12, 0)

    # Confirm h1 (5 seats move from held -> confirmed)
    b1 = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(u1["access_token"]), "Idempotency-Key": "reconcile-key-1"},
        json={"hold_id": h1["id"]},
    ).json()
    assert_reconciled(8, 7, 5)

    # Cancel h2 (4 held seats released)
    client.post(f"/api/holds/{h2['id']}/cancel", headers=auth_headers(u2["access_token"]))
    assert_reconciled(12, 3, 5)

    # Expire h3 (3 held seats released)
    db_session.execute(
        update(Hold)
        .where(Hold.id == uuid.UUID(h3["id"]))
        .values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
    )
    db_session.commit()
    assert_reconciled(15, 0, 5)

    # Cancel b1 (5 confirmed seats released)
    client.post(f"/api/bookings/{b1['id']}/cancel", headers=auth_headers(u1["access_token"]))
    assert_reconciled(20, 0, 0)
