"""A typed pair is cleaned once, at the boundary, before it names anything.

Production regression (2026-11-27): the admin typed ``NVDA/USDC`` into the
symbol picker. The string became a Channels group name, ``group_add`` raised,
the socket died, and the panel reconnected with the same symbol from its
cookie — ~170 ``daphne.server`` errors every ten minutes for a day, and a pump
for a coin Hyperliquid does not list (it is ``xyz:NVDA``).
"""

from __future__ import annotations

import asyncio

import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from django.contrib.auth.models import User

from apps.exchanges.base import MarketType
from apps.exchanges.marketdata import normalise_symbol
from apps.trading import streamhub
from apps.trading.consumers import TradingConsumer


@pytest.mark.parametrize(
    ("typed", "canonical"),
    [
        ("NVDA/USDC", "XYZ:NVDAUSDC"),
        ("NVDA USDC", "XYZ:NVDAUSDC"),
        ("nvda", "XYZ:NVDAUSDC"),
        ("SILVER/USDC", "XYZ:SILVERUSDC"),
        ("xyz:NVDA/USDC", "XYZ:NVDAUSDC"),
        ("xyz:XYZ100", "XYZ:XYZ100USDC"),
        ("BTC/USDT", "BTCUSDT"),
        ("btc-usdt", "BTCUSDT"),
        ("BTC", "BTCUSDC"),
        ("kPEPE/USDC", "KPEPEUSDC"),
        ("1000PEPEUSDT", "1000PEPEUSDT"),
        # Not on the list: cleaned, never guessed at.
        ("FOO/USDT", "FOOUSDT"),
        (None, "BTCUSDT"),
    ],
)
def test_typed_pairs_reach_their_canonical_symbol(typed, canonical):
    assert normalise_symbol(typed) == canonical


@pytest.mark.parametrize("typed", ["$$$", "BTC;DROP", "A", "X" * 60, "a:b:c", "БТЦ"])
def test_what_is_still_not_a_symbol_is_refused(typed):
    with pytest.raises(ValueError):
        normalise_symbol(typed)


@pytest.mark.parametrize("typed", ["NVDA/USDC", "NVDA USDC", "xyz:SILVER/USDC", "BTC-USDT"])
def test_every_normalised_symbol_is_a_legal_group_name(typed):
    for market in MarketType:
        key = streamhub.room_key(
            symbol=normalise_symbol(typed), interval="1m", market=market
        )
        assert all(c.isalnum() or c in "-_." for c in key)
        assert len(key) < 100


def test_rest_endpoints_clean_the_symbol(admin_client, monkeypatch):
    from apps.trading import market_views

    asked = []

    def fake_ticker(*, symbol, market):
        asked.append(symbol)
        return {"symbol": symbol, "price": "1", "live": True}

    monkeypatch.setattr(market_views, "get_ticker", fake_ticker)
    assert admin_client.get("/api/trading/market/ticker/?symbol=NVDA/USDC").json()[
        "symbol"
    ] == "XYZ:NVDAUSDC"
    assert admin_client.get("/api/trading/market/ticker/?symbol=$$$").status_code == 400
    body = admin_client.get("/api/trading/market/tickers/?symbols=NVDA USDC,$$$").json()
    assert [t["symbol"] for t in body["tickers"]] == ["XYZ:NVDAUSDC"]
    assert body["unavailable"] == ["$$$"]
    assert asked == ["XYZ:NVDAUSDC", "XYZ:NVDAUSDC"]


@database_sync_to_async
def _staff() -> User:
    return User.objects.create_user("boss", password="pw12345!", is_staff=True)


@pytest.mark.django_db(transaction=True)
@pytest.mark.asyncio
async def test_a_typed_pair_does_not_kill_the_socket(monkeypatch):
    joined = []

    async def fake_pump(key, *, symbol, interval, market):
        joined.append((key, symbol))
        await asyncio.Event().wait()

    monkeypatch.setattr(streamhub, "_pump", fake_pump)
    communicator = WebsocketCommunicator(TradingConsumer.as_asgi(), "/ws/trading/")
    communicator.scope["user"] = await _staff()
    connected, _ = await communicator.connect()
    assert connected
    await communicator.receive_json_from()  # greeting

    await communicator.send_json_to(
        {"type": "subscribe_market", "symbol": "NVDA/USDC", "interval": "1m", "market": "futures"}
    )
    await communicator.send_json_to(
        {"type": "subscribe_market", "symbol": "$$$", "interval": "1m", "market": "futures"}
    )
    refused = await communicator.receive_json_from()
    assert refused["type"] == "market_stream_down"
    assert refused["symbol"] == "$$$"
    await asyncio.sleep(0.01)
    assert joined == [("md.futures.XYZ-NVDAUSDC.1m", "XYZ:NVDAUSDC")]

    # Still open and answering: the old failure closed it here.
    await communicator.send_json_to({"type": "ping"})
    assert (await communicator.receive_json_from())["type"] == "pong"
    await communicator.disconnect()
    await streamhub.shutdown()
