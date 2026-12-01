import { useEffect, useState } from "react";

import type { AssetSearchResult, WatchlistItem } from "../types/trading";
import { fetchWatchlist } from "../services/api";
import { formatMarketPrice } from "../utils/format";

const WATCHLIST_STORAGE_KEY = "trading-platform-watchlist-symbols";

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
  watchlistReady,
  updatingSymbols = [],
  onSearchQueryChange,
  onSelect,
  onAddToWatchlist,
  onRemoveFromWatchlist,
}: WatchlistPanelProps) {
  const [fallbackItems, setFallbackItems] = useState(items);
  const [fallbackReady, setFallbackReady] = useState(false);
  const [fallbackUpdatingSymbols, setFallbackUpdatingSymbols] = useState<string[]>([]);
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const usesFallbackState = !onAddToWatchlist || !onRemoveFromWatchlist;
  const displayedItems = usesFallbackState ? fallbackItems : items;
  const isWatchlistReady = watchlistReady ?? fallbackReady;
  const activeUpdatingSymbols = watchlistReady === undefined
    ? fallbackUpdatingSymbols
    : updatingSymbols;
  const showSearchSection = searchQuery.trim().length >= 2;

  useEffect(() => {
    if (!usesFallbackState) {
      setFallbackReady(true);
      return undefined;
    }

    let cancelled = false;
    let savedSymbols: unknown;
    try {
      const saved = window.localStorage.getItem(WATCHLIST_STORAGE_KEY);
      if (saved === null) {
        setFallbackItems(items);
        setFallbackReady(true);
        return undefined;
      }
      savedSymbols = JSON.parse(saved);
    } catch (storageError) {
      setFallbackError(storageError instanceof Error ? storageError.message : "Could not read the saved watchlist.");
      setFallbackItems(items);
      setFallbackReady(true);
      return undefined;
    }

    if (!Array.isArray(savedSymbols) || !savedSymbols.every((symbol) => typeof symbol === "string")) {
      setFallbackError("The saved watchlist is invalid. Add or remove assets to update it.");
      setFallbackItems(items);
      setFallbackReady(true);
      return undefined;
    }

    const symbols = Array.from(new Set(savedSymbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)));
    setFallbackReady(false);
    if (symbols.length === 0) {
      setFallbackItems([]);
      setFallbackReady(true);
      return undefined;
    }

    void fetchWatchlist(symbols)
      .then((savedItems) => {
        if (!cancelled) setFallbackItems(savedItems);
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setFallbackError(loadError instanceof Error ? loadError.message : "Could not load the saved watchlist.");
          setFallbackItems(items);
        }
      })
      .finally(() => {
        if (!cancelled) setFallbackReady(true);
      });

    return () => { cancelled = true; };
  }, [items, usesFallbackState]);

  function saveFallbackItems(nextItems: WatchlistItem[]) {
    try {
      window.localStorage.setItem(
        WATCHLIST_STORAGE_KEY,
        JSON.stringify(nextItems.map((item) => item.symbol)),
      );
      setFallbackItems(nextItems);
      setFallbackError(null);
    } catch (storageError) {
      setFallbackError(storageError instanceof Error ? storageError.message : "Could not save the watchlist.");
    }
  }

  async function addToWatchlist(symbol: string) {
    if (onAddToWatchlist) {
      onAddToWatchlist(symbol);
      return;
    }

    setFallbackUpdatingSymbols((current) => [...current, symbol]);
    setFallbackError(null);
    try {
      const [item] = await fetchWatchlist([symbol]);
      if (!item) {
        throw new Error(`Market data is not available for ${symbol}; it was not added.`);
      }
      saveFallbackItems([...fallbackItems, item]);
    } catch (addError) {
      setFallbackError(addError instanceof Error ? addError.message : `Could not add ${symbol} to the watchlist.`);
    } finally {
      setFallbackUpdatingSymbols((current) => current.filter((entry) => entry !== symbol));
    }
  }

  function removeFromWatchlist(symbol: string) {
    if (onRemoveFromWatchlist) {
      onRemoveFromWatchlist(symbol);
      return;
    }
    saveFallbackItems(fallbackItems.filter((item) => item.symbol !== symbol));
  }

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
            const isInWatchlist = displayedItems.some((watchlistItem) => watchlistItem.symbol === item.symbol);
            const isUpdating = activeUpdatingSymbols.includes(item.symbol);

            return (
              <div key={item.symbol} className="flex items-stretch gap-2">
                <button
                  type="button"
                  onClick={() => onSelect(item.symbol)}
                  className={`min-w-0 flex-1 rounded-2xl border px-4 py-3 text-left transition ${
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
                <button
                  type="button"
                  onClick={() => {
                    if (isInWatchlist) {
                      removeFromWatchlist(item.symbol);
                    } else {
                      void addToWatchlist(item.symbol);
                    }
                  }}
                  disabled={isUpdating || !isWatchlistReady}
                  aria-label={isInWatchlist ? `Remove ${item.symbol} from watchlist` : `Add ${item.symbol} to watchlist`}
                  title={isInWatchlist ? "Remove from watchlist" : "Add to watchlist"}
                  className={`min-w-[74px] rounded-xl border px-3 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-55 ${
                    isInWatchlist
                      ? "border-ruby/20 bg-white text-ruby-700 hover:border-ruby/40 hover:bg-ruby/5"
                      : "border-leaf/25 bg-white text-leaf-700 hover:border-leaf"
                  }`}
                >
                  {isInWatchlist ? "Remove" : isUpdating ? "Adding…" : "＋ Add"}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-ink/45">Watchlist</p>

        {fallbackError && usesFallbackState ? (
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
          const isUpdating = activeUpdatingSymbols.includes(item.symbol);

          return (
            <div key={item.symbol} className="flex items-stretch gap-2">
              <button
                type="button"
                onClick={() => onSelect(item.symbol)}
                className={`min-w-0 flex-1 rounded-2xl border px-4 py-3 text-left transition ${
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
              <button
                type="button"
                onClick={() => removeFromWatchlist(item.symbol)}
                disabled={isUpdating}
                aria-label={`Remove ${item.symbol} from watchlist`}
                title="Remove from watchlist"
                className="shrink-0 rounded-xl border border-ink/10 bg-white/70 px-2.5 text-[11px] font-semibold text-ruby-700 transition hover:border-ruby/35 hover:bg-ruby/5 disabled:cursor-wait disabled:opacity-50"
              >
                Remove
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
