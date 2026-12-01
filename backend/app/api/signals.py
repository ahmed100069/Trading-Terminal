from secrets import compare_digest

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException
from sqlalchemy.orm import Session

from app.core.auth import AuthenticatedUser, require_authenticated_user
from app.core.config import settings
from app.core.database import get_db
from app.schemas.signals import SignalScanResponse
from app.services.signal_scanner_service import signal_scanner_service

router = APIRouter()


@router.get("/latest", response_model=SignalScanResponse | None)
def get_latest_signal_scan(
    db: Session = Depends(get_db),
    _: AuthenticatedUser = Depends(require_authenticated_user),
) -> SignalScanResponse | None:
    latest = signal_scanner_service.get_latest(db)
    return signal_scanner_service.to_response(latest) if latest else None


@router.post("/scan", response_model=SignalScanResponse)
def start_daily_signal_scan(
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    _: AuthenticatedUser = Depends(require_authenticated_user),
) -> SignalScanResponse:
    run, should_start = signal_scanner_service.request_daily_scan(db)
    if should_start:
        background_tasks.add_task(signal_scanner_service.run_scan, run.id)
    return signal_scanner_service.to_response(run)


@router.post("/scheduled-scan", response_model=SignalScanResponse)
def start_scheduled_signal_scan(
    background_tasks: BackgroundTasks,
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> SignalScanResponse:
    if not settings.signals_cron_secret:
        raise HTTPException(status_code=503, detail="Scheduled signal scans are not configured.")

    scheme, separator, token = (authorization or "").partition(" ")
    if (
        scheme.lower() != "bearer"
        or not separator
        or not compare_digest(token, settings.signals_cron_secret)
    ):
        raise HTTPException(status_code=401, detail="Invalid scheduled scan credentials.")

    run, should_start = signal_scanner_service.request_daily_scan(db)
    if should_start:
        background_tasks.add_task(signal_scanner_service.run_scan, run.id)
    return signal_scanner_service.to_response(run)
