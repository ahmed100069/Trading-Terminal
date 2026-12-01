import { useEffect, useState } from "react";

import type { AssetSearchResult, WatchlistItem } from "../types/trading";
import { fetchWatchlist } from "../services/api";
import { formatMarketPrice } from "../utils/format";

const WATCHLIST_STORAGE_KEY = "trading-platform-watchlist-symbols";
const WATCHLIST_UPDATED_EVENT = "watchlist-updated";

interface WatchlistPanelProps {
  items: WatchlistItem[];
  activeSymbol: string;
  searchQuery: string;
  searchResults: AssetSearchResult[];
  searchLoading: boolean;
  watchlistReady?: boolean;
  updatingSymbols?: string[];
  onSearchQueryChange: (value: string) => void;
  onSelect: (symbol: string) => void;
  onAddToWatchlist?: (symbol: string) => void;
  onRemoveFromWatchlist?: (symbol: string) => void;
}

export function WatchlistPanel({
  items,
  activeSymbol,
  searchQuery,
  searchResults,
  searchLoading,
  onSearchQueryChange,
  onSelect,
}: WatchlistPanelProps) {
  const [fallbackItems, setFallbackItems] = useState(items);
  const [fallbackReady, setFallbackReady] = useState(false);
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const displayedItems = fallbackItems;
  const isWatchlistReady = fallbackReady;
  const showSearchSection = searchQuery.trim().length >= 2;

  useEffect(() => {
    let cancelled = false;
    async function refreshWatchlist() {
      let savedSymbols: unknown;
      try {
        const saved = window.localStorage.getItem(WATCHLIST_STORAGE_KEY);
        if (saved === null) {
          setFallbackItems(items);
          setFallbackReady(true);
          return;
        }
        savedSymbols = JSON.parse(saved);
      } catch (storageError) {
        setFallbackError(storageError instanceof Error ? storageError.message : "Could not read the saved watchlist.");
        setFallbackReady(true);
        return;
      }

      if (!Array.isArray(savedSymbols) || !savedSymbols.every((symbol) => typeof symbol === "string")) {
        setFallbackError("The saved watchlist is invalid.");
        setFallbackReady(true);
        return;
      }

      const symbols = Array.from(new Set(savedSymbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)));
      setFallbackReady(false);
      if (symbols.length === 0) {
        setFallbackItems([]);
        setFallbackError(null);
        setFallbackReady(true);
        return;
      }

      try {
        const savedItems = await fetchWatchlist(symbols);
        if (!cancelled) setFallbackItems(savedItems);
        if (!cancelled) setFallbackError(null);
      } catch (loadError: unknown) {
        if (!cancelled) {
          setFallbackError(loadError instanceof Error ? loadError.message : "Could not load the saved watchlist.");
        }
      } finally {
        if (!cancelled) setFallbackReady(true);
      }
    }

    void refreshWatchlist();
    window.addEventListener(WATCHLIST_UPDATED_EVENT, refreshWatchlist);
    return () => {
      cancelled = true;
      window.removeEventListener(WATCHLIST_UPDATED_EVENT, refreshWatchlist);
    };
  }, [items]);

  return (
    <div className="space-y-4">
      <div>
        <label className="mb-2 block text-xs font-semibold uppercase tracking-[0.18em] text-ink/45">Search Assets</label>
        <input
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.target.value.toUpperCase())}
          placeholder="Try BTC, RELIANCE, TCS, 500325..."
          className="w-full rounded-2xl border border-ink/10 bg-white/75 px-4 py-3 text-sm text-ink outline-none transition placeholder:text-ink/35 focus:border-leaf"
        />
        <p className="mt-2 text-xs text-ink/45">Search crypto plus Indian equities from NSE and BSE.</p>
      </div>

      {showSearchSection ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-ink/45">Search Results</p>
            {searchLoading ? <p className="text-xs text-ink/45">Searching...</p> : null}
          </div>

          {!searchLoading && searchResults.length === 0 ? (
            <p className="rounded-2xl border border-ink/10 bg-white/55 px-4 py-3 text-sm text-ink/70">
              No crypto or NSE/BSE assets matched that search.
            </p>
          ) : null}

          {searchResults.map((item) => {
            const isActive = item.symbol === activeSymbol;

            return (
              <div key={item.symbol}>
                <button
                  type="button"
                  onClick={() => onSelect(item.symbol)}
                  className={`w-full rounded-2xl border px-4 py-3 text-left transition ${
                    isActive ? "border-leaf bg-leaf/10" : "border-ink/10 bg-white/55 hover:border-leaf/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{item.symbol}</p>
                      <p className="mt-1 truncate text-xs tracking-[0.04em] text-ink/50">{item.display_name}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold text-ink">{item.market}</p>
                      <p className="mt-1 text-xs uppercase tracking-[0.18em] text-ink/45">{item.asset_class}</p>
                    </div>
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-ink/45">Watchlist</p>

        {fallbackError ? (
          <p role="alert" className="text-sm text-ruby-700">{fallbackError}</p>
        ) : null}

        {displayedItems.length === 0 ? (
          <p className="text-sm text-ink/70">
            {isWatchlistReady ? "Your watchlist is empty. Search for a stock or crypto asset to add it." : "Loading watchlist…"}
          </p>
        ) : null}

        {displayedItems.map((item) => {
          const isActive = item.symbol === activeSymbol;
          const isPositive = item.price_change_percent >= 0;

          return (
            <button
              key={item.symbol}
              type="button"
              onClick={() => onSelect(item.symbol)}
              className={`w-full rounded-2xl border px-4 py-3 text-left transition ${
                isActive ? "border-leaf bg-leaf/10" : "border-ink/10 bg-white/55 hover:border-leaf/40"
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{item.symbol}</p>
                  <p className="mt-1 truncate text-xs tracking-[0.04em] text-ink/50">{item.display_name ?? item.market}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-semibold text-ink">{formatMarketPrice(item.last_price, item.symbol)}</p>
                  <p className={`mt-1 text-sm font-medium ${isPositive ? "text-emerald-700" : "text-ruby-700"}`}>
                    {isPositive ? "+" : ""}
                    {item.price_change_percent.toFixed(2)}%
                  </p>
                  <p className="mt-1 text-[11px] uppercase tracking-[0.18em] text-ink/40">{item.market}</p>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
