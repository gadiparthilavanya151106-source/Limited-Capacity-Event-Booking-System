from datetime import datetime, timedelta, timezone

from backend.tests.conftest import auth_headers, create_sample_event, register_and_login


def test_organiser_can_create_event_and_users_can_browse(client):
    org = register_and_login(client, name="Org One", role="organiser")
    event = create_sample_event(client, org["access_token"], name="AI Builders Conf", capacity=40)

    assert event["name"] == "AI Builders Conf"
    assert event["total_capacity"] == 40
    assert event["available_seats"] == 40
    assert event["active_holds_seats"] == 0
    assert event["confirmed_seats"] == 0
    assert event["reconciled"] is True

    browse = client.get("/api/events")
    assert browse.status_code == 200
    events = browse.json()
    assert len(events) == 1
    assert events[0]["id"] == event["id"]

    mine = client.get("/api/events/mine", headers=auth_headers(org["access_token"]))
    assert mine.status_code == 200
    assert len(mine.json()) == 1


def test_normal_user_cannot_create_event(client):
    attendee = register_and_login(client, name="Regular User", role="user")
    res = client.post(
        "/api/events",
        headers=auth_headers(attendee["access_token"]),
        json={
            "name": "Unauthorized Event",
            "description": "Should fail due to user role.",
            "venue": "Hall B",
            "event_date": (datetime.now(timezone.utc) + timedelta(days=5)).isoformat(),
            "total_capacity": 20,
        },
    )
    assert res.status_code == 403
