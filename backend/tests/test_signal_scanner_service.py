from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pandas as pd

from app.services.market_data_providers import (
    AssetHistory,
    BinancePublicProvider,
    ProviderBatch,
    ProviderFailure,
    TejBazaarProvider,
)
from app.services.signal_scanner_service import SignalScannerService


def _history(closes: list[float], symbol: str = "TEST.NS") -> AssetHistory:
    dates = pd.bdate_range(end=date.today(), periods=len(closes))
    bars = pd.DataFrame(
        {
            "date": dates.date,
            "open": closes,
            "high": closes,
            "low": closes,
            "close": closes,
            "volume": [1000.0] * len(closes),
            "adjusted_close": closes,
        }
    )
    return AssetHistory(
        symbol=symbol,
        display_name=symbol,
        market="NSE",
        asset_class="equity",
        quote_currency="INR",
        data_source="TejHQ test",
        data_as_of=date.today().isoformat(),
        bars=bars,
    )


def test_daily_signal_requires_aligned_trend_momentum_and_rsi() -> None:
    scanner = SignalScannerService()
    rising = [100.0 + 0.1 * index + (0.4 if index % 2 else 0) for index in range(60)]
    falling = [200.0 - 0.1 * index + (0.3 if index % 2 else 0) for index in range(60)]

    buy = scanner._score_history(_history(rising))
    sell = scanner._score_history(_history(falling, "TEST.BO"))

    assert buy.action == "BUY"
    assert buy.evidence is not None
    assert buy.evidence.alignment_score_pct == 100
    assert sell.action == "SELL"


def test_daily_signal_abstains_when_history_is_too_short() -> None:
    result = SignalScannerService()._score_history(_history([100.0 + index for index in range(30)]))

    assert result.action == "INSUFFICIENT_DATA"
    assert result.price is None
    assert "50 are required" in (result.status_reason or "")


def test_tej_provider_loads_only_latest_bhavcopy_equity_series(monkeypatch, tmp_path) -> None:
    provider = TejBazaarProvider(cache_dir=tmp_path)
    trading_date = date.today()
    history_dates = pd.bdate_range(end=trading_date, periods=60)
    history = pd.DataFrame(
        {
            "date": history_dates.date,
            "symbol": ["RELIANCE"] * len(history_dates),
            "name": ["Reliance Industries"] * len(history_dates),
            "series": ["EQ"] * len(history_dates),
            "open": [100.0] * len(history_dates),
            "high": [101.0] * len(history_dates),
            "low": [99.0] * len(history_dates),
            "close": [100.0] * len(history_dates),
            "volume": [1000] * len(history_dates),
            "adj_close": [100.0] * len(history_dates),
        }
    )
    monkeypatch.setattr(
        provider,
        "_get_json",
        lambda url, params=None: (
            {
                "trading_date": trading_date.isoformat(),
                "prices_published_at": datetime.now(timezone.utc).isoformat(),
            }
            if url.endswith("/v1/status")
            else {
                "data": [
                    {"symbol": "RELIANCE", "series": "EQ", "name": "Reliance Industries"},
                    {"symbol": "INVALID", "series": "INDEX", "name": "Not an equity"},
                ]
            }
        ),
    )
    monkeypatch.setattr(provider, "_load_adjusted_year", lambda exchange, year: history)

    result = provider.fetch_daily_universe()

    assert result.total_symbols == 1
    assert len(result.histories) == 1
    assert result.histories[0].symbol == "RELIANCE.NS"
    assert result.histories[0].bars.iloc[-1]["date"] == trading_date


def test_binance_provider_parses_closed_daily_candles_without_api_key(monkeypatch) -> None:
    provider = BinancePublicProvider()
    now = datetime.now(timezone.utc)
    opened = int((now - timedelta(days=2)).timestamp() * 1000)
    closed = opened + 86_400_000 - 1
    monkeypatch.setattr(
        provider,
        "_request_json",
        lambda path, params: [[opened, "10", "12", "9", "11", "100", closed, "1100", 10]],
    )

    history = provider._fetch_symbol_history({"symbol": "TESTUSDT", "quoteAsset": "USDT"})

    assert list(history.columns) == [
        "date", "open", "high", "low", "close", "volume", "adjusted_close"
    ]
    assert history.iloc[0]["close"] == 11.0
    assert history.iloc[0]["adjusted_close"] == 11.0


def test_provider_status_reports_missing_data_instead_of_dropping_symbols() -> None:
    batch = ProviderBatch(
        provider="Test provider",
        market="NSE",
        as_of=None,
        last_successful_update=None,
        total_symbols=1,
        detail="Catalog request failed.",
    )
    batch.failures.append(ProviderFailure("NSE universe", "NSE", "Test provider", "Catalog request failed."))

    status = SignalScannerService()._provider_status(batch)

    assert status["status"] == "unavailable"
    assert status["symbols_failed"] == 1
    assert status["detail"] == "Catalog request failed."
