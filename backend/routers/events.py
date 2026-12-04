import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.orm import Session

from backend.database import get_db
from backend.dependencies import require_organiser
from backend.models import Event, User
from backend.schemas import EventCreateRequest, EventResponse
from backend.services.booking_service import (
    get_event_with_inventory,
    list_events_with_inventory,
)

router = APIRouter(prefix="/api/events", tags=["Events"])


@router.get("", response_model=list[EventResponse])
def list_events(db: Session = Depends(get_db)):
    return list_events_with_inventory(db)


@router.get("/mine", response_model=list[EventResponse])
def list_my_events(
    organiser: User = Depends(require_organiser),
    db: Session = Depends(get_db),
):
    return list_events_with_inventory(db, organiser_id=organiser.id)


@router.post("", response_model=EventResponse, status_code=status.HTTP_201_CREATED)
def create_event(
    payload: EventCreateRequest,
    organiser: User = Depends(require_organiser),
    db: Session = Depends(get_db),
):
    event = Event(
        organiser_id=organiser.id,
        name=payload.name,
        description=payload.description,
        venue=payload.venue,
        event_date=payload.event_date,
        total_capacity=payload.total_capacity,
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return get_event_with_inventory(db, event.id)


@router.get("/{event_id}", response_model=EventResponse)
def get_event(event_id: uuid.UUID, db: Session = Depends(get_db)):
    return get_event_with_inventory(db, event_id)
