import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.dependencies import get_current_user
from backend.models import User
from backend.schemas import HoldCreateRequest, HoldResponse
from backend.services.booking_service import (
    cancel_hold,
    create_hold,
    get_hold_for_user,
)

router = APIRouter(prefix="/api/holds", tags=["Holds"])


@router.post("", response_model=HoldResponse, status_code=status.HTTP_201_CREATED)
def create_seat_hold(
    payload: HoldCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return create_hold(
        db=db,
        user=current_user,
        event_id=payload.event_id,
        seat_count=payload.seat_count,
    )


@router.get("/{hold_id}", response_model=HoldResponse)
def get_hold(
    hold_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_hold_for_user(db=db, user=current_user, hold_id=hold_id)


@router.post("/{hold_id}/cancel", response_model=HoldResponse)
def cancel_seat_hold(
    hold_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return cancel_hold(db=db, user=current_user, hold_id=hold_id)
