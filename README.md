## Quick Start

### One-command startup
```powershell
cd c:\AI_TRADING_PLATFORM
.\start-platform.ps1
```

### Backend
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

### Open
- Fixed frontend port: http://localhost:5173
- Fixed backend port: http://localhost:8000/docs

### Supabase authentication

Create `frontend/.env.local` with the project root URL and browser-safe publishable key:

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

The one-command startup script passes these values to the backend for session verification. In deployed environments, set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` on the backend and the `VITE_` variables on the frontend. Existing backends using the legacy `SUPABASE_ANON_KEY` name are supported as a fallback. Never use a Supabase secret or service-role key in the browser. Email confirmation must be completed before signing in when enabled.

Paper trades and positions are stored by the backend in PostgreSQL. For production, set the Render `DATABASE_URL` environment variable to the Supabase project's PostgreSQL connection URI (use the Supabase session pooler URI if direct database connections are unavailable). Keep this URI private. The backend accepts `postgres://` and `postgresql://` URIs. Render refuses to start with its ephemeral SQLite default so a missing database setting cannot silently lose new trades. Local development may continue using SQLite.

# Trading Terminal

A multi-asset trading workspace for market charts, weekly strategy analysis, explainable AI outlooks, risk monitoring, alerts, system health, and paper-trading history. The React application uses persistent section navigation and a shared dashboard response as its market-analysis source.


## Architecture

### Backend
- `backend/main.py`: FastAPI app setup and router registration.
- `backend/app/services/market_data_service.py`: Kraken REST integration for crypto overview, candles, weekly bars, order book, recent trades, and watchlist data; Yahoo Finance for Indian equities.
- `backend/app/services/market_data_providers.py`: replaceable daily-universe providers for TejHQ NSE/BSE EOD history and Binance public spot candles.
- `backend/app/services/signal_scanner_service.py`: daily rules-based scanner, evidence, coverage, and persisted scan status.
- `backend/app/strategies/`: modular weekly strategies.
- `backend/app/backtesting/engine.py`: readable weekly simulation engine.
- `backend/app/services/paper_trading_service.py`: paper-trading sync, alerts, and database persistence.
- `backend/app/api/`: thin API routes that call services.

### Frontend
- `frontend/src/App.tsx`: application shell, responsive navigation, and deep-link routes (`/overview`, `/markets`, `/signals`, `/ai`, `/risk`, `/alerts`, `/system`, `/portfolio`).
- `frontend/src/pages/DashboardPage.tsx`: shared market-analysis state rendered in focused Overview, Markets, AI, Risk, Alerts, and System sections.
- `frontend/src/pages/SignalsPage.tsx`: daily signal results, provider freshness, and visible missing/failed symbols.
- `frontend/src/pages/PortfolioPage.tsx`: paper-trading ledger and performance summary.
- `frontend/src/components/LiveCandlestickChart.tsx`: TradingView Lightweight Charts integration with live Binance WebSocket updates.
- `frontend/src/components/WatchlistPanel.tsx`: market selector.
- `frontend/src/components/MarketMicrostructurePanel.tsx`: opt-in, lazy-loaded crypto order book and recent public trades.
- `frontend/src/components/EquityCurveChart.tsx`: weekly strategy equity curve.
- `frontend/src/components/RiskAnalysisPanel.tsx` and `SystemHealthPanel.tsx`: focused risk and infrastructure views.

## Main Features

### Live market terminal
- Search and add/remove crypto pairs and Indian equities in a browser-persisted watchlist.
- Live candlestick chart with interval switching.
- Live price display.
- Optional order book and recent public trade details for crypto pairs.

### Weekly strategy layer
- Moving Average Crossover.
- RSI strategy.
- 12-week Momentum.

### Daily signals
- Daily scan of NSE/BSE instruments in the latest TejHQ bhavcopy and Binance Spot symbols currently trading.
- The backend ranks up to 10 BUY and informational short candidates by directional agreement: STRONG (3/3 checks), MILD (2/3), and WEAK (1/3). No candidate is forced when none qualify; these tiers are rule alignment, not a probability of profit.
- Each candidate includes a previous-close entry zone and trigger, an ATR-based stop, and 1R/2R target levels. These are planning references, not guaranteed fills or orders.
- A GitHub Actions workflow triggers the backend daily at 08:30 IST. GitHub-hosted schedule timing is best-effort; the scan itself runs and persists on the authenticated backend, whether or not a user opens the app.
- Configure the same private `SIGNALS_CRON_SECRET` value as a Render backend environment variable and a GitHub Actions repository secret. Never put the secret in source code.
- The Signals page can still request a scan if the saved result is stale, and shows provider freshness, scanned coverage, and failed symbols.
- No signal automatically creates a paper or live order. The endpoint and paper-trading APIs remain authenticated.
- SELL candidates are informational short ideas only; the app does not open short positions, and the Binance provider is spot-only.
- TejHQ states its exchange data is free for personal/research use; its code's MIT license does not license the underlying data or grant redistribution rights. Do not expose this feed as a public/commercial data service without exchange permission.
- Yahoo/yfinance is an optional, rate-limited fallback, disabled by default. Enable `YFINANCE_FALLBACK_ENABLED=true` only for personal use consistent with Yahoo's current terms.

### Backtesting
- Weekly simulation using closed Kraken weekly candles for crypto and Yahoo Finance weekly bars for Indian equities.
- Total return.
- Win rate.
- Max drawdown.
- Trade history.

### Paper trading
- Database-backed simulated positions and trades (SQLite locally; PostgreSQL in production).
- Fractional crypto quantity support.
- Manual paper trades support stop/target planning, server-validated risk sizing, and post-close review notes. Stops are planning references only; the app does not execute them.
- Console or email alerts.

## API Overview

- `GET /api/health`
- `GET /api/strategies`
- `GET /api/market/watchlist`
- `GET /api/market/{symbol}/overview`
- `GET /api/market/{symbol}/candles`
- `GET /api/market/{symbol}/depth`
- `GET /api/market/{symbol}/recent-trades`
- `GET /api/market/{symbol}/weekly-bars`
- `POST /api/backtests/run`
- `POST /api/paper-trading/sync`
- `GET /api/paper-trading/positions`
- `GET /api/paper-trading/trades`
- `GET /api/paper-trading/alerts`
- `GET /api/dashboard/summary` (includes AI outlook, risk proxies, and observed system health)
- `GET /api/signals/latest` (authenticated, includes provider timestamps, results, and failures)
- `POST /api/signals/scan` (authenticated, starts or returns the current once-per-day scan)
- `POST /api/signals/scheduled-scan` (requires the configured `SIGNALS_CRON_SECRET`; used by the daily scheduled workflow)

## Project Structure

```text
/backend
  main.py
  requirements.txt
  .env.example
  /app
    /api
    /backtesting
    /core
    /models
    /schemas
    /services
    /strategies
/frontend
  package.json
  .env.example
  /src
    /components
    /pages
    /services
    /types
```

## Tech Stack

- **Backend:** Python, FastAPI, Uvicorn
- **Database:** SQLite via SQLAlchemy
- **Data processing:** pandas and PyArrow
- **API client:** httpx
- **Frontend:** React, TypeScript, Vite, Tailwind CSS
- **Market data:** TejHQ free EOD dataset/API for daily Indian-equity scans; Binance public REST candles for daily crypto scans; existing Kraken/Yahoo chart integrations are retained
- **Architecture:** full-stack API + route-aware SPA with shared market-analysis data and service/strategy layers

## How To Run

### Backend
```powershell
cd c:\AI_TRADING_PLATFORM\backend
.\.venv\Scripts\python -m pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn main:app --reload
```

### Frontend
```powershell
cd c:\AI_TRADING_PLATFORM\frontend
cmd /c npm install
cmd /c npm run dev
```

### Open in browser
- Frontend: `http://127.0.0.1:5173`
- Backend docs: `http://127.0.0.1:8000/docs`
- Fixed ports: frontend `5173`, backend `8000`

Use the one-command startup to avoid stale Vite processes and port drift:

```powershell
cd c:\AI_TRADING_PLATFORM
.\start-platform.ps1
```

### Manual backend
```powershell
cd c:\AI_TRADING_PLATFORM\backend
\.\.venv\Scripts\python -m uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

### Manual frontend
```powershell
cd c:\AI_TRADING_PLATFORM\frontend
npm install
npm run dev
```

## Suggested Demo Flow

1. Open the terminal with `BTCUSDT` or switch to another pair from the watchlist.
2. Show the live candlestick chart and explain that Binance WebSocket updates keep the newest candle moving while Kraken supplies the backend analysis data.
3. Explain that strategies still use closed weekly candles for clean and stable signals.
4. Run a weekly backtest and discuss total return, win rate, max drawdown, and trade history.
5. Sync paper trading and show positions, alerts, and paper trade history.
6. Point out the clean separation between `services`, `strategies`, `backtesting`, and `api`.

## Why This Version Is Stronger

- It feels closer to a real trading terminal.
- It uses a live market feed rather than delayed stock-style data scraping.
- It still keeps the engineering simple and explainable.
- It demonstrates both system design and product thinking.
- It is impressive enough for internships while still being student-friendly.
