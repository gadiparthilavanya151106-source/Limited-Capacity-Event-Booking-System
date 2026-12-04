from datetime import datetime, timedelta, timezone
import uuid

from sqlalchemy import update

from backend.models import Hold
from backend.tests.conftest import auth_headers, create_sample_event, register_and_login


def test_seat_hold_reduces_available_seats_and_sets_2min_ttl(client):
    org = register_and_login(client, role="organiser")
    user = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=10)

    res = client.post(
        "/api/holds",
        headers=auth_headers(user["access_token"]),
        json={"event_id": event["id"], "seat_count": 3},
    )
    assert res.status_code == 201, res.text
    hold = res.json()
    assert hold["status"] == "active"
    assert hold["seat_count"] == 3
    assert 100 <= hold["remaining_seconds"] <= 120

    ev_after = client.get(f"/api/events/{event['id']}").json()
    assert ev_after["available_seats"] == 7
    assert ev_after["active_holds_seats"] == 3
    assert ev_after["confirmed_seats"] == 0
    assert ev_after["reconciled"] is True


def test_expired_hold_automatically_releases_seats(client, db_session):
    org = register_and_login(client, role="organiser")
    user_a = register_and_login(client, role="user")
    user_b = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=5)

    hold_res = client.post(
        "/api/holds",
        headers=auth_headers(user_a["access_token"]),
        json={"event_id": event["id"], "seat_count": 5},
    )
    assert hold_res.status_code == 201
    hold_id = uuid.UUID(hold_res.json()["id"])

    # While active, User B cannot reserve seats
    blocked = client.post(
        "/api/holds",
        headers=auth_headers(user_b["access_token"]),
        json={"event_id": event["id"], "seat_count": 1},
    )
    assert blocked.status_code == 409

    # Simulate 2-minute TTL elapsed in PostgreSQL
    past_time = datetime.now(timezone.utc) - timedelta(seconds=5)
    db_session.execute(
        update(Hold).where(Hold.id == hold_id).values(expires_at=past_time)
    )
    db_session.commit()

    # Lazy expiration releases seats automatically on next inventory/hold operation
    ev_after = client.get(f"/api/events/{event['id']}").json()
    assert ev_after["available_seats"] == 5
    assert ev_after["active_holds_seats"] == 0

    # User A cannot confirm the expired hold
    confirm_expired = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(user_a["access_token"]), "Idempotency-Key": "expired-hold-key-1"},
        json={"hold_id": str(hold_id)},
    )
    assert confirm_expired.status_code == 410

    # User B can now reserve the released seats
    success_b = client.post(
        "/api/holds",
        headers=auth_headers(user_b["access_token"]),
        json={"event_id": event["id"], "seat_count": 5},
    )
    assert success_b.status_code == 201


def test_cancel_hold_releases_seats(client):
    org = register_and_login(client, role="organiser")
    user = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=6)

    hold = client.post(
        "/api/holds",
        headers=auth_headers(user["access_token"]),
        json={"event_id": event["id"], "seat_count": 4},
    ).json()

    cancel = client.post(
        f"/api/holds/{hold['id']}/cancel",
        headers=auth_headers(user["access_token"]),
    )
    assert cancel.status_code == 200
    assert cancel.json()["status"] == "cancelled"

    ev_after = client.get(f"/api/events/{event['id']}").json()
    assert ev_after["available_seats"] == 6
    assert ev_after["active_holds_seats"] == 0
