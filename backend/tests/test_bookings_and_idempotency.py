from backend.tests.conftest import auth_headers, create_sample_event, register_and_login


def test_booking_confirmation_and_idempotency(client):
    org = register_and_login(client, role="organiser")
    user = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=10)

    hold = client.post(
        "/api/holds",
        headers=auth_headers(user["access_token"]),
        json={"event_id": event["id"], "seat_count": 2},
    ).json()

    idem_key = "confirm-idem-key-12345"
    first = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(user["access_token"]), "Idempotency-Key": idem_key},
        json={"hold_id": hold["id"]},
    )
    assert first.status_code == 201, first.text
    first_body = first.json()
    assert first_body["booking_code"].startswith("BK-")
    assert first_body["status"] == "confirmed"
    assert first_body["idempotent_replay"] is False

    # Repeat exact request with same Idempotency-Key -> returns original booking
    second = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(user["access_token"]), "Idempotency-Key": idem_key},
        json={"hold_id": hold["id"]},
    )
    assert second.status_code == 200, second.text
    second_body = second.json()
    assert second_body["id"] == first_body["id"]
    assert second_body["booking_code"] == first_body["booking_code"]
    assert second_body["idempotent_replay"] is True

    # Inventory must only deduct 2 seats once
    ev_after = client.get(f"/api/events/{event['id']}").json()
    assert ev_after["available_seats"] == 8
    assert ev_after["active_holds_seats"] == 0
    assert ev_after["confirmed_seats"] == 2
    assert ev_after["reconciled"] is True

    # Reusing the same key for a different hold must be rejected (409)
    hold2 = client.post(
        "/api/holds",
        headers=auth_headers(user["access_token"]),
        json={"event_id": event["id"], "seat_count": 1},
    ).json()
    mismatch = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(user["access_token"]), "Idempotency-Key": idem_key},
        json={"hold_id": hold2["id"]},
    )
    assert mismatch.status_code == 409


def test_ownership_verification_on_holds_and_bookings(client):
    org = register_and_login(client, role="organiser")
    owner = register_and_login(client, role="user")
    intruder = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=10)

    hold = client.post(
        "/api/holds",
        headers=auth_headers(owner["access_token"]),
        json={"event_id": event["id"], "seat_count": 2},
    ).json()

    # Intruder cannot inspect, cancel, or confirm owner's hold
    assert (
        client.get(f"/api/holds/{hold['id']}", headers=auth_headers(intruder["access_token"])).status_code
        == 403
    )
    assert (
        client.post(
            f"/api/holds/{hold['id']}/cancel",
            headers=auth_headers(intruder["access_token"]),
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/bookings/confirm",
            headers={**auth_headers(intruder["access_token"]), "Idempotency-Key": "intruder-key-999"},
            json={"hold_id": hold["id"]},
        ).status_code
        == 403
    )

    # Owner confirms hold
    booking = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(owner["access_token"]), "Idempotency-Key": "owner-confirm-999"},
        json={"hold_id": hold["id"]},
    ).json()

    # Intruder cannot cancel owner's booking
    cancel_intruder = client.post(
        f"/api/bookings/{booking['id']}/cancel",
        headers=auth_headers(intruder["access_token"]),
    )
    assert cancel_intruder.status_code == 403


def test_booking_cancellation_releases_seats_and_updates_my_bookings(client):
    org = register_and_login(client, role="organiser")
    user = register_and_login(client, role="user")
    event = create_sample_event(client, org["access_token"], capacity=5)

    hold = client.post(
        "/api/holds",
        headers=auth_headers(user["access_token"]),
        json={"event_id": event["id"], "seat_count": 3},
    ).json()

    booking = client.post(
        "/api/bookings/confirm",
        headers={**auth_headers(user["access_token"]), "Idempotency-Key": "cancel-flow-key-1"},
        json={"hold_id": hold["id"]},
    ).json()

    cancel = client.post(
        f"/api/bookings/{booking['id']}/cancel",
        headers=auth_headers(user["access_token"]),
    )
    assert cancel.status_code == 200
    assert cancel.json()["status"] == "cancelled"

    ev_after = client.get(f"/api/events/{event['id']}").json()
    assert ev_after["available_seats"] == 5
    assert ev_after["confirmed_seats"] == 0
    assert ev_after["reconciled"] is True

    my = client.get("/api/bookings/my", headers=auth_headers(user["access_token"])).json()
    assert len(my["confirmed_bookings"]) == 0
    assert len(my["cancelled_bookings"]) == 1
    assert my["cancelled_bookings"][0]["id"] == booking["id"]
