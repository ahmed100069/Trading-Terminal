import { useEffect, useState } from "react";

import { fetchWatchlist } from "../services/api";

const WATCHLIST_STORAGE_KEY = "trading-platform-watchlist-symbols";
const WATCHLIST_UPDATED_EVENT = "watchlist-updated";

function readSavedSymbols(): string[] {
  const saved = window.localStorage.getItem(WATCHLIST_STORAGE_KEY);
  if (saved === null) return [];

  const parsed: unknown = JSON.parse(saved);
  if (!Array.isArray(parsed) || !parsed.every((symbol) => typeof symbol === "string")) {
    throw new Error("The saved watchlist is invalid.");
  }
  return Array.from(new Set(parsed.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)));
}

function saveSymbols(symbols: string[]): void {
  window.localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(symbols));
  window.dispatchEvent(new Event(WATCHLIST_UPDATED_EVENT));
}

interface WatchlistBookmarkButtonProps {
  symbol: string;
}

export function WatchlistBookmarkButton({ symbol }: WatchlistBookmarkButtonProps) {
  const [bookmarked, setBookmarked] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const syncBookmarkState = () => {
      try {
        setBookmarked(readSavedSymbols().includes(symbol));
        setError(null);
      } catch (readError) {
        setError(readError instanceof Error ? readError.message : "Could not read the saved watchlist.");
      }
    };

    syncBookmarkState();
    window.addEventListener(WATCHLIST_UPDATED_EVENT, syncBookmarkState);
    return () => window.removeEventListener(WATCHLIST_UPDATED_EVENT, syncBookmarkState);
  }, [symbol]);

  async function toggleBookmark() {
    setUpdating(true);
    setError(null);
    try {
      const savedSymbols = readSavedSymbols();
      if (savedSymbols.includes(symbol)) {
        saveSymbols(savedSymbols.filter((savedSymbol) => savedSymbol !== symbol));
        setBookmarked(false);
        return;
      }

      const [item] = await fetchWatchlist([symbol]);
      if (!item) {
        throw new Error(`Market data is not available for ${symbol}; it was not bookmarked.`);
      }
      saveSymbols([...savedSymbols, symbol]);
      setBookmarked(true);
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : `Could not update ${symbol} in your watchlist.`);
    } finally {
      setUpdating(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => void toggleBookmark()}
        disabled={updating}
        aria-label={bookmarked ? `Remove ${symbol} from watchlist` : `Add ${symbol} to watchlist`}
        aria-pressed={bookmarked}
        title={bookmarked ? "Remove from watchlist" : "Add to watchlist"}
        className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-ink/10 bg-white/75 text-ink/65 transition hover:border-leaf/45 hover:bg-leaf/5 hover:text-leaf disabled:cursor-wait disabled:opacity-55"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill={bookmarked ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.8"
          className={`h-5 w-5 ${bookmarked ? "text-leaf" : ""}`}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 4.75h10.5a1 1 0 0 1 1 1v14l-6.25-3.5-6.25 3.5v-14a1 1 0 0 1 1-1Z" />
        </svg>
      </button>
      {error ? <span role="alert" className="max-w-48 text-right text-xs text-ruby-700">{error}</span> : null}
    </div>
  );
}
