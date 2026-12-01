import type {
  AssetSearchResult,
  Candle,
  DashboardQuery,
  DashboardResponse,
  ManualPaperTradeRequest,
  ManualPaperTradeResponse,
  MarketInterval,
  MarketOverview,
  MarketSession,
  OrderBook,
  PaperTradingRequest,
  PaperTradingResponse,
  PaperPosition,
  PaperTrade,
  RecentTrade,
  TradeReviewRequest,
  WatchlistItem,
} from "../types/trading";
import type { SignalScan } from "../types/signals";
import { getSupabaseAccessToken } from "../lib/supabase";

// Production requests go through Vercel's /api rewrite to the Render backend.
// Local development keeps using the local FastAPI server unless explicitly overridden.
const API_BASE_URL = import.meta.env.PROD
  ? "/api"
  : (import.meta.env.VITE_API_BASE_URL ?? "http://127.0.0.1:8000/api");

// Pace request starts while allowing slow requests to overlap instead of
// serializing responses.
const API_REQUEST_SPACING_MS = 300;
const API_GET_CACHE_TTL_MS = 10_000;
const API_429_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000];
const API_REQUEST_TIMEOUT_MS = 30_000;
let apiRequestQueue: Promise<void> = Promise.resolve();
let nextApiRequestAt = 0;
const inFlightGetRequests = new Map<string, Promise<Response>>();
const cachedGetResponses = new Map<string, { expiresAt: number; response: Response }>();
let getCacheGeneration = 0;

const BINANCE_CANDLE_CACHE_TTL_MS = 15_000;
const cachedBinanceCandles = new Map<string, { expiresAt: number; candles: Candle[] }>();
const inFlightBinanceCandles = new Map<string, Promise<Candle[]>>();

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function scheduleApiRequest<T>(operation: () => Promise<T>): Promise<T> {
  const startSlot = apiRequestQueue.then(async () => {
    const spacing = Math.max(0, nextApiRequestAt - Date.now());
    if (spacing > 0) await wait(spacing);
    nextApiRequestAt = Date.now() + API_REQUEST_SPACING_MS;
  });
  apiRequestQueue = startSlot.then(() => undefined, () => undefined);
  return startSlot.then(operation);
}

async function isCloudflareChallenge(response: Response): Promise<boolean> {
  if (response.headers.get("cf-mitigated")?.toLowerCase() === "challenge") {
    return true;
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/html")) {
    return false;
  }

  if (response.headers.get("server")?.toLowerCase().includes("cloudflare")) {
    return true;
  }

  const body = await response.clone().text();
  return body.includes("window._cf_chl_opt")
    || body.includes("Performing security verification")
    || body.includes("Enable JavaScript and cookies to continue");
}

async function fetchWithRateLimitRetry(url: string, init: RequestInit): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const canRetry = method === "GET" || method === "HEAD";
  for (let attempt = 0; ; attempt += 1) {
    const response = await scheduleApiRequest(() => {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS);
      const abortFromCaller = () => controller.abort();
      init.signal?.addEventListener("abort", abortFromCaller, { once: true });
      if (init.signal?.aborted) controller.abort();
      return fetch(url, { ...init, signal: controller.signal }).finally(() => {
        window.clearTimeout(timeoutId);
        init.signal?.removeEventListener("abort", abortFromCaller);
      });
    });
    if (
      response.status !== 429
      || !canRetry
      || attempt >= API_429_RETRY_DELAYS_MS.length
      || await isCloudflareChallenge(response)
    ) {
      return response;
    }

    const retryAfterHeader = response.headers.get("Retry-After");
    const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN;
    const retryAfterDate = retryAfterHeader ? Date.parse(retryAfterHeader) : Number.NaN;
    const retryAfterMs = Number.isFinite(retryAfterSeconds)
      ? retryAfterSeconds * 1_000
      : Number.isFinite(retryAfterDate)
        ? retryAfterDate - Date.now()
        : Number.NaN;
    const delay = Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(retryAfterMs, 60_000)
      : API_429_RETRY_DELAYS_MS[attempt] * (0.8 + Math.random() * 0.4);
    await wait(delay);
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const accessToken = await getSupabaseAccessToken();
  const init: RequestInit = {
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(options?.headers ?? {}),
    },
    ...options,
  };
  const url = `${API_BASE_URL}${path}`;
  const method = (init.method ?? "GET").toUpperCase();
  let response: Response;
  if (method === "GET" || method === "HEAD") {
    const key = `${method}:${url}:${accessToken ?? "anonymous"}`;
    const cached = cachedGetResponses.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return (await cached.response.clone().json()) as T;
    }
    if (cached) cachedGetResponses.delete(key);

    const cacheGeneration = getCacheGeneration;
    let pending = inFlightGetRequests.get(key);
    if (!pending) {
      pending = fetchWithRateLimitRetry(url, init);
      inFlightGetRequests.set(key, pending);
      void pending.finally(() => inFlightGetRequests.delete(key)).catch(() => undefined);
    }
    // Each consumer needs its own unread response body.
    response = (await pending).clone();
    if (response.ok && cacheGeneration === getCacheGeneration) {
      if (cachedGetResponses.size >= 100) {
        const oldestKey = cachedGetResponses.keys().next().value;
        if (oldestKey) cachedGetResponses.delete(oldestKey);
      }
      cachedGetResponses.set(key, {
        expiresAt: Date.now() + API_GET_CACHE_TTL_MS,
        response: response.clone(),
      });
    }
  } else {
    response = await fetchWithRateLimitRetry(url, init);
  }

  if (!response.ok) {
    if (response.status === 429 && await isCloudflareChallenge(response)) {
      const rayId = response.headers.get("cf-ray");
      const raySuffix = rayId ? ` Cloudflare Ray ID: ${rayId}.` : "";
      throw new Error(
        `The API host returned a Cloudflare security challenge instead of market data. ` +
        `This request cannot be fixed by retrying; the API host's security rule needs attention.${raySuffix}`,
      );
    }

    const errorPayload = await response.json().catch(() => null);
    if (response.status === 429) {
      throw new Error(errorPayload?.detail ?? "The market service is temporarily busy. Requests were retried; please try again shortly.");
    }
    throw new Error(errorPayload?.detail ?? `Request failed with status ${response.status}`);
  }

  if (method !== "GET" && method !== "HEAD") {
    getCacheGeneration += 1;
    cachedGetResponses.clear();
  }

  return (await response.json()) as T;
}

export function fetchDashboardSummary(query: DashboardQuery): Promise<DashboardResponse> {
  const params = new URLSearchParams({
    symbol: query.symbol,
    strategy: query.strategy,
    weeks: String(query.weeks),
    initial_cash: String(query.initial_cash),
    cash_per_trade: String(query.cash_per_trade),
  });

  return request<DashboardResponse>(`/dashboard/summary?${params.toString()}`);
}

export function fetchCandles(symbol: string, interval: MarketInterval, limit = 300): Promise<Candle[]> {
  // Crypto charts can load directly from the same Binance market used by the
  // chart stream. This keeps the chart independent from an unavailable or
  // sleeping application backend; backend candles remain the fallback for
  // pairs Binance does not list.
  if (!symbol.includes(".")) {
    return fetchBinanceCandles(symbol, interval, limit).catch(() =>
      request<Candle[]>(`/market/${symbol}/candles?interval=${encodeURIComponent(interval)}&limit=${limit}`),
    );
  }

  const params = new URLSearchParams({
    interval,
    limit: String(limit),
  });

  return request<Candle[]>(`/market/${symbol}/candles?${params.toString()}`);
}

async function fetchBinanceCandles(symbol: string, interval: MarketInterval, limit: number): Promise<Candle[]> {
  const params = new URLSearchParams({
    symbol: symbol.toUpperCase(),
    interval,
    limit: String(Math.min(Math.max(limit, 1), 1000)),
  });
  const baseUrl = import.meta.env.VITE_BINANCE_REST_BASE_URL ?? "https://data-api.binance.vision";
  const key = `${baseUrl}:${symbol.toUpperCase()}:${interval}:${limit}`;
  const cached = cachedBinanceCandles.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.candles;
  }

  let pending = inFlightBinanceCandles.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(`${baseUrl}/api/v3/klines?${params.toString()}`, {
        signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Binance candles request failed with status ${response.status}`);
      }

      const rows = await response.json() as unknown[][];
      const candles = rows.map((row) => {
        const openTime = Number(row[0]);
        const closeTime = Number(row[6]);
        return {
          open_time: new Date(openTime).toISOString(),
          close_time: new Date(closeTime).toISOString(),
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          volume: Number(row[5]),
          quote_volume: Number(row[7]),
          trade_count: Number(row[8]),
          is_closed: closeTime <= Date.now(),
        };
      });
      if (cachedBinanceCandles.size >= 30) {
        const oldestKey = cachedBinanceCandles.keys().next().value;
        if (oldestKey) cachedBinanceCandles.delete(oldestKey);
      }
      cachedBinanceCandles.set(key, {
        expiresAt: Date.now() + BINANCE_CANDLE_CACHE_TTL_MS,
        candles,
      });
      return candles;
    })();
    inFlightBinanceCandles.set(key, pending);
    void pending.finally(() => inFlightBinanceCandles.delete(key)).catch(() => undefined);
  }
  return pending;
}

export function fetchMarketOverview(symbol: string): Promise<MarketOverview> {
  return request<MarketOverview>(`/market/${symbol}/overview`);
}

export function fetchMarketSession(symbol: string): Promise<MarketSession> {
  return request<MarketSession>(`/market/${symbol}/session`);
}

export function fetchOrderBook(symbol: string, limit = 12): Promise<OrderBook> {
  const params = new URLSearchParams({ limit: String(limit) });
  return request<OrderBook>(`/market/${symbol}/depth?${params.toString()}`);
}

export function fetchRecentTrades(symbol: string, limit = 25): Promise<RecentTrade[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  return request<RecentTrade[]>(`/market/${symbol}/recent-trades?${params.toString()}`);
}

export function fetchWatchlist(symbols?: string[]): Promise<WatchlistItem[]> {
  if (symbols?.length === 0) {
    return Promise.resolve([]);
  }

  const params = new URLSearchParams();
  if (symbols && symbols.length > 0) {
    params.set("symbols", symbols.join(","));
  }

  const path = params.toString() ? `/market/watchlist?${params.toString()}` : "/market/watchlist";
  return request<WatchlistItem[]>(path);
}

export function fetchAssetSearch(query: string, limit = 8): Promise<AssetSearchResult[]> {
  const params = new URLSearchParams({
    query,
    limit: String(limit),
  });

  return request<AssetSearchResult[]>(`/market/search?${params.toString()}`);
}

export function fetchLatestSignalScan(): Promise<SignalScan | null> {
  return request<SignalScan | null>("/signals/latest");
}

export function startDailySignalScan(): Promise<SignalScan> {
  return request<SignalScan>("/signals/scan", { method: "POST" });
}

export function syncPaperTrading(payload: PaperTradingRequest): Promise<PaperTradingResponse> {
  return request<PaperTradingResponse>("/paper-trading/sync", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchPaperPositions(symbol?: string, strategy?: string): Promise<PaperPosition[]> {
  const params = new URLSearchParams();
  if (symbol) {
    params.set("symbol", symbol);
  }
  if (strategy) {
    params.set("strategy", strategy);
  }

  const path = params.toString() ? `/paper-trading/positions?${params.toString()}` : "/paper-trading/positions";
  return request<PaperPosition[]>(path);
}

export function updatePaperPositionReview(positionId: number, reviewNote: string): Promise<PaperPosition> {
  const payload: TradeReviewRequest = { review_note: reviewNote };
  return request<PaperPosition>(`/paper-trading/positions/${positionId}/review`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function fetchPaperTrades(symbol?: string, strategy?: string): Promise<PaperTrade[]> {
  const params = new URLSearchParams();
  if (symbol) {
    params.set("symbol", symbol);
  }
  if (strategy) {
    params.set("strategy", strategy);
  }

  const path = params.toString() ? `/paper-trading/trades?${params.toString()}` : "/paper-trading/trades";
  return request<PaperTrade[]>(path);
}

export function executeManualPaperTrade(payload: ManualPaperTradeRequest): Promise<ManualPaperTradeResponse> {
  return request<ManualPaperTradeResponse>("/paper-trading/manual", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
