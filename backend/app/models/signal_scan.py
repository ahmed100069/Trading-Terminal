from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Integer, JSON, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.time import utc_now_naive


class SignalScanRun(Base):
    __tablename__ = "signal_scan_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    status: Mapped[str] = mapped_column(String(32), default="queued", index=True)
    strategy_version: Mapped[int] = mapped_column(Integer, default=2, server_default=text("2"))
    started_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now_naive)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    total_symbols: Mapped[int] = mapped_column(Integer, default=0)
    scanned_symbols: Mapped[int] = mapped_column(Integer, default=0)
    failed_symbols_count: Mapped[int] = mapped_column(Integer, default=0)
    provider_status: Mapped[list[dict]] = mapped_column(JSON, default=list)
    signals: Mapped[list[dict]] = mapped_column(JSON, default=list)
    failures: Mapped[list[dict]] = mapped_column(JSON, default=list)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
