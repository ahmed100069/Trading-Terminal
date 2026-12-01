import { useEffect, useMemo, useState } from "react";

import { Panel } from "../components/Panel";
import { fetchLatestSignalScan, startDailySignalScan } from "../services/api";
import type { SignalAction, SignalScan, TradingSignal } from "../types/signals";

const SIGNALS_PER_PAGE = 30;
const DAILY_SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;

function isScanStale(scan: SignalScan | null): boolean {
  if (!scan) return true;
  if (scan.status === "failed") {
    return !!scan.completed_at && Date.now() - Date.parse(scan.completed_at) >= 15 * 60 * 1000;
  }
  if (!scan.completed_at || !["completed", "completed_with_errors"].includes(scan.status)) return false;
  return Date.now() - Date.parse(scan.completed_at) >= DAILY_SCAN_INTERVAL_MS;
}

function formatPrice(signal: TradingSignal): string {
  if (signal.price === null) return "—";
  const maximumFractionDigits = signal.quote_currency === "INR" ? 2 : 8;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits }).format(signal.price);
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

export function SignalsPage() {
  const [scan, setScan] = useState<SignalScan | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<SignalAction | "ALL">("ALL");
  const [marketFilter, setMarketFilter] = useState("ALL");
  const [page, setPage] = useState(0);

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
      && (marketFilter === "ALL" || signal.market === marketFilter),
    ),
    [scan?.signals, actionFilter, marketFilter],
  );
  const pageCount = Math.max(1, Math.ceil(visibleSignals.length / SIGNALS_PER_PAGE));
  const pageSignals = visibleSignals.slice(page * SIGNALS_PER_PAGE, (page + 1) * SIGNALS_PER_PAGE);
  const isRunning = scan?.status === "queued" || scan?.status === "running";
  const canStartScan = isScanStale(scan);

  return (
    <main className="mx-auto min-h-[calc(100vh-72px)] max-w-[1480px] px-4 py-7 sm:px-6 lg:px-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-leaf">Trading Terminal</p>
          <h1 className="mt-2 font-display text-3xl text-ink">Daily Signals</h1>
          <p className="mt-2 max-w-3xl text-sm text-ink/60">
            Evidence-based daily rules across the latest TejHQ NSE/BSE bhavcopy and Binance Spot pairs.
            No LLM-generated prices and no orders are placed.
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

      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Scan status" value={scan?.status ?? (loading ? "Loading" : "Not started")} />
        <MetricCard label="Symbols scanned" value={`${scan?.scanned_symbols ?? 0} / ${scan?.total_symbols ?? 0}`} />
        <MetricCard label="Failed requests" value={String(scan?.failed_symbols_count ?? 0)} />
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
        title="Scanned instruments"
        subtitle="BUY/SELL/WAIT decisions use only completed daily candles: 20/50-day trend, 20-day momentum, and 14-day RSI."
      >
        <div className="mb-4 flex flex-wrap gap-3">
          <label className="text-xs font-semibold text-ink/60">
            Signal
            <select
              value={actionFilter}
              onChange={(event) => { setActionFilter(event.target.value as SignalAction | "ALL"); setPage(0); }}
              className="ml-2 rounded-lg border border-ink/10 bg-white px-2 py-1.5 text-sm text-ink"
            >
              <option value="ALL">All</option>
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
              <option value="WAIT">WAIT</option>
              <option value="INSUFFICIENT_DATA">Insufficient data</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-ink/60">
            Market
            <select
              value={marketFilter}
              onChange={(event) => { setMarketFilter(event.target.value); setPage(0); }}
              className="ml-2 rounded-lg border border-ink/10 bg-white px-2 py-1.5 text-sm text-ink"
            >
              <option value="ALL">All</option>
              {marketOptions.map((market) => <option key={market} value={market}>{market}</option>)}
            </select>
          </label>
          <p className="ml-auto self-center text-xs text-ink/50">{visibleSignals.length.toLocaleString()} matching instruments</p>
        </div>

        {loading ? (
          <p role="status" className="py-10 text-center text-sm text-ink/55">Loading the latest scan…</p>
        ) : pageSignals.length ? (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-ink/10 text-xs uppercase tracking-wide text-ink/45">
                    <th className="px-3 py-3">Instrument</th>
                    <th className="px-3 py-3">Signal</th>
                    <th className="px-3 py-3 text-right">Price</th>
                    <th className="px-3 py-3">20d / 50d</th>
                    <th className="px-3 py-3 text-right">20d momentum</th>
                    <th className="px-3 py-3 text-right">RSI 14</th>
                    <th className="px-3 py-3">Data</th>
                  </tr>
                </thead>
                <tbody>
                  {pageSignals.map((signal) => (
                    <tr key={`${signal.market}:${signal.symbol}`} className="border-b border-ink/5 last:border-0">
                      <td className="px-3 py-3">
                        <p className="font-semibold text-ink">{signal.symbol}</p>
                        <p className="mt-0.5 max-w-[240px] truncate text-xs text-ink/50">{signal.display_name} · {signal.market}</p>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${actionStyle(signal.action)}`}>{signal.action}</span>
                        {signal.status_reason ? <p className="mt-1 text-xs text-ink/50">{signal.status_reason}</p> : null}
                      </td>
                      <td className="px-3 py-3 text-right font-medium text-ink">
                        {formatPrice(signal)} <span className="text-xs text-ink/45">{signal.quote_currency}</span>
                      </td>
                      <td className="px-3 py-3 text-xs text-ink/70">{signal.evidence?.moving_average_trend ?? "—"}</td>
                      <td className="px-3 py-3 text-right text-xs text-ink/70">
                        {signal.evidence ? `${signal.evidence.momentum_20d_pct > 0 ? "+" : ""}${signal.evidence.momentum_20d_pct.toFixed(2)}%` : "—"}
                      </td>
                      <td className="px-3 py-3 text-right text-xs text-ink/70">{signal.evidence?.rsi_14.toFixed(1) ?? "—"}</td>
                      <td className="px-3 py-3 text-xs text-ink/55">
                        <p>{signal.data_as_of ?? "—"}</p>
                        <p>{signal.data_source}</p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex items-center justify-between text-xs text-ink/55">
              <span>Page {page + 1} of {pageCount}</span>
              <div className="flex gap-2">
                <button type="button" disabled={page === 0} onClick={() => setPage((current) => current - 1)} className="rounded-lg border border-ink/10 px-3 py-1.5 disabled:opacity-40">Previous</button>
                <button type="button" disabled={page + 1 >= pageCount} onClick={() => setPage((current) => current + 1)} className="rounded-lg border border-ink/10 px-3 py-1.5 disabled:opacity-40">Next</button>
              </div>
            </div>
          </>
        ) : (
          <p className="py-10 text-center text-sm text-ink/55">
            {scan?.status === "running" || scan?.status === "queued" ? "The daily scan is running." : "No results match these filters."}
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
        Personal/research use only. TejHQ’s published data terms do not grant exchange redistribution rights.
        This daily rules-based output is not a guarantee or investment advice. The free deployment scans once daily
        when this page is opened; it does not run a reliable background schedule.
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
