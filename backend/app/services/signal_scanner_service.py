from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
from threading import Lock

import pandas as pd
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal
from app.models.signal_scan import SignalScanRun
from app.schemas.signals import SignalEvidence, SignalScanResponse, TradingSignal
from app.services.market_data_providers import (
    AssetHistory,
    BinancePublicProvider,
    MarketDataProvider,
    ProviderBatch,
    ProviderFailure,
    TejBazaarProvider,
    YahooFinanceFallbackProvider,
)

logger = logging.getLogger(__name__)
_DAILY_SCAN_INTERVAL = timedelta(hours=24)
_FAILED_SCAN_RETRY_INTERVAL = timedelta(minutes=15)
_ABANDONED_SCAN_TIMEOUT = timedelta(hours=2)


class SignalScannerService:
    def __init__(self) -> None:
        self._request_lock = Lock()
        self._tej_provider = TejBazaarProvider()
        self._binance_provider = BinancePublicProvider()
        self._yfinance_fallback = YahooFinanceFallbackProvider()

    def request_daily_scan(self, db: Session) -> tuple[SignalScanRun, bool]:
        with self._request_lock:
            latest = db.query(SignalScanRun).order_by(SignalScanRun.id.desc()).first()
            now = datetime.now(timezone.utc)
            if latest:
                latest_started_at = latest.started_at
                if latest_started_at.tzinfo is None:
                    latest_started_at = latest_started_at.replace(tzinfo=timezone.utc)
                run_age = now - latest_started_at
                if latest.status in {"queued", "running"}:
                    if run_age < _ABANDONED_SCAN_TIMEOUT:
                        return latest, False
                    latest.status = "failed"
                    latest.error_message = "The scan did not finish before the server stopped."
                    latest.completed_at = now.replace(tzinfo=None)
                    db.commit()

                if latest.completed_at:
                    completed_at = latest.completed_at
                    if completed_at.tzinfo is None:
                        completed_at = completed_at.replace(tzinfo=timezone.utc)
                    retry_interval = (
                        _FAILED_SCAN_RETRY_INTERVAL
                        if latest.status == "failed"
                        else _DAILY_SCAN_INTERVAL
                    )
                    if now - completed_at < retry_interval:
                        return latest, False

            run = SignalScanRun(
                status="queued",
                started_at=datetime.now(timezone.utc).replace(tzinfo=None),
            )
            db.add(run)
            db.commit()
            db.refresh(run)
            return run, True

    def get_latest(self, db: Session) -> SignalScanRun | None:
        return db.query(SignalScanRun).order_by(SignalScanRun.id.desc()).first()

    def to_response(self, run: SignalScanRun) -> SignalScanResponse:
        return SignalScanResponse(
            id=run.id,
            status=run.status,
            started_at=run.started_at,
            completed_at=run.completed_at,
            total_symbols=run.total_symbols,
            scanned_symbols=run.scanned_symbols,
            failed_symbols_count=run.failed_symbols_count,
            provider_status=run.provider_status or [],
            signals=run.signals or [],
            failures=run.failures or [],
            error_message=run.error_message,
        )

    def run_scan(self, run_id: int) -> None:
        db = SessionLocal()
        try:
            run = db.get(SignalScanRun, run_id)
            if run is None:
                raise ValueError(f"Signal scan {run_id} no longer exists.")
            if run.status not in {"queued", "running"}:
                return

            run.status = "running"
            db.commit()
            self._yfinance_fallback.begin_scan()
            providers: list[MarketDataProvider] = [self._tej_provider, self._binance_provider]
            provider_status: list[dict] = []
            signals: list[dict] = []
            failures: list[dict] = []
            total_symbols = 0

            for provider in providers:
                batch = provider.fetch_daily_universe()
                total_symbols += batch.total_symbols
                signals.extend(self._score_histories(batch.histories, failures))
                failures.extend(self._serialize_failures(batch.failures))
                provider_status.append(self._provider_status(batch))

                if (
                    isinstance(provider, TejBazaarProvider)
                    and settings.yfinance_fallback_enabled
                    and batch.failures
                ):
                    fallback_signals, fallback_failures, fallback_status = self._run_yfinance_fallback(
                        batch.failures
                    )
                    signals.extend(fallback_signals)
                    failures.extend(fallback_failures)
                    if fallback_status:
                        provider_status.append(fallback_status)

            signals.sort(
                key=lambda item: (
                    {"BUY": 0, "SELL": 1, "WAIT": 2, "INSUFFICIENT_DATA": 3}.get(item["action"], 4),
                    -int((item.get("evidence") or {}).get("alignment_score_pct", 0)),
                    item["symbol"],
                )
            )
            completed_at = datetime.now(timezone.utc).replace(tzinfo=None)
            has_results = bool(signals)
            has_errors = bool(failures) or any(
                status["status"] in {"partial", "unavailable", "stale"} for status in provider_status
            )

            run.status = "completed_with_errors" if has_errors else "completed"
            if not has_results:
                run.status = "failed"
                run.error_message = "No provider returned usable daily market data."
            run.completed_at = completed_at
            run.total_symbols = total_symbols
            run.scanned_symbols = len(signals)
            run.failed_symbols_count = len(failures)
            run.provider_status = provider_status
            run.signals = signals
            run.failures = failures
            db.commit()
        except Exception as exc:
            db.rollback()
            run = db.get(SignalScanRun, run_id)
            if run is not None:
                run.status = "failed"
                run.error_message = str(exc)
                run.completed_at = datetime.now(timezone.utc).replace(tzinfo=None)
                db.commit()
            logger.exception("Signal scan %s failed", run_id)
        finally:
            db.close()

    def _score_histories(self, histories: list[AssetHistory], failures: list[dict]) -> list[dict]:
        scored: list[dict] = []
        for item in histories:
            try:
                scored.append(self._score_history(item).model_dump(mode="json"))
            except (TypeError, ValueError, KeyError) as exc:
                failures.append(
                    {
                        "symbol": item.symbol,
                        "market": item.market,
                        "data_source": item.data_source,
                        "reason": f"Signal calculation failed: {exc}",
                    }
                )
        return scored

    def _score_history(self, item: AssetHistory) -> TradingSignal:
        bars = item.bars.copy()
        if bars.empty:
            return self._insufficient_data(item, "No daily candles were returned.")

        bars["adjusted_close"] = pd.to_numeric(
            bars.get("adjusted_close", bars["close"]), errors="coerce"
        )
        bars = bars.dropna(subset=["adjusted_close"])
        bars = bars[bars["adjusted_close"] > 0].sort_values("date")
        if len(bars) < 50:
            return self._insufficient_data(item, f"Only {len(bars)} valid daily candles; 50 are required.")

        closes = bars["adjusted_close"].astype(float)
        current_close = float(bars.iloc[-1]["close"])
        sma_20 = float(closes.tail(20).mean())
        sma_50 = float(closes.tail(50).mean())
        momentum_20d = float((closes.iloc[-1] / closes.iloc[-21] - 1) * 100)
        rsi_14 = self._rsi(closes)
        trend = "UP" if sma_20 > sma_50 else "DOWN" if sma_20 < sma_50 else "FLAT"
        bullish_votes = int(sma_20 > sma_50) + int(momentum_20d > 0) + int(50 <= rsi_14 <= 70)
        bearish_votes = int(sma_20 < sma_50) + int(momentum_20d < 0) + int(30 <= rsi_14 < 50)

        if bullish_votes == 3:
            action = "BUY"
            score = 100
            explanation = (
                "BUY: 20-day average is above the 50-day average, 20-day momentum is positive, "
                "and RSI is between 50 and 70."
            )
        elif bearish_votes == 3:
            action = "SELL"
            score = 100
            explanation = (
                "SELL: 20-day average is below the 50-day average, 20-day momentum is negative, "
                "and RSI is below 50 without being oversold."
            )
        else:
            action = "WAIT"
            direction_votes = max(bullish_votes, bearish_votes)
            score = round(direction_votes / 3 * 100)
            explanation = (
                f"WAIT: the daily rules are not fully aligned "
                f"(bullish checks {bullish_votes}/3, bearish checks {bearish_votes}/3)."
            )

        return TradingSignal(
            symbol=item.symbol,
            display_name=item.display_name,
            market=item.market,
            asset_class=item.asset_class,
            action=action,
            price=current_close,
            quote_currency=item.quote_currency,
            data_as_of=item.data_as_of,
            data_source=item.data_source,
            evidence=SignalEvidence(
                moving_average_trend=trend,
                momentum_20d_pct=round(momentum_20d, 4),
                rsi_14=round(rsi_14, 2),
                alignment_score_pct=score,
                explanation=explanation,
            ),
        )

    def _insufficient_data(self, item: AssetHistory, explanation: str) -> TradingSignal:
        return TradingSignal(
            symbol=item.symbol,
            display_name=item.display_name,
            market=item.market,
            asset_class=item.asset_class,
            action="INSUFFICIENT_DATA",
            price=None,
            quote_currency=item.quote_currency,
            data_as_of=item.data_as_of,
            data_source=item.data_source,
            evidence=None,
            status_reason=explanation,
        )

    def _rsi(self, closes: pd.Series) -> float:
        changes = closes.diff().dropna().tail(14)
        gains = changes.clip(lower=0).mean()
        losses = -changes.clip(upper=0).mean()
        if losses == 0:
            return 50.0 if gains == 0 else 100.0
        relative_strength = gains / losses
        return float(100 - (100 / (1 + relative_strength)))

    def _provider_status(self, batch: ProviderBatch) -> dict:
        failed = len(batch.failures)
        scanned = len(batch.histories)
        status = "ok"
        if scanned == 0:
            status = "stale" if batch.detail and "old" in batch.detail.lower() else "unavailable"
        elif failed:
            status = "partial"
        return {
            "provider": batch.provider,
            "market": batch.market,
            "status": status,
            "as_of": batch.as_of,
            "last_successful_update": batch.last_successful_update,
            "symbols_total": batch.total_symbols,
            "symbols_scanned": scanned,
            "symbols_failed": failed,
            "detail": batch.detail,
        }

    def _serialize_failures(self, failures: list[ProviderFailure]) -> list[dict]:
        return [
            {
                "symbol": failure.symbol,
                "market": failure.market,
                "data_source": failure.data_source,
                "reason": failure.reason,
            }
            for failure in failures
        ]

    def _run_yfinance_fallback(
        self,
        failures: list[ProviderFailure],
    ) -> tuple[list[dict], list[dict], dict | None]:
        candidates = [
            item for item in failures
            if item.market in {"NSE", "BSE"} and item.symbol.endswith((".NS", ".BO"))
        ][:self._yfinance_fallback.max_requests_per_scan]
        if not candidates:
            return [], [], None

        signals: list[dict] = []
        fallback_failures: list[dict] = []
        successful = 0
        for item in candidates:
            try:
                history = self._yfinance_fallback.fetch_history(item.symbol, item.market)
                history = history.rename(columns={"Adj Close": "adjusted_close"})
                asset = AssetHistory(
                    symbol=item.symbol,
                    display_name=item.symbol.rsplit(".", 1)[0],
                    market=item.market,
                    asset_class="equity",
                    quote_currency="INR",
                    data_source=self._yfinance_fallback.provider_name,
                    data_as_of=history.iloc[-1]["date"].isoformat(),
                    bars=history,
                )
                signals.append(self._score_history(asset).model_dump(mode="json"))
                successful += 1
            except Exception as exc:
                logger.warning("yfinance fallback failed for %s: %s", item.symbol, exc)
                fallback_failures.append(
                    {
                        "symbol": item.symbol,
                        "market": item.market,
                        "data_source": self._yfinance_fallback.provider_name,
                        "reason": str(exc),
                    }
                )
        now = datetime.now(timezone.utc)
        status = {
            "provider": self._yfinance_fallback.provider_name,
            "market": "NSE + BSE fallback",
            "status": "ok" if successful and not fallback_failures else "partial" if successful else "unavailable",
            "as_of": max(
                (item["data_as_of"] for item in signals if item.get("data_as_of")),
                default=None,
            ),
            "last_successful_update": now if successful else None,
            "symbols_total": len(candidates),
            "symbols_scanned": successful,
            "symbols_failed": len(fallback_failures),
            "detail": "Capped at 20 individual requests per scan; personal-use fallback.",
        }
        return signals, fallback_failures, status


signal_scanner_service = SignalScannerService()
