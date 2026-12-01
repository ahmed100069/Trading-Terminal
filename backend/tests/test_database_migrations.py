from __future__ import annotations

from sqlalchemy import create_engine, inspect, text

from app.core import database


def test_ownership_migration_preserves_existing_unowned_rows(monkeypatch, tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE paper_positions (id INTEGER PRIMARY KEY)")
        connection.exec_driver_sql("CREATE TABLE alert_events (id INTEGER PRIMARY KEY)")
        connection.exec_driver_sql("INSERT INTO paper_positions (id) VALUES (7)")
        connection.exec_driver_sql("INSERT INTO alert_events (id) VALUES (9)")

    monkeypatch.setattr(database, "engine", engine)
    database.create_database()

    position_columns = {column["name"] for column in inspect(engine).get_columns("paper_positions")}
    assert "user_id" in position_columns
    assert "risk_budget_amount" in position_columns
    assert "planned_stop_price" in position_columns
    assert "planned_target_price" in position_columns
    assert "planned_risk_amount" in position_columns
    assert "review_note" in position_columns
    assert "user_id" in {column["name"] for column in inspect(engine).get_columns("alert_events")}
    with engine.connect() as connection:
        assert connection.execute(
            text(
                "SELECT id, user_id, risk_budget_amount, planned_stop_price, "
                "planned_target_price, planned_risk_amount, review_note "
                "FROM paper_positions WHERE id = 7"
            )
        ).one() == (7, None, None, None, None, None, None)
        assert connection.execute(text("SELECT id, user_id FROM alert_events WHERE id = 9")).one() == (9, None)

    engine.dispose()


def test_signal_scan_strategy_migration_marks_existing_scans_as_legacy(monkeypatch, tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy-signals.db'}")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE signal_scan_runs ("
            "id INTEGER PRIMARY KEY, status VARCHAR(32) NOT NULL, started_at DATETIME NOT NULL, "
            "completed_at DATETIME, total_symbols INTEGER NOT NULL DEFAULT 0, "
            "scanned_symbols INTEGER NOT NULL DEFAULT 0, failed_symbols_count INTEGER NOT NULL DEFAULT 0, "
            "provider_status JSON NOT NULL, signals JSON NOT NULL, failures JSON NOT NULL, error_message TEXT)"
        )
        connection.exec_driver_sql(
            "INSERT INTO signal_scan_runs "
            "(id, status, started_at, provider_status, signals, failures) "
            "VALUES (4, 'completed', '2026-01-01 08:00:00', '[]', '[]', '[]')"
        )

    monkeypatch.setattr(database, "engine", engine)
    database.create_database()

    columns = {column["name"] for column in inspect(engine).get_columns("signal_scan_runs")}
    assert "strategy_version" in columns
    with engine.connect() as connection:
        assert connection.execute(
            text("SELECT strategy_version FROM signal_scan_runs WHERE id = 4")
        ).scalar_one() == 1

    engine.dispose()