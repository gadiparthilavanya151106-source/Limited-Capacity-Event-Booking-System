import asyncio
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
import logging
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.orm import Session

from backend.config import get_settings
from backend.database import SessionLocal, engine, get_db, init_db
from backend.routers import auth, bookings, events, holds
from backend.services.booking_service import expire_stale_holds

logger = logging.getLogger("event_booking")


async def _hold_expiration_worker(interval_seconds: int, session_factory=SessionLocal) -> None:
    """Background task (G2) that periodically expires stale holds in PostgreSQL."""
    while True:
        try:
            await asyncio.sleep(interval_seconds)
            with session_factory() as db:
                expired = expire_stale_holds(db)
                if expired > 0:
                    db.commit()
                    logger.info("Expired %d stale seat hold(s).", expired)
                else:
                    db.rollback()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Error during background hold expiration sweep.")


def create_app(db_engine=None, session_factory=None, run_init_db: bool = True) -> FastAPI:
    settings = get_settings()
    target_engine = db_engine or engine
    target_session_factory = session_factory or SessionLocal

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        settings.validate_production_security()
        if run_init_db:
            init_db(target_engine=target_engine)

        worker_task = asyncio.create_task(
            _hold_expiration_worker(
                settings.HOLD_EXPIRATION_CHECK_INTERVAL_SECONDS,
                session_factory=target_session_factory,
            )
        )
        try:
            yield
        finally:
            worker_task.cancel()
            with suppress(asyncio.CancelledError):
                await worker_task

    app = FastAPI(
        title="SeatGuard — Limited-Capacity Event Booking API",
        description=(
            "Production-grade event booking backend with PostgreSQL row-level locking, "
            "2-minute expiring seat holds, idempotent booking confirmation, "
            "strict ownership checks, and transactional inventory reconciliation."
        ),
        version="1.0.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(auth.router)
    app.include_router(events.router)
    app.include_router(holds.router)
    app.include_router(bookings.router)

    @app.get("/api/health", tags=["Health"])
    def health_check(db: Session = Depends(get_db)):
        try:
            db.execute(text("SELECT 1"))
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Database connectivity check failed.",
            ) from exc
        return {
            "status": "ok",
            "database": "connected",
            "server_time": datetime.now(timezone.utc).isoformat(),
        }

    frontend_dir = Path(__file__).resolve().parent.parent / "frontend"
    if frontend_dir.exists():
        app.mount("/static", StaticFiles(directory=str(frontend_dir)), name="static")

        @app.get("/", include_in_schema=False)
        def serve_index():
            return FileResponse(str(frontend_dir / "index.html"))

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa_or_asset(full_path: str):
            if full_path.startswith("api/") or full_path == "api":
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not found.")
            candidate = (frontend_dir / full_path).resolve()
            if candidate.is_file() and candidate.is_relative_to(frontend_dir.resolve()):
                return FileResponse(str(candidate))
            return FileResponse(str(frontend_dir / "index.html"))

    return app


app = create_app()
