import type { AssetSearchResult, WatchlistItem } from "../types/trading";
import { formatMarketPrice } from "../utils/format";

interface WatchlistPanelProps {
  items: WatchlistItem[];
  activeSymbol: string;
  searchQuery: string;
  searchResults: AssetSearchResult[];
  searchLoading: boolean;
  watchlistReady: boolean;
  updatingSymbols: string[];
  onSearchQueryChange: (value: string) => void;
  onSelect: (symbol: string) => void;
  onAddToWatchlist: (symbol: string) => void;
  onRemoveFromWatchlist: (symbol: string) => void;
}

export function WatchlistPanel({
  items,
  activeSymbol,
  searchQuery,
  searchResults,
  searchLoading,
  watchlistReady,
  updatingSymbols,
  onSearchQueryChange,
  onSelect,
  onAddToWatchlist,
  onRemoveFromWatchlist,
}: WatchlistPanelProps) {
  const showSearchSection = searchQuery.trim().length >= 2;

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
            const isInWatchlist = items.some((watchlistItem) => watchlistItem.symbol === item.symbol);
            const isUpdating = updatingSymbols.includes(item.symbol);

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
                      onRemoveFromWatchlist(item.symbol);
                    } else {
                      onAddToWatchlist(item.symbol);
                    }
                  }}
                  disabled={isUpdating || !watchlistReady}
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

        {items.length === 0 ? (
          <p className="text-sm text-ink/70">
            {watchlistReady ? "Your watchlist is empty. Search for a stock or crypto asset to add it." : "Loading watchlist…"}
          </p>
        ) : null}

        {items.map((item) => {
          const isActive = item.symbol === activeSymbol;
          const isPositive = item.price_change_percent >= 0;
          const isUpdating = updatingSymbols.includes(item.symbol);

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
                onClick={() => onRemoveFromWatchlist(item.symbol)}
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
