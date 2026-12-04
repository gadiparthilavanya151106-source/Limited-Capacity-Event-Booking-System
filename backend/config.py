from functools import lru_cache
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def normalize_database_url(url: str) -> str:
    """Normalize Render/Neon/Heroku postgres URLs to SQLAlchemy psycopg v3 format."""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    DATABASE_URL: str = "postgresql+psycopg://postgres:postgres@localhost:5432/event_booking"
    TEST_DATABASE_URL: str = "postgresql+psycopg://postgres:postgres@localhost:5432/event_booking_test"

    JWT_SECRET_KEY: str = "dev-only-insecure-secret-change-in-production"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 120

    HOLD_TTL_SECONDS: int = 120
    HOLD_EXPIRATION_CHECK_INTERVAL_SECONDS: int = 10

    CORS_ORIGINS: str = "http://localhost:8000,http://127.0.0.1:8000,http://localhost:5500"
    ENVIRONMENT: str = "development"

    @field_validator("DATABASE_URL", "TEST_DATABASE_URL", mode="before")
    @classmethod
    def _normalize_urls(cls, value: str) -> str:
        return normalize_database_url(value)

    @property
    def cors_origins_list(self) -> list[str]:
        origins = [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]
        return origins or ["*"]

    def validate_production_security(self) -> None:
        if self.ENVIRONMENT.lower() == "production":
            if (
                not self.JWT_SECRET_KEY
                or "change-in-production" in self.JWT_SECRET_KEY
                or "change-this" in self.JWT_SECRET_KEY
                or len(self.JWT_SECRET_KEY) < 32
            ):
                raise RuntimeError(
                    "JWT_SECRET_KEY must be set to a strong secret (>= 32 chars) in production."
                )


@lru_cache
def get_settings() -> Settings:
    return Settings()
