from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import math
from threading import Lock

import pandas as pd
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import SessionLocal
from app.models.signal_scan import SignalScanRun
from app.schemas.signals import SignalEvidence, SignalScanResponse, SignalTradePlan, TradingSignal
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
_FAILED_SCAN_RETRY_INTERVAL = timedelta(minutes=15)
_ABANDONED_SCAN_TIMEOUT = timedelta(hours=2)
_SCAN_STRATEGY_VERSION = 2
_MAX_DAILY_CANDIDATES = 10
_SCAN_TIMEZONE = timezone(timedelta(hours=5, minutes=30))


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
            if latest and latest.strategy_version < _SCAN_STRATEGY_VERSION:
                latest.status = "failed"
                latest.error_message = "This scan used an older signal strategy and must be refreshed."
                latest.completed_at = now.replace(tzinfo=None)
                db.commit()
                latest = None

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
                    if latest.status == "failed" and now - completed_at < _FAILED_SCAN_RETRY_INTERVAL:
                        return latest, False
                    if (
                        latest.status != "failed"
                        and completed_at.astimezone(_SCAN_TIMEZONE).date()
                        == now.astimezone(_SCAN_TIMEZONE).date()
                    ):
                        return latest, False

            run = SignalScanRun(
                status="queued",
                strategy_version=_SCAN_STRATEGY_VERSION,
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
            strategy_version=run.strategy_version,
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
            scored_signals: list[dict] = []
            failures: list[dict] = []
            total_symbols = 0

            for provider in providers:
                batch = provider.fetch_daily_universe()
                total_symbols += batch.total_symbols
                scored_signals.extend(self._score_histories(batch.histories, failures))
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
                    scored_signals.extend(fallback_signals)
                    failures.extend(fallback_failures)
                    if fallback_status:
                        provider_status.append(fallback_status)

            signals = self._rank_candidates(scored_signals)
            completed_at = datetime.now(timezone.utc).replace(tzinfo=None)
            has_errors = bool(failures) or any(
                status["status"] in {"partial", "unavailable", "stale"} for status in provider_status
            )

            run.status = "completed_with_errors" if has_errors else "completed"
            if not scored_signals:
                run.status = "failed"
                run.error_message = "No provider returned usable daily market data."
            run.completed_at = completed_at
            run.total_symbols = total_symbols
            run.scanned_symbols = len(scored_signals)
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

    def _rank_candidates(self, signals: list[dict]) -> list[dict]:
        candidates = [
            signal for signal in signals
            if signal["action"] in {"BUY", "SELL"}
            and signal.get("strength")
            and signal.get("trade_plan")
        ]
        candidates.sort(
            key=lambda signal: (
                -int((signal.get("evidence") or {}).get("alignment_score_pct", 0)),
                -abs(float((signal.get("evidence") or {}).get("momentum_20d_pct", 0))),
                signal["symbol"],
            )
        )
        ranked = candidates[:_MAX_DAILY_CANDIDATES]
        for rank, signal in enumerate(ranked, start=1):
            signal["rank"] = rank
        return ranked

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
        bullish_votes = int(sma_20 > sma_50) + int(momentum_20d > 0) + int(50 < rsi_14 <= 70)
        bearish_votes = int(sma_20 < sma_50) + int(momentum_20d < 0) + int(30 <= rsi_14 < 50)

        if bullish_votes > bearish_votes and bullish_votes:
            action = "BUY"
            direction_votes = bullish_votes
        elif bearish_votes > bullish_votes and bearish_votes:
            action = "SELL"
            direction_votes = bearish_votes
        else:
            action = "WAIT"
            direction_votes = 0

        score = round(direction_votes / 3 * 100)
        strength = (
            "STRONG" if direction_votes == 3
            else "MILD" if direction_votes == 2
            else "WEAK" if direction_votes == 1
            else None
        )
        trade_plan = (
            self._trade_plan(bars, closes, current_close, action)
            if action in {"BUY", "SELL"}
            else None
        )
        explanation = (
            f"{action}: {direction_votes}/3 checks point in this direction; "
            f"bullish {bullish_votes}/3, bearish {bearish_votes}/3. "
            "Strength is rule alignment, not a win probability."
        )

        return TradingSignal(
            symbol=item.symbol,
            display_name=item.display_name,
            market=item.market,
            asset_class=item.asset_class,
            action=action,
            strength=strength,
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
            trade_plan=trade_plan,
        )

    def _trade_plan(
        self,
        bars: pd.DataFrame,
        adjusted_closes: pd.Series,
        current_close: float,
        action: str,
    ) -> SignalTradePlan:
        raw_close = pd.to_numeric(bars["close"], errors="coerce")
        raw_high = pd.to_numeric(bars["high"], errors="coerce")
        raw_low = pd.to_numeric(bars["low"], errors="coerce")
        adjustment = adjusted_closes / raw_close
        adjusted_high = raw_high * adjustment
        adjusted_low = raw_low * adjustment
        previous_close = adjusted_closes.shift(1)
        true_range = pd.concat(
            [
                adjusted_high - adjusted_low,
                (adjusted_high - previous_close).abs(),
                (adjusted_low - previous_close).abs(),
            ],
            axis=1,
        ).max(axis=1)
        atr_adjusted = float(true_range.tail(14).mean())
        current_adjusted_close = float(adjusted_closes.iloc[-1])
        atr = atr_adjusted / current_adjusted_close * current_close
        if not math.isfinite(atr) or atr <= 0 or current_close <= 0:
            raise ValueError("A positive 14-day volatility range is required for trade levels.")

        direction = 1 if action == "BUY" else -1
        entry_trigger = current_close + direction * 0.1 * atr
        stop_loss = entry_trigger - direction * 1.5 * atr
        target_1 = entry_trigger + direction * 1.5 * atr
        target_2 = entry_trigger + direction * 3 * atr
        entry_zone_low = current_close if action == "BUY" else current_close - 0.25 * atr
        entry_zone_high = current_close + 0.25 * atr if action == "BUY" else current_close
        if min(stop_loss, target_1, target_2, entry_zone_low, entry_zone_high) <= 0:
            raise ValueError("Calculated trade levels must remain above zero.")

        return SignalTradePlan(
            entry_zone_low=entry_zone_low,
            entry_trigger=entry_trigger,
            entry_zone_high=entry_zone_high,
            stop_loss=stop_loss,
            target_1=target_1,
            target_2=target_2,
            method=(
                "Previous close +/-0.1x 14-day ATR trigger; 0.25x ATR entry zone; "
                "1.5x ATR stop; targets at 1R and 2R."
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
