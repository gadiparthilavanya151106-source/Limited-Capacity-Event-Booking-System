import uuid

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.dependencies import get_current_user
from backend.models import User
from backend.schemas import BookingConfirmRequest, BookingResponse, MyBookingsResponse
from backend.services.booking_service import (
    cancel_booking,
    confirm_hold_to_booking,
    get_my_bookings,
)

router = APIRouter(prefix="/api/bookings", tags=["Bookings"])


@router.post("/confirm", response_model=BookingResponse, status_code=status.HTTP_201_CREATED)
def confirm_booking(
    payload: BookingConfirmRequest,
    response: Response,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    resolved_key = idempotency_key or payload.idempotency_key
    if not resolved_key:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Idempotency-Key header (or idempotency_key field) is required.",
        )

    booking_resp = confirm_hold_to_booking(
        db=db,
        user=current_user,
        hold_id=payload.hold_id,
        idempotency_key=resolved_key,
    )
    if booking_resp.idempotent_replay:
        response.status_code = status.HTTP_200_OK
    return booking_resp


@router.post("/{booking_id}/cancel", response_model=BookingResponse)
def cancel_my_booking(
    booking_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return cancel_booking(db=db, user=current_user, booking_id=booking_id)


@router.get("/my", response_model=MyBookingsResponse)
def list_my_bookings(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_my_bookings(db=db, user=current_user)
