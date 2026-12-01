import httpx

from app.services.market_data_service import MarketDataService


def test_yahoo_chart_falls_back_to_stale_cache(monkeypatch) -> None:
    service = MarketDataService()
    cache_key = "INFY.NS:1mo:1d"
    stale_payload = {"chart": {"result": [{"meta": {"regularMarketPrice": 1161.7}}]}}
    service._yahoo_cache[cache_key] = (__import__("time").time(), stale_payload)

    def unavailable(*args, **kwargs):
        request = httpx.Request("GET", args[0])
        response = httpx.Response(429, request=request)
        return response

    monkeypatch.setattr(
        "app.services.market_data_service._YAHOO_CLIENT.get",
        unavailable,
    )

    assert service._get_yahoo_chart("INFY.NS", "1mo", "1d") is stale_payload
