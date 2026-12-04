from sqlalchemy import select

from backend.models import User
from backend.tests.conftest import auth_headers, register_and_login


def test_user_registration_hashes_password_and_returns_jwt(client, db_session):
    data = register_and_login(
        client,
        name="Lavanya",
        email="lavanya@example.com",
        password="MySecretPassword1!",
        role="user",
    )
    assert data["token_type"] == "bearer"
    assert data["access_token"]
    assert data["user"]["email"] == "lavanya@example.com"
    assert data["user"]["role"] == "user"

    db_user = db_session.scalar(select(User).where(User.email == "lavanya@example.com"))
    assert db_user is not None
    assert db_user.password_hash != "MySecretPassword1!"
    assert db_user.password_hash.startswith("$2")


def test_duplicate_email_registration_rejected(client):
    register_and_login(client, email="dup@example.com")
    res = client.post(
        "/api/auth/register",
        json={
            "name": "Duplicate",
            "email": "dup@example.com",
            "password": "StrongPass123!",
            "role": "user",
        },
    )
    assert res.status_code == 409


def test_login_success_and_invalid_credentials(client):
    register_and_login(client, email="login@example.com", password="CorrectPassword9!")

    ok = client.post(
        "/api/auth/login",
        json={"email": "login@example.com", "password": "CorrectPassword9!"},
    )
    assert ok.status_code == 200
    token = ok.json()["access_token"]

    me = client.get("/api/auth/me", headers=auth_headers(token))
    assert me.status_code == 200
    assert me.json()["email"] == "login@example.com"

    bad = client.post(
        "/api/auth/login",
        json={"email": "login@example.com", "password": "WrongPassword9!"},
    )
    assert bad.status_code == 401
