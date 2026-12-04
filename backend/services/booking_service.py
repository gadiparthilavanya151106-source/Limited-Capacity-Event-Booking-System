from datetime import datetime, timedelta, timezone
import hashlib
import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from backend.config import get_settings
from backend.models import Booking, Event, Hold, IdempotencyKey, User
from backend.schemas import (
    BookingResponse,
    EventInventoryMetrics,
    EventResponse,
    HoldResponse,
    MyBookingsResponse,
)

CONFIRM_ENDPOINT = "POST /api/bookings/confirm"


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def expire_stale_holds(
    db: Session,
    event_id: uuid.UUID | None = None,
    now: datetime | None = None,
) -> int:
    """
    G2: Transition active holds past expires_at to 'expired' so seats are released.
    Returns the number of holds transitioned.
    """
    current_time = now or utc_now()
    stmt = (
        update(Hold)
        .where(Hold.status == "active", Hold.expires_at <= current_time)
        .values(status="expired", updated_at=current_time)
    )
    if event_id is not None:
        stmt = stmt.where(Hold.event_id == event_id)
    result = db.execute(stmt)
    return int(result.rowcount or 0)


def compute_event_inventory(
    db: Session,
    event: Event,
    now: datetime | None = None,
) -> EventInventoryMetrics:
    """
    G5: Compute event inventory directly from active holds and confirmed bookings.
    """
    current_time = now or utc_now()
    hold_row = db.execute(
        select(
            func.coalesce(func.sum(Hold.seat_count), 0),
            func.count(Hold.id),
        ).where(
            Hold.event_id == event.id,
            Hold.status == "active",
            Hold.expires_at > current_time,
        )
    ).one()

    booking_row = db.execute(
        select(
            func.coalesce(func.sum(Booking.seat_count), 0),
            func.count(Booking.id),
        ).where(
            Booking.event_id == event.id,
            Booking.status == "confirmed",
        )
    ).one()

    active_holds_seats = int(hold_row[0] or 0)
    active_holds_count = int(hold_row[1] or 0)
    confirmed_seats = int(booking_row[0] or 0)
    confirmed_bookings_count = int(booking_row[1] or 0)
    available_seats = event.total_capacity - active_holds_seats - confirmed_seats

    reconciled = (
        available_seats >= 0
        and (available_seats + active_holds_seats + confirmed_seats == event.total_capacity)
    )

    return EventInventoryMetrics(
        total_capacity=event.total_capacity,
        available_seats=available_seats,
        active_holds_seats=active_holds_seats,
        confirmed_seats=confirmed_seats,
        active_holds_count=active_holds_count,
        confirmed_bookings_count=confirmed_bookings_count,
        reconciled=reconciled,
    )


def _to_event_response(event: Event, metrics: EventInventoryMetrics) -> EventResponse:
    return EventResponse(
        id=event.id,
        organiser_id=event.organiser_id,
        organiser_name=event.organiser.name if event.organiser else "Organiser",
        name=event.name,
        description=event.description,
        venue=event.venue,
        event_date=event.event_date,
        total_capacity=metrics.total_capacity,
        available_seats=metrics.available_seats,
        active_holds_seats=metrics.active_holds_seats,
        confirmed_seats=metrics.confirmed_seats,
        active_holds_count=metrics.active_holds_count,
        confirmed_bookings_count=metrics.confirmed_bookings_count,
        reconciled=metrics.reconciled,
        created_at=event.created_at,
    )


def _to_hold_response(hold: Hold, now: datetime | None = None) -> HoldResponse:
    current_time = now or utc_now()
    if hold.status == "active":
        remaining = max(0, int((hold.expires_at - current_time).total_seconds()))
    else:
        remaining = 0
    return HoldResponse(
        id=hold.id,
        event_id=hold.event_id,
        event_name=hold.event.name if hold.event else "",
        event_date=hold.event.event_date if hold.event else current_time,
        venue=hold.event.venue if hold.event else "",
        user_id=hold.user_id,
        seat_count=hold.seat_count,
        status=hold.status,
        expires_at=hold.expires_at,
        remaining_seconds=remaining,
        created_at=hold.created_at,
    )


def _to_booking_response(
    booking: Booking,
    idempotent_replay: bool = False,
) -> BookingResponse:
    return BookingResponse(
        id=booking.id,
        booking_code=booking.booking_code,
        event_id=booking.event_id,
        event_name=booking.event.name if booking.event else "",
        event_date=booking.event.event_date if booking.event else utc_now(),
        venue=booking.event.venue if booking.event else "",
        user_id=booking.user_id,
        hold_id=booking.hold_id,
        seat_count=booking.seat_count,
        status=booking.status,
        created_at=booking.created_at,
        cancelled_at=booking.cancelled_at,
        idempotent_replay=idempotent_replay,
    )


def list_events_with_inventory(
    db: Session,
    organiser_id: uuid.UUID | None = None,
) -> list[EventResponse]:
    now = utc_now()
    expired_count = expire_stale_holds(db, now=now)
    if expired_count > 0:
        db.commit()

    stmt = (
        select(Event)
        .options(joinedload(Event.organiser))
        .order_by(Event.event_date.asc(), Event.created_at.desc())
    )
    if organiser_id is not None:
        stmt = stmt.where(Event.organiser_id == organiser_id)

    events = list(db.scalars(stmt).all())
    if not events:
        return []

    event_ids = [e.id for e in events]
    hold_rows = db.execute(
        select(
            Hold.event_id,
            func.coalesce(func.sum(Hold.seat_count), 0),
            func.count(Hold.id),
        )
        .where(
            Hold.event_id.in_(event_ids),
            Hold.status == "active",
            Hold.expires_at > now,
        )
        .group_by(Hold.event_id)
    ).all()
    holds_by_event = {r[0]: (int(r[1] or 0), int(r[2] or 0)) for r in hold_rows}

    booking_rows = db.execute(
        select(
            Booking.event_id,
            func.coalesce(func.sum(Booking.seat_count), 0),
            func.count(Booking.id),
        )
        .where(
            Booking.event_id.in_(event_ids),
            Booking.status == "confirmed",
        )
        .group_by(Booking.event_id)
    ).all()
    bookings_by_event = {r[0]: (int(r[1] or 0), int(r[2] or 0)) for r in booking_rows}

    responses: list[EventResponse] = []
    for event in events:
        active_seats, active_count = holds_by_event.get(event.id, (0, 0))
        confirmed_seats, confirmed_count = bookings_by_event.get(event.id, (0, 0))
        available = event.total_capacity - active_seats - confirmed_seats
        metrics = EventInventoryMetrics(
            total_capacity=event.total_capacity,
            available_seats=available,
            active_holds_seats=active_seats,
            confirmed_seats=confirmed_seats,
            active_holds_count=active_count,
            confirmed_bookings_count=confirmed_count,
            reconciled=(
                available >= 0
                and (available + active_seats + confirmed_seats == event.total_capacity)
            ),
        )
        responses.append(_to_event_response(event, metrics))
    return responses


def get_event_with_inventory(db: Session, event_id: uuid.UUID) -> EventResponse:
    now = utc_now()
    expired_count = expire_stale_holds(db, event_id=event_id, now=now)
    if expired_count > 0:
        db.commit()

    event = db.scalar(
        select(Event).options(joinedload(Event.organiser)).where(Event.id == event_id)
    )
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")

    metrics = compute_event_inventory(db, event, now=now)
    return _to_event_response(event, metrics)


def create_hold(
    db: Session,
    user: User,
    event_id: uuid.UUID,
    seat_count: int,
) -> HoldResponse:
    """
    G1 & G5: Lock the parent Event row FOR UPDATE, expire stale holds, verify
    remaining capacity atomically in PostgreSQL, and insert a 2-minute hold.
    """
    settings = get_settings()
    now = utc_now()

    try:
        event = db.scalar(
            select(Event)
            .where(Event.id == event_id)
            .with_for_update()
        )
        if event is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")

        expire_stale_holds(db, event_id=event.id, now=now)
        metrics = compute_event_inventory(db, event, now=now)

        if seat_count > metrics.available_seats:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Insufficient seats available. Requested {seat_count}, "
                    f"available {max(0, metrics.available_seats)}."
                ),
            )

        expires_at = now + timedelta(seconds=settings.HOLD_TTL_SECONDS)
        hold = Hold(
            event_id=event.id,
            user_id=user.id,
            seat_count=seat_count,
            status="active",
            expires_at=expires_at,
        )
        db.add(hold)
        db.commit()
        db.refresh(hold)
        hold.event = event
        return _to_hold_response(hold, now=now)
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        raise


def get_hold_for_user(db: Session, user: User, hold_id: uuid.UUID) -> HoldResponse:
    now = utc_now()
    hold = db.scalar(
        select(Hold).options(joinedload(Hold.event)).where(Hold.id == hold_id)
    )
    if hold is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hold not found.")

    if hold.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to access this hold.",
        )

    if hold.status == "active" and hold.expires_at <= now:
        expire_stale_holds(db, event_id=hold.event_id, now=now)
        db.commit()
        db.refresh(hold)

    return _to_hold_response(hold, now=now)


def cancel_hold(db: Session, user: User, hold_id: uuid.UUID) -> HoldResponse:
    now = utc_now()
    try:
        hold_event_id = db.scalar(select(Hold.event_id).where(Hold.id == hold_id))
        if hold_event_id is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hold not found.")

        event = db.scalar(
            select(Event).where(Event.id == hold_event_id).with_for_update()
        )
        if event is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")

        expire_stale_holds(db, event_id=hold_event_id, now=now)

        hold = db.scalar(
            select(Hold)
            .where(Hold.id == hold_id)
            .with_for_update()
        )
        if hold is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hold not found.")

        # G4: Backend ownership enforcement
        if hold.user_id != user.id:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You cannot cancel another user's hold.",
            )

        if hold.status == "confirmed":
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This hold has already been confirmed. Cancel the booking instead.",
            )
        if hold.status == "expired":
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_410_GONE,
                detail="Hold has already expired and seats were released.",
            )
        if hold.status == "cancelled":
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Hold is already cancelled.",
            )

        hold.status = "cancelled"
        hold.updated_at = now
        db.commit()
        db.refresh(hold)
        hold.event = event
        return _to_hold_response(hold, now=now)
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        raise


def _compute_confirm_request_hash(user_id: uuid.UUID, hold_id: uuid.UUID) -> str:
    raw = f"{user_id}:{hold_id}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _replay_from_idempotency_record(
    record: IdempotencyKey,
    expected_hash: str,
) -> BookingResponse:
    if record.request_hash != expected_hash:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Idempotency key was already used with a different hold.",
        )
    payload = dict(record.response_body)
    payload["idempotent_replay"] = True
    return BookingResponse.model_validate(payload)


def confirm_hold_to_booking(
    db: Session,
    user: User,
    hold_id: uuid.UUID,
    idempotency_key: str,
) -> BookingResponse:
    """
    G1, G2, G3, G4, G5:
    Confirm an active hold into a permanent booking with DB-backed idempotency,
    row-level locking on Event -> Hold, ownership verification, and 1:1 seat transfer.
    """
    cleaned_key = idempotency_key.strip()
    if len(cleaned_key) < 8 or len(cleaned_key) > 128:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key must be between 8 and 128 characters.",
        )

    request_hash = _compute_confirm_request_hash(user.id, hold_id)

    # Fast path check before acquiring row locks
    existing_idem = db.scalar(
        select(IdempotencyKey).where(
            IdempotencyKey.user_id == user.id,
            IdempotencyKey.endpoint == CONFIRM_ENDPOINT,
            IdempotencyKey.key == cleaned_key,
        )
    )
    if existing_idem is not None:
        return _replay_from_idempotency_record(existing_idem, request_hash)

    now = utc_now()
    try:
        hold_event_id = db.scalar(select(Hold.event_id).where(Hold.id == hold_id))
        if hold_event_id is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hold not found.")

        # Lock Event row first (consistent lock order across all seat operations)
        event = db.scalar(
            select(Event).where(Event.id == hold_event_id).with_for_update()
        )
        if event is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")

        # Re-check idempotency inside the Event lock to handle concurrent duplicate requests
        existing_idem = db.scalar(
            select(IdempotencyKey).where(
                IdempotencyKey.user_id == user.id,
                IdempotencyKey.endpoint == CONFIRM_ENDPOINT,
                IdempotencyKey.key == cleaned_key,
            )
        )
        if existing_idem is not None:
            db.rollback()
            return _replay_from_idempotency_record(existing_idem, request_hash)

        expire_stale_holds(db, event_id=event.id, now=now)

        hold = db.scalar(
            select(Hold)
            .where(Hold.id == hold_id)
            .with_for_update()
        )
        if hold is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Hold not found.")

        # G4: Ownership check
        if hold.user_id != user.id:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You cannot confirm another user's hold.",
            )

        if hold.status == "expired":
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_410_GONE,
                detail="Hold has expired and seats have been released.",
            )
        if hold.status == "cancelled":
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Hold has been cancelled and cannot be confirmed.",
            )
        if hold.status == "confirmed":
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Hold has already been confirmed with a different request.",
            )

        # G5: Atomic 1-to-1 seat transition (active hold -> confirmed booking)
        hold.status = "confirmed"
        hold.updated_at = now

        booking_code = f"BK-{uuid.uuid4().hex[:10].upper()}"
        booking = Booking(
            booking_code=booking_code,
            event_id=hold.event_id,
            user_id=user.id,
            hold_id=hold.id,
            seat_count=hold.seat_count,
            status="confirmed",
        )
        db.add(booking)
        db.flush()
        booking.event = event

        response_model = _to_booking_response(booking, idempotent_replay=False)
        idem_record = IdempotencyKey(
            key=cleaned_key,
            user_id=user.id,
            endpoint=CONFIRM_ENDPOINT,
            request_hash=request_hash,
            booking_id=booking.id,
            response_status=status.HTTP_201_CREATED,
            response_body=response_model.model_dump(mode="json"),
        )
        db.add(idem_record)
        db.commit()
        return response_model

    except IntegrityError:
        db.rollback()
        existing_idem = db.scalar(
            select(IdempotencyKey).where(
                IdempotencyKey.user_id == user.id,
                IdempotencyKey.endpoint == CONFIRM_ENDPOINT,
                IdempotencyKey.key == cleaned_key,
            )
        )
        if existing_idem is not None:
            return _replay_from_idempotency_record(existing_idem, request_hash)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Hold could not be confirmed due to a concurrent state change.",
        )
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        raise


def cancel_booking(db: Session, user: User, booking_id: uuid.UUID) -> BookingResponse:
    now = utc_now()
    try:
        booking_event_id = db.scalar(select(Booking.event_id).where(Booking.id == booking_id))
        if booking_event_id is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found.")

        event = db.scalar(
            select(Event).where(Event.id == booking_event_id).with_for_update()
        )
        if event is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Event not found.")

        booking = db.scalar(
            select(Booking)
            .where(Booking.id == booking_id)
            .with_for_update()
        )
        if booking is None:
            db.rollback()
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Booking not found.")

        # G4: Ownership verification
        if booking.user_id != user.id:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You cannot cancel another user's booking.",
            )

        if booking.status == "cancelled":
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Booking is already cancelled.",
            )

        booking.status = "cancelled"
        booking.cancelled_at = now
        db.commit()
        db.refresh(booking)
        booking.event = event
        return _to_booking_response(booking)
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        raise


def get_my_bookings(db: Session, user: User) -> MyBookingsResponse:
    now = utc_now()
    expired_count = expire_stale_holds(db, now=now)
    if expired_count > 0:
        db.commit()

    holds = list(
        db.scalars(
            select(Hold)
            .options(joinedload(Hold.event))
            .where(Hold.user_id == user.id)
            .order_by(Hold.created_at.desc())
        ).all()
    )
    bookings = list(
        db.scalars(
            select(Booking)
            .options(joinedload(Booking.event))
            .where(Booking.user_id == user.id)
            .order_by(Booking.created_at.desc())
        ).all()
    )

    active_holds = [_to_hold_response(h, now=now) for h in holds if h.status == "active"]
    expired_holds = [_to_hold_response(h, now=now) for h in holds if h.status == "expired"]
    cancelled_holds = [_to_hold_response(h, now=now) for h in holds if h.status == "cancelled"]

    confirmed_bookings = [_to_booking_response(b) for b in bookings if b.status == "confirmed"]
    cancelled_bookings = [_to_booking_response(b) for b in bookings if b.status == "cancelled"]

    return MyBookingsResponse(
        active_holds=active_holds,
        confirmed_bookings=confirmed_bookings,
        cancelled_bookings=cancelled_bookings,
        expired_holds=expired_holds,
        cancelled_holds=cancelled_holds,
    )
