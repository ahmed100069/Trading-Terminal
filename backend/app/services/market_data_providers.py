from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
import logging
from pathlib import Path
import tempfile
from threading import Lock
from time import sleep, time
from typing import Protocol

import httpx
import pandas as pd

from app.core.config import settings

logger = logging.getLogger(__name__)

_HTTP_TIMEOUT = httpx.Timeout(45.0, connect=5.0)
_HISTORY_COLUMNS = ["date", "symbol", "name", "series", "open", "high", "low", "close", "volume", "adj_close"]


@dataclass(frozen=True)
class AssetHistory:
    symbol: str
    display_name: str
    market: str
    asset_class: str
    quote_currency: str
    data_source: str
    data_as_of: str
    bars: pd.DataFrame


@dataclass(frozen=True)
class ProviderFailure:
    symbol: str
    market: str
    data_source: str
    reason: str


@dataclass
class ProviderBatch:
    provider: str
    market: str
    as_of: str | None
    last_successful_update: datetime | None
    total_symbols: int
    histories: list[AssetHistory] = field(default_factory=list)
    failures: list[ProviderFailure] = field(default_factory=list)
    detail: str | None = None


class MarketDataProvider(Protocol):
    def fetch_daily_universe(self) -> ProviderBatch: ...


class TejBazaarProvider:
    provider_name = "TejHQ Tej Bazaar"
    api_base_url = "https://api.tejhq.dev"
    files_base_url = "https://data.tejhq.dev"

    def __init__(
        self,
        client: httpx.Client | None = None,
        cache_dir: Path | None = None,
    ) -> None:
        self._client = client or httpx.Client(timeout=_HTTP_TIMEOUT, follow_redirects=True)
        self._cache_dir = cache_dir or Path(tempfile.gettempdir()) / "trading-terminal-market-data"
        self._cache_dir.mkdir(parents=True, exist_ok=True)

    def fetch_daily_universe(self) -> ProviderBatch:
        batch = ProviderBatch(
            provider=self.provider_name,
            market="NSE + BSE",
            as_of=None,
            last_successful_update=None,
            total_symbols=0,
        )
        try:
            status = self._get_json(f"{self.api_base_url}/v1/status")
            as_of = date.fromisoformat(str(status["trading_date"]))
            batch.as_of = as_of.isoformat()
            published_at = status.get("prices_published_at") or status.get("generated_at")
            batch.last_successful_update = self._parse_timestamp(published_at)
            if date.today() - as_of > timedelta(days=7):
                batch.detail = f"Latest TejHQ trading date is {as_of.isoformat()}, more than 7 days old."
                return batch
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
            batch.detail = f"TejHQ status could not be verified: {exc}"
            batch.failures.append(
                ProviderFailure("NSE/BSE universe", "NSE + BSE", self.provider_name, batch.detail)
            )
            return batch

        for exchange in ("NSE", "BSE"):
            market = exchange
            try:
                snapshot = self._get_json(
                    f"{self.api_base_url}/v1/snapshot/{exchange.lower()}",
                    params={"date": as_of.isoformat()},
                )
                rows = snapshot.get("data")
                if not isinstance(rows, list):
                    raise ValueError("TejHQ snapshot did not contain a data list.")
                rows = [
                    row for row in rows
                    if isinstance(row, dict) and self._is_supported_series(exchange, row.get("series"))
                ]
                batch.total_symbols += len(rows)
                histories, failures = self._load_exchange_histories(exchange, as_of, rows)
                batch.histories.extend(histories)
                batch.failures.extend(failures)
            except (httpx.HTTPError, KeyError, TypeError, ValueError, OSError) as exc:
                batch.detail = f"{exchange} data could not be loaded: {exc}"
                batch.failures.append(
                    ProviderFailure(f"{exchange} universe", market, self.provider_name, batch.detail)
                )
                logger.warning("TejHQ %s universe request failed: %s", exchange, exc)

        if batch.total_symbols == 0 and not batch.detail:
            batch.detail = "TejHQ returned no supported NSE/BSE equities for the latest trading date."
        return batch

    def _load_exchange_histories(
        self,
        exchange: str,
        as_of: date,
        snapshot_rows: list[dict],
    ) -> tuple[list[AssetHistory], list[ProviderFailure]]:
        years = [year for year in (as_of.year - 1, as_of.year) if exchange != "BSE" or year >= 2024]
        frames = [self._load_adjusted_year(exchange, year) for year in years]
        history = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame(columns=_HISTORY_COLUMNS)
        if history.empty:
            raise ValueError("No adjusted daily history was returned.")

        history["date"] = pd.to_datetime(history["date"], errors="coerce").dt.date
        history = history.dropna(subset=["date", "symbol", "close"])
        cutoff = as_of - timedelta(days=430)
        history = history[(history["date"] >= cutoff) & (history["date"] <= as_of)]
        by_symbol = {str(symbol): rows for symbol, rows in history.groupby("symbol", sort=False)}
        market_histories: list[AssetHistory] = []
        failures: list[ProviderFailure] = []

        for snapshot_row in snapshot_rows:
            raw_symbol = str(snapshot_row.get("symbol") or "").strip().upper()
            symbol = f"{raw_symbol}.NS" if exchange == "NSE" else f"{raw_symbol}.BO"
            bars = by_symbol.get(raw_symbol)
            if bars is None or bars.empty:
                failures.append(
                    ProviderFailure(symbol, exchange, self.provider_name, "No adjusted daily history in the TejHQ dataset.")
                )
                continue
            bars = bars.sort_values("date").tail(260).copy()
            latest_bar = bars.iloc[-1]
            if latest_bar["date"] != as_of:
                failures.append(
                    ProviderFailure(
                        symbol,
                        exchange,
                        self.provider_name,
                        f"Historical file ends on {latest_bar['date']}; expected {as_of.isoformat()}.",
                    )
                )
                continue

            bars = bars.rename(columns={"adj_close": "adjusted_close"})
            market_histories.append(
                AssetHistory(
                    symbol=symbol,
                    display_name=str(snapshot_row.get("name") or raw_symbol),
                    market=exchange,
                    asset_class="equity",
                    quote_currency="INR",
                    data_source=self.provider_name,
                    data_as_of=as_of.isoformat(),
                    bars=bars[["date", "open", "high", "low", "close", "volume", "adjusted_close"]],
                )
            )
        return market_histories, failures

    def _load_adjusted_year(self, exchange: str, year: int) -> pd.DataFrame:
        filename = f"{exchange.lower()}_{year}.parquet"
        cache_path = self._cache_dir / filename
        cached_is_fresh = cache_path.exists() and (
            year < date.today().year or time() - cache_path.stat().st_mtime < 6 * 60 * 60
        )
        if not cached_is_fresh:
            url = f"{self.files_base_url}/prices_adjusted/{filename}"
            try:
                content = self._get_bytes(url)
                temporary_path = cache_path.with_suffix(".parquet.tmp")
                temporary_path.write_bytes(content)
                temporary_path.replace(cache_path)
            except (httpx.HTTPError, OSError):
                if not cache_path.exists():
                    raise
                logger.warning("Using cached TejHQ parquet after a download failure: %s", filename)
        return pd.read_parquet(cache_path, columns=_HISTORY_COLUMNS)

    def _get_json(self, url: str, params: dict[str, str] | None = None) -> dict:
        response = self._request(url, params=params)
        payload = response.json()
        if not isinstance(payload, dict):
            raise ValueError("Provider returned an unexpected JSON response.")
        return payload

    def _get_bytes(self, url: str) -> bytes:
        return self._request(url).content

    def _request(
        self,
        url: str,
        params: dict[str, str] | None = None,
    ) -> httpx.Response:
        last_error: httpx.HTTPError | None = None
        for attempt in range(3):
            try:
                response = self._client.get(url, params=params)
                if response.status_code == 429 or response.status_code >= 500:
                    retry_after = response.headers.get("Retry-After")
                    delay = min(float(retry_after), 30.0) if retry_after and retry_after.isdigit() else 0.5 * (2 ** attempt)
                    if attempt < 2:
                        sleep(delay)
                        continue
                response.raise_for_status()
                return response
            except httpx.HTTPError as exc:
                last_error = exc
                if attempt < 2:
                    sleep(0.5 * (2 ** attempt))
        if last_error:
            raise last_error
        raise httpx.HTTPError(f"Request failed for {url}")

    def _parse_timestamp(self, value: str | None) -> datetime | None:
        if not value:
            return None
        timestamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if timestamp.tzinfo is None:
            return timestamp.replace(tzinfo=timezone.utc)
        return timestamp.astimezone(timezone.utc)

    def _is_supported_series(self, exchange: str, series: object) -> bool:
        supported = {"EQ", "BE", "BZ"} if exchange == "NSE" else {"A", "B", "T"}
        return str(series or "").upper() in supported


class BinancePublicProvider:
    provider_name = "Binance Spot Market Data"
    _request_spacing_seconds = 0.1

    def __init__(
        self,
        client: httpx.Client | None = None,
        max_workers: int = 8,
    ) -> None:
        self._client = client or httpx.Client(
            base_url=settings.binance_rest_base_url.rstrip("/"),
            timeout=httpx.Timeout(12.0, connect=3.0),
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
        )
        self._max_workers = max_workers
        self._rate_lock = Lock()
        self._next_request_at = 0.0
        self._exchange_info_cache: tuple[float, list[dict]] | None = None
        self._klines_cache: dict[str, tuple[float, list[list]]] = {}

    def fetch_daily_universe(self) -> ProviderBatch:
        batch = ProviderBatch(
            provider=self.provider_name,
            market="Binance Spot",
            as_of=None,
            last_successful_update=None,
            total_symbols=0,
        )
        try:
            symbols = self._get_trading_symbols()
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
            batch.detail = f"Binance symbol catalog could not be loaded: {exc}"
            batch.failures.append(
                ProviderFailure("Binance spot universe", "Binance Spot", self.provider_name, batch.detail)
            )
            return batch

        batch.total_symbols = len(symbols)
        fetched_at = datetime.now(timezone.utc)
        batch.last_successful_update = fetched_at
        batch.as_of = None
        with ThreadPoolExecutor(max_workers=self._max_workers) as pool:
            futures = {pool.submit(self._fetch_symbol_history, item): item for item in symbols}
            for future in as_completed(futures):
                item = futures[future]
                symbol = str(item.get("symbol") or "")
                try:
                    history = future.result()
                    if history.empty:
                        raise ValueError("Binance returned no closed daily candles.")
                    latest_date = history.iloc[-1]["date"].isoformat()
                    if batch.as_of is None or latest_date > batch.as_of:
                        batch.as_of = latest_date
                    batch.histories.append(
                        AssetHistory(
                            symbol=symbol,
                            display_name=symbol,
                            market="Binance Spot",
                            asset_class="crypto",
                            quote_currency=str(item.get("quoteAsset") or ""),
                            data_source=self.provider_name,
                            data_as_of=latest_date,
                            bars=history,
                        )
                    )
                except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
                    batch.failures.append(
                        ProviderFailure(symbol, "Binance Spot", self.provider_name, str(exc))
                    )
                except Exception as exc:
                    logger.exception("Unexpected Binance candle failure for %s", symbol)
                    batch.failures.append(
                        ProviderFailure(symbol, "Binance Spot", self.provider_name, f"Unexpected response error: {exc}")
                    )
        return batch

    def _get_trading_symbols(self) -> list[dict]:
        if self._exchange_info_cache and time() - self._exchange_info_cache[0] < 6 * 60 * 60:
            return self._exchange_info_cache[1]
        payload = self._request_json("/api/v3/exchangeInfo", {"permissions": "SPOT"})
        symbols = payload.get("symbols")
        if not isinstance(symbols, list):
            raise ValueError("Binance exchange information did not contain symbols.")
        active = [
            item for item in symbols
            if isinstance(item, dict)
            and item.get("status") == "TRADING"
            and item.get("isSpotTradingAllowed", True)
        ]
        self._exchange_info_cache = (time(), active)
        return active

    def _fetch_symbol_history(self, item: dict) -> pd.DataFrame:
        symbol = str(item["symbol"])
        cached = self._klines_cache.get(symbol)
        if cached and time() - cached[0] < 6 * 60 * 60:
            rows = cached[1]
        else:
            payload = self._request_json(
                "/api/v3/klines",
                {"symbol": symbol, "interval": "1d", "limit": 260},
            )
            if not isinstance(payload, list):
                raise ValueError("Binance klines response was not a list.")
            rows = payload
            self._klines_cache[symbol] = (time(), rows)

        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
        parsed = []
        for row in rows:
            if not isinstance(row, list) or len(row) < 7 or int(row[6]) >= now_ms:
                continue
            parsed.append(
                {
                    "date": datetime.fromtimestamp(int(row[0]) / 1000, tz=timezone.utc).date(),
                    "open": float(row[1]),
                    "high": float(row[2]),
                    "low": float(row[3]),
                    "close": float(row[4]),
                    "volume": float(row[5]),
                    "adjusted_close": float(row[4]),
                }
            )
        return pd.DataFrame(parsed).tail(260)

    def _request_json(self, path: str, params: dict[str, str | int]) -> dict | list:
        last_error: httpx.HTTPError | None = None
        for attempt in range(3):
            self._throttle_request()
            try:
                response = self._client.get(path, params=params)
                if response.status_code in {418, 429}:
                    retry_after = response.headers.get("Retry-After")
                    delay = min(float(retry_after), 60.0) if retry_after and retry_after.isdigit() else 2.0 ** (attempt + 1)
                    if attempt < 2:
                        sleep(delay)
                        continue
                if response.status_code >= 500 and attempt < 2:
                    sleep(0.5 * (2 ** attempt))
                    continue
                response.raise_for_status()
                return response.json()
            except httpx.HTTPError as exc:
                last_error = exc
                if attempt < 2:
                    sleep(0.5 * (2 ** attempt))
        if last_error:
            raise last_error
        raise httpx.HTTPError(f"Request failed for {path}")

    def _throttle_request(self) -> None:
        with self._rate_lock:
            now = time()
            delay = max(0.0, self._next_request_at - now)
            self._next_request_at = max(now, self._next_request_at) + self._request_spacing_seconds
        if delay:
            sleep(delay)


class YahooFinanceFallbackProvider:
    provider_name = "Yahoo Finance via yfinance"
    _minimum_request_spacing_seconds = 1.0
    max_requests_per_scan = 20

    def __init__(self) -> None:
        self._cache: dict[str, tuple[float, pd.DataFrame]] = {}
        self._lock = Lock()
        self._next_request_at = 0.0
        self._request_count = 0

    def begin_scan(self) -> None:
        with self._lock:
            self._next_request_at = 0.0
            self._request_count = 0

    def fetch_history(self, symbol: str, market: str) -> pd.DataFrame:
        cached = self._cache.get(symbol)
        if cached and time() - cached[0] < 24 * 60 * 60:
            return cached[1].copy()

        with self._lock:
            if self._request_count >= self.max_requests_per_scan:
                raise ValueError("The per-scan yfinance fallback limit has been reached.")
            delay = max(0.0, self._next_request_at - time())
            self._next_request_at = max(time(), self._next_request_at) + self._minimum_request_spacing_seconds
            self._request_count += 1
        if delay:
            sleep(delay)

        import yfinance

        yahoo_symbol = symbol if symbol.endswith((".NS", ".BO")) else f"{symbol}.{market}"
        frame = yfinance.Ticker(yahoo_symbol).history(
            period="2y",
            interval="1d",
            auto_adjust=False,
            timeout=15,
            raise_errors=True,
        )
        if frame.empty:
            raise ValueError(f"yfinance returned no daily history for {yahoo_symbol}.")
        frame = frame.rename(
            columns={
                "Open": "open",
                "High": "high",
                "Low": "low",
                "Close": "close",
                "Volume": "volume",
                "Adj Close": "adjusted_close",
            }
        )
        frame["date"] = pd.to_datetime(frame.index, utc=True).date
        if "adjusted_close" not in frame:
            frame["adjusted_close"] = frame["close"]
        history = frame[["date", "open", "high", "low", "close", "volume", "adjusted_close"]].dropna(subset=["close"])
        self._cache[symbol] = (time(), history)
        return history.copy()
