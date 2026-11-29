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
from apps.exchanges.hyperliquid_markets import MARKETS
from apps.exchanges.marketdata import normalise_symbol
from apps.exchanges.public_sources import hyperliquid_coin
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
        # Hyperliquid has no USDT; a builder-dex market exists there alone, so
        # a USDT or USD quote can only mean its USDC market (2026-11-29: the
        # chart read "no price feed" for NVDAUSDT and every other HIP-3 pair).
        ("NVDAUSDT", "XYZ:NVDAUSDC"),
        ("NVDA/USD", "XYZ:NVDAUSDC"),
        ("xyz:NVDAUSDT", "XYZ:NVDAUSDC"),
        ("GOLDUSDT", "XYZ:GOLDUSDC"),
        # A main-dex coin keeps the cross-venue name the other exchanges route.
        ("HYPEUSDT", "HYPEUSDT"),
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
    # Keyed by the row that asked, so a saved NVDAUSDT row gets its price.
    assert [t["symbol"] for t in body["tickers"]] == ["NVDA USDC"]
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


#: The venue's names map as ``HyperliquidPublicSource._names`` builds it: every
#: listed coin, keyed upper-cased, valued as the venue spells it.
_NAMES = {coin.upper(): coin for coin, _ in MARKETS}


@pytest.mark.parametrize(("coin", "label"), MARKETS, ids=[coin for coin, _ in MARKETS])
def test_every_listed_market_resolves_however_it_is_named(coin, label):
    """Each row of ``MARKETS`` — the next one added included — reaches the
    venue's own coin from every spelling the panel or a cookie can produce.

    The guard for "newly added coins": a market that only resolves when typed
    exactly as listed is a chart that says "no price feed" for a typo.
    """
    dex, _, base = coin.upper().rpartition(":")
    # A base listed on two dexes (UNITREE on xyz and para) is two instruments:
    # only a spelling that names the dex may reach either.
    ambiguous = sum(c.upper().rpartition(":")[2] == base for c, _ in MARKETS) > 1
    spellings = [f"{coin}/USDC", f"{coin.upper()}USDC"]
    if dex:
        spellings += [f"{dex}:{base}USDT", f"{dex}:{base}/USD"]
    if not ambiguous:
        spellings += [base, f"{base}/USDC"]
        if dex:
            # Builder-dex markets have no other venue: USDT and USD mean USDC.
            spellings += [f"{base}USDT", f"{base}/USD"]
    for typed in spellings:
        symbol = normalise_symbol(typed)
        assert hyperliquid_coin(symbol, _NAMES) == coin, (typed, symbol)
        assert streamhub.room_key(symbol=symbol, interval="1m", market=MarketType.FUTURES)


def test_a_dexless_coin_name_finds_its_builder_dex_only_when_unambiguous():
    names = {"BTC": "BTC", "XYZ:NVDA": "xyz:NVDA", "XYZ:GOLD": "xyz:GOLD", "ABC:GOLD": "abc:GOLD"}
    assert hyperliquid_coin("NVDAUSDT", names) == "xyz:NVDA"
    assert hyperliquid_coin("BTCUSDT", names) == "BTC"
    assert hyperliquid_coin("GOLDUSDT", names) is None


def _catalogue():
    from apps.exchanges.catalogue import store_symbols
    from apps.exchanges.feed_base import SymbolInfo

    def row(symbol, base, quote):
        return SymbolInfo(symbol=symbol, base=base, quote=quote, native=base,
                          volume_24h=None)

    store_symbols("hyperliquid", MarketType.FUTURES,
                  [row("XYZ:NVDAUSDC", "XYZ:NVDA", "USDC"), row("BTCUSDC", "BTC", "USDC")])
    store_symbols("bybit", MarketType.FUTURES,
                  [row("NVDAUSDT", "NVDA", "USDT"), row("BTCUSDT", "BTC", "USDT")])


@pytest.mark.django_db
def test_pinned_the_picker_offers_only_what_the_pinned_venue_prices(admin_client):
    """Bybit's NVDAUSDT in the picker was how the chart got to "no price feed"."""
    _catalogue()
    rows = admin_client.get("/api/trading/market/symbols/").json()["symbols"]
    assert sorted(r["symbol"] for r in rows) == ["BTCUSDC", "XYZ:NVDAUSDC"]
    assert {e for r in rows for e in r["exchanges"]} == {"hyperliquid"}


@pytest.mark.django_db
def test_unpinned_the_picker_is_the_union_again(admin_client, settings):
    settings.MARKET_DATA = {**settings.MARKET_DATA, "PIN": ""}
    _catalogue()
    rows = admin_client.get("/api/trading/market/symbols/").json()["symbols"]
    assert {r["symbol"] for r in rows} == {"BTCUSDC", "XYZ:NVDAUSDC", "NVDAUSDT", "BTCUSDT"}
