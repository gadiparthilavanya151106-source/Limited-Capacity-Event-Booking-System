from datetime import datetime
from typing import Literal
import uuid

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


# --- Auth Schemas ---

class UserRegisterRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=72)
    role: Literal["user", "organiser"] = "user"

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str) -> str:
        cleaned = v.strip()
        if len(cleaned) < 2:
            raise ValueError("Name must be at least 2 characters.")
        return cleaned

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: EmailStr) -> str:
        return str(v).strip().lower()


class UserLoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=1, max_length=72)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, v: EmailStr) -> str:
        return str(v).strip().lower()


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    email: str
    role: str
    created_at: datetime


class AuthTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_at: datetime
    user: UserResponse


# --- Event Schemas ---

class EventCreateRequest(BaseModel):
    name: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=10, max_length=5000)
    venue: str = Field(default="Main Venue", min_length=2, max_length=200)
    event_date: datetime
    total_capacity: int = Field(..., ge=1, le=100000)

    @field_validator("name", "description", "venue")
    @classmethod
    def strip_text(cls, v: str) -> str:
        return v.strip()


class EventInventoryMetrics(BaseModel):
    total_capacity: int
    available_seats: int
    active_holds_seats: int
    confirmed_seats: int
    active_holds_count: int
    confirmed_bookings_count: int
    reconciled: bool


class EventResponse(BaseModel):
    id: uuid.UUID
    organiser_id: uuid.UUID
    organiser_name: str
    name: str
    description: str
    venue: str
    event_date: datetime
    total_capacity: int
    available_seats: int
    active_holds_seats: int
    confirmed_seats: int
    active_holds_count: int
    confirmed_bookings_count: int
    reconciled: bool
    created_at: datetime


# --- Hold Schemas ---

class HoldCreateRequest(BaseModel):
    event_id: uuid.UUID
    seat_count: int = Field(..., ge=1, le=100000)


class HoldResponse(BaseModel):
    id: uuid.UUID
    event_id: uuid.UUID
    event_name: str
    event_date: datetime
    venue: str
    user_id: uuid.UUID
    seat_count: int
    status: str
    expires_at: datetime
    remaining_seconds: int
    created_at: datetime


# --- Booking Schemas ---

class BookingConfirmRequest(BaseModel):
    hold_id: uuid.UUID
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=128)


class BookingResponse(BaseModel):
    id: uuid.UUID
    booking_code: str
    event_id: uuid.UUID
    event_name: str
    event_date: datetime
    venue: str
    user_id: uuid.UUID
    hold_id: uuid.UUID
    seat_count: int
    status: str
    created_at: datetime
    cancelled_at: datetime | None = None
    idempotent_replay: bool = False


class MyBookingsResponse(BaseModel):
    active_holds: list[HoldResponse]
    confirmed_bookings: list[BookingResponse]
    cancelled_bookings: list[BookingResponse]
    expired_holds: list[HoldResponse]
    cancelled_holds: list[HoldResponse]
