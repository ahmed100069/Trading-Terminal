export type SignalAction = "BUY" | "SELL" | "WAIT" | "INSUFFICIENT_DATA";

export interface SignalEvidence {
  moving_average_trend: "UP" | "DOWN" | "FLAT";
  momentum_20d_pct: number;
  rsi_14: number;
  alignment_score_pct: number;
  explanation: string;
}

export interface TradingSignal {
  symbol: string;
  display_name: string;
  market: string;
  asset_class: "equity" | "crypto";
  action: SignalAction;
  price: number | null;
  quote_currency: string;
  data_as_of: string | null;
  data_source: string;
  evidence: SignalEvidence | null;
  status_reason: string | null;
}

export interface SignalProviderStatus {
  provider: string;
  market: string;
  status: "ok" | "partial" | "unavailable" | "stale";
  as_of: string | null;
  last_successful_update: string | null;
  symbols_total: number;
  symbols_scanned: number;
  symbols_failed: number;
  detail: string | null;
}

export interface FailedSymbol {
  symbol: string;
  market: string;
  data_source: string;
  reason: string;
}

export interface SignalScan {
  id: number;
  status: "queued" | "running" | "completed" | "completed_with_errors" | "failed";
  started_at: string;
  completed_at: string | null;
  total_symbols: number;
  scanned_symbols: number;
  failed_symbols_count: number;
  provider_status: SignalProviderStatus[];
  signals: TradingSignal[];
  failures: FailedSymbol[];
  error_message: string | null;
}
