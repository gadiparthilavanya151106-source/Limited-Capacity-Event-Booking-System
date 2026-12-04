from collections.abc import Generator
from datetime import datetime, timedelta, timezone
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from backend.config import get_settings
from backend.database import Base, build_engine, get_db
from backend.main import create_app


settings = get_settings()
test_engine = build_engine(settings.TEST_DATABASE_URL)
TestSessionLocal = sessionmaker(
    bind=test_engine,
    autoflush=False,
    autocommit=False,
    expire_on_commit=False,
)


@pytest.fixture(scope="session", autouse=True)
def setup_test_database() -> Generator[None, None, None]:
    """Verify isolated PostgreSQL test DB connectivity and create schema once for the test session."""
    if settings.TEST_DATABASE_URL == settings.DATABASE_URL:
        pytest.fail(
            "Safety block: TEST_DATABASE_URL must be different from DATABASE_URL. "
            "Never run destructive tests against the primary/production database."
        )

    try:
        with test_engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:
        pytest.fail(
            "Could not connect to PostgreSQL test database (TEST_DATABASE_URL). "
            f"Ensure your separate test database is reachable. Error type: {type(exc).__name__}"
        )

    from backend import models  # noqa: F401

    Base.metadata.drop_all(bind=test_engine)
    Base.metadata.create_all(bind=test_engine)
    yield
    Base.metadata.drop_all(bind=test_engine)
    test_engine.dispose()


@pytest.fixture(autouse=True)
def clean_tables() -> Generator[None, None, None]:
    """Truncate all tables before each test for strict isolation."""
    with test_engine.begin() as conn:
        conn.execute(
            text(
                "TRUNCATE TABLE idempotency_keys, bookings, holds, events, users "
                "RESTART IDENTITY CASCADE"
            )
        )
    yield


@pytest.fixture()
def db_session() -> Generator[Session, None, None]:
    session = TestSessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture()
def app():
    application = create_app(
        db_engine=test_engine,
        session_factory=TestSessionLocal,
        run_init_db=False,
    )

    def override_get_db() -> Generator[Session, None, None]:
        db = TestSessionLocal()
        try:
            yield db
        finally:
            db.close()

    application.dependency_overrides[get_db] = override_get_db
    return application


@pytest.fixture()
def client(app) -> Generator[TestClient, None, None]:
    with TestClient(app) as test_client:
        yield test_client


def register_and_login(
    client: TestClient,
    *,
    name: str = "Test User",
    email: str | None = None,
    password: str = "StrongPass123!",
    role: str = "user",
) -> dict:
    user_email = email or f"{role}-{uuid.uuid4().hex[:8]}@example.com"
    res = client.post(
        "/api/auth/register",
        json={
            "name": name,
            "email": user_email,
            "password": password,
            "role": role,
        },
    )
    assert res.status_code == 201, res.text
    return res.json()


def auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def create_sample_event(
    client: TestClient,
    organiser_token: str,
    *,
    name: str = "Concurrent Systems Summit",
    capacity: int = 10,
) -> dict:
    event_date = (datetime.now(timezone.utc) + timedelta(days=14)).isoformat()
    res = client.post(
        "/api/events",
        headers=auth_headers(organiser_token),
        json={
            "name": name,
            "description": "High-concurrency systems architecture conference.",
            "venue": "Main Hall",
            "event_date": event_date,
            "total_capacity": capacity,
        },
    )
    assert res.status_code == 201, res.text
    return res.json()
