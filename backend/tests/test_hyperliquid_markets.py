"""Q43: the Hyperliquid market list, and the symbol path its names travel."""

from __future__ import annotations

import pytest

from apps.core.money import D
from apps.exchanges.hyperliquid_markets import BUILDER_DEXES, BY_SYMBOL, MARKETS, RANK, dex_of
from apps.trading.order_views import _symbol


def test_the_list_is_the_admins_three_hundred_markets_in_order():
    assert len(MARKETS) == 300
    assert MARKETS[0] == ("BTC", "Bitcoin")
    assert MARKETS[2] == ("xyz:XYZ100", "Nasdaq index (Derivatives)")
    assert MARKETS[-1] == ("PIXEL", "Pixels")
    # Venue spellings survive verbatim: prefix, colon and the lowercase k.
    coins = {coin for coin, _ in MARKETS}
    assert {"kPEPE", "kSHIB", "kBONK", "kLUNC", "kNEIRO", "kFLOKI"} <= coins
    assert {"xyz:UNITREE", "para:UNITREE"} <= coins


def test_every_market_has_one_platform_symbol():
    assert len(BY_SYMBOL) == len(MARKETS)
    assert BY_SYMBOL["XYZ:XYZ100USDC"] == ("xyz:XYZ100", "Nasdaq index (Derivatives)")
    assert BY_SYMBOL["KPEPEUSDC"][0] == "kPEPE"
    assert RANK["BTCUSDC"] == 0


def test_builder_dexes_are_derived_from_the_list():
    assert BUILDER_DEXES == ("xyz", "para")
    assert dex_of("xyz:XYZ100") == "xyz"
    assert dex_of("BTC") == ""


@pytest.mark.parametrize("coin", [coin for coin, _ in MARKETS])
def test_every_listed_market_passes_the_order_symbol_check(coin):
    """A listed market the order endpoint refused would be offered and untradeable."""
    assert _symbol({"symbol": f"{coin}USDC"}) == f"{coin.upper()}USDC"


@pytest.mark.parametrize("bad", ["BTC/USDT", "xyz::BTCUSDC", ":BTCUSDC", "BTC USDT", "x"])
def test_the_order_symbol_check_still_refuses_what_is_not_a_pair(bad):
    with pytest.raises(ValueError):
        _symbol({"symbol": bad})


@pytest.mark.django_db
def test_the_catalogue_names_listed_markets_as_the_venue_does_and_lists_them_first():
    from django.contrib.auth import get_user_model
    from django.test import Client

    from apps.exchanges.base import MarketType
    from apps.exchanges.catalogue import store_symbols
    from apps.exchanges.feed_base import SymbolInfo

    def row(symbol: str, base: str, native: str, volume: str) -> SymbolInfo:
        return SymbolInfo(symbol=symbol, base=base, quote="USDC", native=native,
                          volume_24h=D(volume))

    store_symbols(
        "hyperliquid",
        MarketType.FUTURES,
        [
            row("NOTLISTEDUSDC", "NOTLISTED", "NOTLISTED", "999999999"),
            row("KPEPEUSDC", "KPEPE", "kPEPE", "5"),
            row("XYZ:XYZ100USDC", "XYZ:XYZ100", "xyz:XYZ100", "10"),
            row("BTCUSDC", "BTC", "BTC", "1"),
        ],
    )
    user = get_user_model().objects.create_user("admin", password="pw", is_staff=True)
    client = Client()
    client.force_login(user)

    body = client.get("/api/trading/market/symbols/").json()
    rows = body["symbols"]
    assert [r["symbol"] for r in rows] == [
        "BTCUSDC", "XYZ:XYZ100USDC", "KPEPEUSDC", "NOTLISTEDUSDC"
    ]
    by = {r["symbol"]: r for r in rows}
    assert by["XYZ:XYZ100USDC"]["display"] == "xyz:XYZ100/USDC"
    assert by["XYZ:XYZ100USDC"]["name"] == "Nasdaq index (Derivatives)"
    assert by["KPEPEUSDC"]["display"] == "kPEPE/USDC"
    assert "display" not in by["NOTLISTEDUSDC"]
