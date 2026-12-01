from fastapi import APIRouter, BackgroundTasks, Depends
from sqlalchemy.orm import Session

from app.core.auth import AuthenticatedUser, require_authenticated_user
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
