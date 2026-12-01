import { useEffect, useMemo, useState } from "react";

import { Panel } from "../components/Panel";
import { fetchLatestSignalScan, startDailySignalScan } from "../services/api";
import type { SignalAction, SignalScan, SignalStrength, TradingSignal } from "../types/signals";

const CURRENT_SIGNAL_STRATEGY_VERSION = 2;

function istDate(value: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function isScanStale(scan: SignalScan | null): boolean {
  if (!scan || (scan.strategy_version ?? 0) < CURRENT_SIGNAL_STRATEGY_VERSION) return true;
  if (scan.status === "failed") {
    return !!scan.completed_at && Date.now() - Date.parse(scan.completed_at) >= 15 * 60 * 1000;
  }
  if (!scan.completed_at || !["completed", "completed_with_errors"].includes(scan.status)) return false;
  return istDate(scan.completed_at) !== istDate(new Date().toISOString());
}

function formatPrice(signal: TradingSignal): string {
  if (signal.price === null) return "—";
  const maximumFractionDigits = signal.quote_currency === "INR" ? 2 : 8;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits }).format(signal.price);
}

function formatLevel(value: number, quoteCurrency: string): string {
  const maximumFractionDigits = quoteCurrency === "INR" ? 2 : 8;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits }).format(value);
}

function formatDate(value: string | null): string {
  if (!value) return "Not available";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function actionStyle(action: SignalAction): string {
  if (action === "BUY") return "bg-leaf/10 text-leaf-700";
  if (action === "SELL") return "bg-ruby/10 text-ruby-700";
  if (action === "INSUFFICIENT_DATA") return "bg-amber-100 text-amber-800";
  return "bg-ink/5 text-ink/60";
}

function strengthStyle(strength: SignalStrength | null | undefined): string {
  if (strength === "STRONG") return "bg-leaf/10 text-leaf-700";
  if (strength === "MILD") return "bg-amber-100 text-amber-800";
  if (strength === "WEAK") return "bg-ink/5 text-ink/60";
  return "bg-ink/5 text-ink/45";
}

export function SignalsPage() {
  const [scan, setScan] = useState<SignalScan | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<SignalAction | "ALL">("ALL");
  const [strengthFilter, setStrengthFilter] = useState<SignalStrength | "ALL">("ALL");
  const [marketFilter, setMarketFilter] = useState("ALL");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        let latest = await fetchLatestSignalScan();
        if (isScanStale(latest)) latest = await startDailySignalScan();
        if (!cancelled) setScan(latest);
      } catch (requestError) {
        if (!cancelled) setError(requestError instanceof Error ? requestError.message : "Could not load signal scan.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!scan || !["queued", "running"].includes(scan.status)) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void fetchLatestSignalScan()
        .then((latest) => {
          if (!cancelled && latest) setScan(latest);
        })
        .catch((requestError) => {
          if (!cancelled) setError(requestError instanceof Error ? requestError.message : "Could not refresh scan status.");
        });
    }, 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [scan?.status]);

  async function handleStartScan() {
    setStarting(true);
    setError(null);
    try {
      setScan(await startDailySignalScan());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not start the daily scan.");
    } finally {
      setStarting(false);
    }
  }

  const marketOptions = useMemo(
    () => [...new Set((scan?.signals ?? []).map((signal) => signal.market))].sort(),
    [scan?.signals],
  );
  const visibleSignals = useMemo(
    () => (scan?.signals ?? []).filter((signal) =>
      (actionFilter === "ALL" || signal.action === actionFilter)
      && (strengthFilter === "ALL" || signal.strength === strengthFilter)
      && (marketFilter === "ALL" || signal.market === marketFilter),
    ),
    [scan?.signals, actionFilter, strengthFilter, marketFilter],
  );
  const isRunning = scan?.status === "queued" || scan?.status === "running";
  const canStartScan = isScanStale(scan);

  return (
    <main className="mx-auto min-h-[calc(100vh-72px)] max-w-[1480px] px-4 py-7 sm:px-6 lg:px-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-leaf">Trading Terminal</p>
          <h1 className="mt-2 font-display text-3xl text-ink">Today&apos;s Ranked Setups</h1>
          <p className="mt-2 max-w-3xl text-sm text-ink/60">
            Up to 10 BUY and informational short setups ranked by daily indicator agreement.
            The backend scan is scheduled for 08:30 IST; no orders are placed.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleStartScan()}
          disabled={loading || starting || isRunning || !canStartScan}
          className="rounded-xl bg-leaf px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-leaf-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isRunning ? "Scan in progress…" : starting ? "Starting…" : canStartScan ? "Run daily scan" : "Daily scan complete"}
        </button>
      </div>

      {error ? <p role="alert" className="mb-4 rounded-xl border border-ruby/20 bg-ruby/5 px-4 py-3 text-sm text-ruby-700">{error}</p> : null}
      {scan?.error_message ? <p role="alert" className="mb-4 rounded-xl border border-ruby/20 bg-ruby/5 px-4 py-3 text-sm text-ruby-700">{scan.error_message}</p> : null}

      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <MetricCard label="Scan status" value={scan?.status ?? (loading ? "Loading" : "Not started")} />
        <MetricCard label="Ranked setups" value={`${scan?.signals.length ?? 0} / 10`} />
        <MetricCard label="Symbols checked" value={`${scan?.scanned_symbols ?? 0} / ${scan?.total_symbols ?? 0}`} />
        <MetricCard label="Failed symbols" value={String(scan?.failed_symbols_count ?? 0)} />
        <MetricCard label="Last scan completed" value={formatDate(scan?.completed_at ?? null)} />
      </div>

      <div className="mb-5 grid gap-4 lg:grid-cols-2">
        {(scan?.provider_status ?? []).map((provider) => (
          <Panel
            key={provider.provider}
            title={provider.provider}
            subtitle={`${provider.market} · ${provider.status.toUpperCase()}`}
          >
            <div className="grid gap-3 text-sm sm:grid-cols-3">
              <ProviderMetric label="Data date" value={provider.as_of ?? "—"} />
              <ProviderMetric label="Updated" value={formatDate(provider.last_successful_update)} />
              <ProviderMetric label="Coverage" value={`${provider.symbols_scanned} / ${provider.symbols_total}`} />
            </div>
            {provider.detail ? <p className="mt-3 text-xs text-ink/60">{provider.detail}</p> : null}
          </Panel>
        ))}
        {!scan?.provider_status.length && !loading ? (
          <Panel title="Data providers" subtitle="Provider updates will appear after the first scan.">
            <p className="text-sm text-ink/60">No market data has been scanned yet.</p>
          </Panel>
        ) : null}
      </div>

      <Panel
        title="Best setups from today&apos;s scan"
        subtitle="Maximum 10 candidates, sorted by indicator agreement. Strength is not a win probability."
      >
        <div className="mb-4 flex flex-wrap gap-3">
          <label className="text-xs font-semibold text-ink/60">
            Side
            <select
              value={actionFilter}
              onChange={(event) => setActionFilter(event.target.value as SignalAction | "ALL")}
              className="ml-2 rounded-lg border border-ink/10 bg-white px-2 py-1.5 text-sm text-ink"
            >
              <option value="ALL">All</option>
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-ink/60">
            Strength
            <select
              value={strengthFilter}
              onChange={(event) => setStrengthFilter(event.target.value as SignalStrength | "ALL")}
              className="ml-2 rounded-lg border border-ink/10 bg-white px-2 py-1.5 text-sm text-ink"
            >
              <option value="ALL">All</option>
              <option value="STRONG">Strong</option>
              <option value="MILD">Mild</option>
              <option value="WEAK">Weak</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-ink/60">
            Market
            <select
              value={marketFilter}
              onChange={(event) => setMarketFilter(event.target.value)}
              className="ml-2 rounded-lg border border-ink/10 bg-white px-2 py-1.5 text-sm text-ink"
            >
              <option value="ALL">All</option>
              {marketOptions.map((market) => <option key={market} value={market}>{market}</option>)}
            </select>
          </label>
          <p className="ml-auto self-center text-xs text-ink/50">{visibleSignals.length} matching setups</p>
        </div>

        {loading ? (
          <p role="status" className="py-10 text-center text-sm text-ink/55">Loading the latest scan…</p>
        ) : visibleSignals.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1160px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-ink/10 text-xs uppercase tracking-wide text-ink/45">
                  <th className="px-3 py-3">#</th>
                  <th className="px-3 py-3">Instrument</th>
                  <th className="px-3 py-3">Side / strength</th>
                  <th className="px-3 py-3 text-right">Ref close</th>
                  <th className="px-3 py-3">Entry zone / trigger</th>
                  <th className="px-3 py-3">Stop / targets</th>
                  <th className="px-3 py-3">Evidence</th>
                  <th className="px-3 py-3">Data</th>
                </tr>
              </thead>
              <tbody>
                {visibleSignals.map((signal) => (
                  <tr key={`${signal.market}:${signal.symbol}`} className="border-b border-ink/5 last:border-0">
                    <td className="px-3 py-3 font-semibold text-ink/65">{signal.rank ? `#${signal.rank}` : "—"}</td>
                    <td className="px-3 py-3">
                      <p className="font-semibold text-ink">{signal.symbol}</p>
                      <p className="mt-0.5 max-w-[240px] truncate text-xs text-ink/50">{signal.display_name} · {signal.market}</p>
                    </td>
                    <td className="px-3 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${actionStyle(signal.action)}`}>{signal.action}</span>
                      <span className={`ml-1 rounded-full px-2 py-1 text-[10px] font-bold ${strengthStyle(signal.strength)}`}>{signal.strength ?? "—"}</span>
                    </td>
                    <td className="px-3 py-3 text-right font-medium text-ink">
                      {formatPrice(signal)} <span className="text-xs text-ink/45">{signal.quote_currency}</span>
                    </td>
                    <td className="px-3 py-3 text-xs text-ink/70">
                      {signal.trade_plan ? (
                        <>
                          <p>{formatLevel(signal.trade_plan.entry_zone_low, signal.quote_currency)} to {formatLevel(signal.trade_plan.entry_zone_high, signal.quote_currency)}</p>
                          <p className="mt-1">Trigger: {formatLevel(signal.trade_plan.entry_trigger, signal.quote_currency)}</p>
                        </>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-3 text-xs text-ink/70">
                      {signal.trade_plan ? (
                        <>
                          <p>Stop: {formatLevel(signal.trade_plan.stop_loss, signal.quote_currency)}</p>
                          <p className="mt-1">T1: {formatLevel(signal.trade_plan.target_1, signal.quote_currency)}</p>
                          <p>T2: {formatLevel(signal.trade_plan.target_2, signal.quote_currency)}</p>
                        </>
                      ) : "—"}
                    </td>
                    <td className="px-3 py-3 text-xs text-ink/70">
                      <p>{signal.evidence?.moving_average_trend ?? "—"} trend</p>
                      <p className="mt-1">{signal.evidence ? `${signal.evidence.momentum_20d_pct > 0 ? "+" : ""}${signal.evidence.momentum_20d_pct.toFixed(2)}% momentum` : "—"}</p>
                      <p>RSI {signal.evidence?.rsi_14.toFixed(1) ?? "—"} · {signal.evidence?.alignment_score_pct ?? 0}% aligned</p>
                    </td>
                    <td className="px-3 py-3 text-xs text-ink/55">
                      <p>{signal.data_as_of ?? "—"}</p>
                      <p>{signal.data_source}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-ink/55">
            {isRunning
              ? "The daily scan is running."
              : scan?.signals.length
                ? "No setups match these filters."
                : "No qualifying setups today. No trade was forced."}
          </p>
        )}
      </Panel>

      {scan?.failures.length ? (
        <details className="mt-5 rounded-2xl border border-amber-200 bg-amber-50/70 p-5">
          <summary className="cursor-pointer text-sm font-semibold text-amber-900">
            Missing symbols and failed requests ({scan.failures.length.toLocaleString()})
          </summary>
          <div className="mt-4 max-h-80 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead><tr className="text-amber-900/60"><th className="py-2 pr-3">Symbol</th><th className="py-2 pr-3">Market</th><th className="py-2 pr-3">Source</th><th className="py-2">Reason</th></tr></thead>
              <tbody>
                {scan.failures.map((failure, index) => (
                  <tr key={`${failure.market}:${failure.symbol}:${index}`} className="border-t border-amber-900/10">
                    <td className="py-2 pr-3 font-semibold">{failure.symbol}</td>
                    <td className="py-2 pr-3">{failure.market}</td>
                    <td className="py-2 pr-3">{failure.data_source}</td>
                    <td className="py-2">{failure.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}

      <p className="mt-5 text-xs leading-5 text-ink/45">
        Entry trigger is 0.1x 14-day ATR beyond the previous close, and the zone extends 0.25x ATR;
        stop is 1.5x ATR away, with targets at 1R and 2R. Gaps can invalidate an entry.
        STRONG/MILD/WEAK indicate rule alignment, not a calibrated win probability. SELL setups are informational
        short ideas only; no order is placed. Personal/research use only. TejHQ’s data terms do not grant exchange
        redistribution rights.
      </p>
    </main>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-ink/10 bg-white/70 p-4">
      <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink/45">{label}</p>
      <p className="mt-2 truncate text-sm font-semibold text-ink">{value}</p>
    </div>
  );
}

function ProviderMetric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink/40">{label}</p>
      <p className="mt-1 text-xs font-medium text-ink">{value}</p>
    </div>
  );
}
