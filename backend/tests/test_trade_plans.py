from __future__ import annotations

from datetime import date
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from app import models as _models
from app.core.database import Base
from app.models.paper_position import PaperPosition
from app.services import paper_trading_service as paper_trading_module
from app.services.paper_trading_service import PaperTradingService
from app.schemas.trading import ManualPaperTradeRequest, ManualTradeAction, StrategyName


@pytest.mark.parametrize("symbol", ["BTCUSDT", "RELIANCE.NS"])
def test_manual_buy_saves_a_valid_plan_for_crypto_and_equity(monkeypatch, symbol) -> None:
    class MarketData:
        @staticmethod
        def fetch_market_overview(_symbol):
            return SimpleNamespace(last_price=100.0)

    monkeypatch.setattr(
        paper_trading_module,
        "get_market_session",
        lambda _symbol: SimpleNamespace(is_open=True),
    )
    engine = create_engine("sqlite://")
    Base.metadata.create_all(bind=engine)
    service = PaperTradingService(market_data_service=MarketData())

    with Session(engine) as db:
        response = service.execute_manual_trade(
            db=db,
            request=ManualPaperTradeRequest(
                symbol=symbol,
                strategy=StrategyName.momentum,
                action=ManualTradeAction.buy,
                quantity=2,
                risk_budget_amount=20,
                stop_price=95,
                target_price=110,
                note="Plan thesis",
            ),
            user_id="test-user",
        )

        assert response.position is not None
        assert response.position.planned_stop_price == 95
        assert response.position.planned_target_price == 110
        assert response.position.planned_risk_amount == 10
        assert response.position.notes == "Plan thesis"

    engine.dispose()


def test_manual_buy_rejects_stop_risk_over_budget(monkeypatch) -> None:
    class MarketData:
        @staticmethod
        def fetch_market_overview(_symbol):
            return SimpleNamespace(last_price=100.0)

    monkeypatch.setattr(
        paper_trading_module,
        "get_market_session",
        lambda _symbol: SimpleNamespace(is_open=True),
    )
    engine = create_engine("sqlite://")
    Base.metadata.create_all(bind=engine)
    service = PaperTradingService(market_data_service=MarketData())

    with Session(engine) as db:
        with pytest.raises(ValueError, match="Planned loss at the stop"):
            service.execute_manual_trade(
                db=db,
                request=ManualPaperTradeRequest(
                    symbol="BTCUSDT",
                    strategy=StrategyName.momentum,
                    action=ManualTradeAction.buy,
                    quantity=5,
                    risk_budget_amount=20,
                    stop_price=95,
                ),
                user_id="test-user",
            )

        assert db.execute(select(func.count()).select_from(PaperPosition)).scalar_one() == 0

    engine.dispose()


@pytest.mark.parametrize(
    ("stop_price", "target_price", "message"),
    [
        (101, None, "planned stop must be below"),
        (95, 99, "planned target must be above"),
    ],
)
def test_manual_buy_rejects_invalid_long_plan(monkeypatch, stop_price, target_price, message) -> None:
    class MarketData:
        @staticmethod
        def fetch_market_overview(_symbol):
            return SimpleNamespace(last_price=100.0)

    monkeypatch.setattr(
        paper_trading_module,
        "get_market_session",
        lambda _symbol: SimpleNamespace(is_open=True),
    )
    engine = create_engine("sqlite://")
    Base.metadata.create_all(bind=engine)
    service = PaperTradingService(market_data_service=MarketData())

    with Session(engine) as db:
        with pytest.raises(ValueError, match=message):
            service.execute_manual_trade(
                db=db,
                request=ManualPaperTradeRequest(
                    symbol="BTCUSDT",
                    strategy=StrategyName.momentum,
                    action=ManualTradeAction.buy,
                    quantity=1,
                    risk_budget_amount=20,
                    stop_price=stop_price,
                    target_price=target_price,
                ),
                user_id="test-user",
            )

        assert db.execute(select(func.count()).select_from(PaperPosition)).scalar_one() == 0

    engine.dispose()


def test_position_review_requires_owned_closed_position() -> None:
    engine = create_engine("sqlite://")
    Base.metadata.create_all(bind=engine)
    service = PaperTradingService()

    with Session(engine) as db:
        closed_position = PaperPosition(
            user_id="user-one",
            symbol="BTCUSDT",
            strategy_name="momentum",
            status="CLOSED",
            quantity=0,
            entry_price=100,
            current_price=105,
            entry_date=date.today(),
        )
        open_position = PaperPosition(
            user_id="user-one",
            symbol="ETHUSDT",
            strategy_name="momentum",
            status="OPEN",
            quantity=1,
            entry_price=100,
            current_price=105,
            entry_date=date.today(),
        )
        db.add_all([closed_position, open_position])
        db.commit()

        result = service.update_position_review(
            db=db,
            user_id="user-one",
            position_id=closed_position.id,
            review_note="Followed the plan.",
        )
        assert result is not None
        assert result.review_note == "Followed the plan."

        assert service.update_position_review(
            db=db,
            user_id="user-two",
            position_id=closed_position.id,
            review_note="Should not access this.",
        ) is None

        with pytest.raises(ValueError, match="only be saved after the position is closed"):
            service.update_position_review(
                db=db,
                user_id="user-one",
                position_id=open_position.id,
                review_note="Too early.",
            )

    engine.dispose()
