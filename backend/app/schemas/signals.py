from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class SignalEvidence(BaseModel):
    moving_average_trend: Literal["UP", "DOWN", "FLAT"]
    momentum_20d_pct: float
    rsi_14: float
    alignment_score_pct: int
    explanation: str


class TradingSignal(BaseModel):
    symbol: str
    display_name: str
    market: str
    asset_class: Literal["equity", "crypto"]
    action: Literal["BUY", "SELL", "WAIT", "INSUFFICIENT_DATA"]
    price: float | None
    quote_currency: str
    data_as_of: str | None
    data_source: str
    evidence: SignalEvidence | None
    status_reason: str | None = None


class SignalProviderStatus(BaseModel):
    provider: str
    market: str
    status: Literal["ok", "partial", "unavailable", "stale"]
    as_of: str | None
    last_successful_update: datetime | None
    symbols_total: int
    symbols_scanned: int
    symbols_failed: int
    detail: str | None = None


class FailedSymbol(BaseModel):
    symbol: str
    market: str
    data_source: str
    reason: str


class SignalScanResponse(BaseModel):
    id: int
    status: Literal["queued", "running", "completed", "completed_with_errors", "failed"]
    started_at: datetime
    completed_at: datetime | None
    total_symbols: int
    scanned_symbols: int
    failed_symbols_count: int
    provider_status: list[SignalProviderStatus]
    signals: list[TradingSignal]
    failures: list[FailedSymbol]
    error_message: str | None = None
