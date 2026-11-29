"""Public market data — candles and last price (spec §3).

Deliberately **not** part of the adapter seam. Adapters hold credentials, are
built one per account, and live inside the fan-out's per-leg deadline. This
module holds no credentials, is shared by every request, and never signs
anything, so:

  - a market-data outage cannot touch order routing;
  - a chart refresh can never accidentally be signed with a partner's key;
  - the data can be cached across accounts, which per-account adapters must not.

**Where a price comes from** is now decided by what is connected: the exchanges
with active accounts are tried first, in order of how many accounts sit on
them, and only then the configured public fallbacks. The panel therefore marks
against the venue the orders actually go to. Providers are tried in order and
the first that answers wins.

When none does, this module **raises**. There is no synthetic fallback: a
trading panel that draws invented candles is how someone reads a number that
was never real, and no badge makes that safe. Callers turn the failure into an
explicit "no feed" state — never into a price. Downloaded history (see
``apps.exchanges.catalogue``) is the one thing served when the live feed is
down, and it is labelled ``live: false`` with the exchange that produced it,
because a stored bar is old rather than invented.

Every real provider call is timed and the round trip is cached per provider, so
the panel can show the engine's actual latency to the exchange rather than only
the browser's latency to the engine.
"""

from __future__ import annotations

import logging
import re
import time

import httpx
from django.conf import settings
from django.core.cache import cache

from apps.exchanges.base import MarketType
from apps.exchanges.feed_base import (
    DEFAULT_LIMIT,
    INTERVALS,
    MAX_LIMIT,
    RTT_TTL,
    STORED_MAX_LIMIT,
    Candle,
    HttpSource,
    MarketDataError,
    SymbolInfo,
    SymbolNotListed,
    Ticker,
    fetch_candles,
    last_rtt,
    record_rtt,
    resolve_proxy,
    split_pair,
)
from apps.exchanges.hyperliquid_markets import complete_symbol
from apps.exchanges.public_sources import (
    SOURCES,
    BinancePublicSource,
    BybitPublicSource,
)

logger = logging.getLogger(__name__)

CANDLE_TTL = 10
TICKER_TTL = 3
#: How long the last **real** quote may still be served after the venue stops
#: answering. The candle path has had this since it was written — downloaded
#: history is served when the live feed is down, labelled ``live: false``,
#: because a stored bar is old rather than invented. A quote is the same kind
#: of thing and had no such fallback: one 502 from the pinned venue and the
#: price went to "no feed", which on a venue that flaps for thirty seconds is
#: a blank top line and a system-error alert every three seconds for a panel
#: that is working perfectly. The price served here came from the exchange;
#: it is stamped with its age and never claims to be live, so ``_reference_price``
#: and the risk gate — both of which require ``live`` — still refuse it.
TICKER_GRACE = 60
#: A quote asks for less patience than a download. The shared transport waits
#: ``HTTP_TIMEOUT`` (8s), which is right for a page of candles and absurd for a
#: number that is cached for three seconds and re-asked for three seconds later:
#: a stalled venue held the panel's own request open for eight seconds to
#: answer "no feed", when the poll after it was already due. Long enough to
#: ride out a slow round trip, short enough that a dead one is not a hang.
TICKER_TIMEOUT = 4.0
#: How long a provider that just failed is skipped for. Without this, one dead
#: provider costs every request its full timeout before the fallback runs.
COOLDOWN = 60
#: The same, when that provider is the *only* one configured — which is what
#: `MARKET_DATA_PIN` means. There is no fallback to protect here, so the
#: cooldown is only rate-limiting a venue we still have to ask. A minute of it
#: is what left the panel drawing a chart hours old beside a live price: one
#: slow call, and the next four candle polls were answered from stored history
#: without ever reaching the exchange. Short enough that the following poll
#: always retries, long enough that a hard outage is not hammered.
SOLE_COOLDOWN = 5
#: How long the "which exchanges are connected" lookup is reused. The routing
#: path must not pay a query per chart tick, and this changes at human speed.
CONNECTED_TTL = 30

__all__ = [
    "BinancePublicSource",
    "BybitPublicSource",
    "Candle",
    "DEFAULT_LIMIT",
    "HttpSource",
    "INTERVALS",
    "MAX_LIMIT",
    "MarketDataError",
    "RTT_TTL",
    "SOURCES",
    "STORED_MAX_LIMIT",
    "SymbolInfo",
    "SymbolNotListed",
    "Ticker",
    "fetch_candles",
    "get_candles",
    "get_ticker",
    "last_rtt",
    "normalise_interval",
    "normalise_market",
    "normalise_symbol",
    "pinned_provider",
    "probe_latency",
    "provider_latency",
    "record_rtt",
    "resolve_proxy",
    "source_for",
    "split_pair",
]


def provider_latency() -> dict:
    """Measured engine→exchange round trips, in provider preference order.

    Null rather than a guess when nothing has been measured inside ``RTT_TTL``:
    an old number from a link that has since died is worse than no number.
    """
    rows = [
        {"provider": name, "ms": last_rtt(name)}
        for name in _configured_providers()
        if last_rtt(name) is not None
    ]
    return {
        "providers": rows,
        "provider": rows[0]["provider"] if rows else "",
        "ms": rows[0]["ms"] if rows else None,
    }


#: A probe runs at most this often, however many panels ask. The reading only
#: has to be fresher than ``RTT_TTL`` for the top bar to stay populated.
PROBE_EVERY = 25
#: What the probe asks for: the pair every venue here lists, and the smallest
#: window the feed will serve.
#:
#: Small on purpose. The reading is presented as the hop an order travels, so
#: it has to be a round trip and not a download — Hyperliquid's ticker call
#: returns the whole perp universe and timed at 1.25s against a venue whose
#: actual round trip is a fraction of that, which would have read as blowing
#: the spec §4 budget on a link that meets it comfortably.
PROBE_SYMBOL = "BTCUSDT"
PROBE_LIMIT = 10


def probe_latency() -> dict:
    """Measure the engine→exchange round trip if nothing recent exists.

    The readout used to be a by-product of whatever the panel happened to be
    polling. That broke in exactly the case it mattered: once bars stream over
    a WebSocket the REST polls drop to one every two minutes, ``RTT_TTL``
    expires, and "Exchange latency" goes blank on a deployment where everything
    is working. A settings page that never opens the chart never measured
    anything at all.

    So the engine measures it itself — one real ticker call, debounced across
    every connected panel, and only when the cached reading has gone stale.
    Still a real round trip to a real venue; never a synthesised number.
    """
    current = provider_latency()
    if current["ms"] is not None:
        return current
    # `add` is atomic on both cache backends: whichever panel wins runs the one
    # probe and the rest fall through to whatever is cached.
    if not cache.add("md:rtt:probe", 1, PROBE_EVERY):
        return current
    try:
        get_candles(symbol=PROBE_SYMBOL, interval="1m", limit=PROBE_LIMIT)
    except MarketDataError as exc:
        logger.info("latency probe found no provider: %s", exc)
    return provider_latency()


# --- resolution -------------------------------------------------------------


def connected_exchanges() -> list[str]:
    """Exchanges with an active account, most-used first.

    This is what makes the feed follow the accounts: connect Bybit keys and the
    chart starts quoting Bybit, with no configuration change anywhere.
    """
    cached = cache.get("md:connected")
    if cached is not None:
        return cached

    from django.db.models import Count

    from apps.accounts.models import AccountStatus, ConnectedAccount

    rows = (
        ConnectedAccount.objects.filter(status=AccountStatus.ACTIVE)
        .values("exchange")
        .annotate(n=Count("id"))
        .order_by("-n")
    )
    names = [row["exchange"] for row in rows if row["exchange"] in SOURCES]
    cache.set("md:connected", names, CONNECTED_TTL)
    return names


def pinned_provider() -> str:
    """The one venue the feed is pinned to, or "" when it follows the accounts.

    Returns "" for a pin naming an exchange with no public source rather than
    failing every price call — a typo in `.env` must not take the chart down.
    """
    name = settings.MARKET_DATA.get("PIN", "").strip()
    if not name:
        return ""
    if name not in SOURCES:
        logger.warning("MARKET_DATA_PIN=%r has no public source; ignoring", name)
        return ""
    return name


def _configured_providers() -> list[str]:
    """Connected exchanges first, then the configured public fallbacks.

    Unless the feed is pinned, in which case that venue is the whole list. A
    pin with a fallback behind it would still let the chart change venue, which
    is the thing the pin exists to prevent.
    """
    pin = pinned_provider()
    if pin:
        return [pin]

    ordered = list(connected_exchanges())
    for name in settings.MARKET_DATA["PROVIDERS"]:
        name = name.strip()
        if name in SOURCES and name not in ordered:
            ordered.append(name)
    return ordered


def source_for(exchange: str, *, timeout: float | None = None) -> HttpSource:
    """The public feed for one exchange. Raises for an exchange without one."""
    try:
        cls = SOURCES[exchange]
    except KeyError as exc:
        raise MarketDataError(f"no public market data source for {exchange!r}") from exc
    return cls(timeout=timeout) if timeout else cls()


#: How long an "this venue does not list that pair" note is suppressed for.
#: The pair does not become listed in the meantime, and the panel polls the
#: watchlist every few seconds — without this the log is nothing else.
UNLISTED_LOG_TTL = 3600


def _note_unlisted(name: str, exc: Exception) -> None:
    """Log an unlisted pair once an hour, not once a poll."""
    key = f"md:unlisted:{name}:{exc}"
    if cache.add(key, "1", UNLISTED_LOG_TTL):
        logger.info("market data provider %s does not list this pair: %s", name, exc)


#: How long an outage stays "already reported" for. The cooldown key cannot do
#: this job — it expires every ``SOLE_COOLDOWN`` seconds so the next poll
#: retries, which is exactly right for retrying and exactly wrong for logging:
#: a venue down for five minutes wrote sixty identical WARNINGs. One line when
#: it goes, one when it comes back, and the count of what happened in between.
OUTAGE_LOG_TTL = 900


def _cooling_off(name: str) -> bool:
    return cache.get(f"md:down:{name}") is not None


def _mark_down(name: str, exc: Exception, cooldown: int = COOLDOWN) -> None:
    """Hold this provider off, and report the outage **once**.

    Every failed attempt is still counted — the recovery line carries the
    total — because "it blipped twice" and "it was gone for ten minutes" are
    different facts and the second one is why a chart went blank.
    """
    cache.set(f"md:down:{name}", str(exc), cooldown)
    key = f"md:outage:{name}"
    try:
        failures = cache.incr(key)
    except ValueError:
        failures = 0
    if failures:
        return
    cache.set(key, 1, OUTAGE_LOG_TTL)
    logger.warning("market data provider %s unavailable: %s", name, exc)


def _mark_up(name: str) -> None:
    """Note that a provider answered again, if it had been reported down."""
    key = f"md:outage:{name}"
    failures = cache.get(key)
    if failures is None:
        return
    cache.delete(key)
    cache.delete(f"md:down:{name}")
    logger.info(
        "market data provider %s is answering again after %s failed call(s)", name, failures
    )


def _try_providers(call, *, what: str, timeout: float | None = None):
    """Run ``call(source)`` against each live provider; return (value, name).

    Raises ``MarketDataError`` when nothing answers. There is no fallback value:
    the only honest answer to "what is BTC worth" with every provider down is
    "we do not know".
    """
    if not settings.MARKET_DATA["ENABLED"]:
        raise MarketDataError("market data is disabled")

    configured = _configured_providers()
    if not configured:
        raise MarketDataError("no market data provider is configured")

    # A pin leaves exactly one provider, and a cooldown that assumes a fallback
    # behind it then holds the whole feed off a venue we have no alternative to.
    cooldown = SOLE_COOLDOWN if len(configured) == 1 else COOLDOWN

    reasons: list[str] = []
    unlisted = 0
    for name in configured:
        if _cooling_off(name):
            reasons.append(f"{name}: cooling off ({cache.get(f'md:down:{name}')})")
            continue
        try:
            value = call(SOURCES[name](timeout=timeout) if timeout else SOURCES[name]())
        except SymbolNotListed as exc:
            # Not an outage: this venue answered, and the answer is that it does
            # not list this pair. Marking it down would hold the *whole* feed off
            # a working provider because of one symbol — under MARKET_DATA_PIN,
            # off the only provider there is. Try the next one, say why if none
            # of them lists it, and log once rather than on every poll.
            unlisted += 1
            reasons.append(f"{name}: {exc}")
            _note_unlisted(name, exc)
            # It answered, so if it had been reported down it is back — one
            # symbol nobody lists must not leave a working venue marked as an
            # outage that never gets a recovery line.
            _mark_up(name)
        except (MarketDataError, httpx.HTTPError, KeyError, ValueError, IndexError) as exc:
            _mark_down(name, exc, cooldown)
            reasons.append(f"{name}: {exc}")
        except Exception as exc:  # noqa: BLE001 - one bad provider is not a 500
            _mark_down(name, exc, cooldown)
            reasons.append(f"{name}: {exc}")
            logger.exception("unexpected market data failure fetching %s", what)
        else:
            _mark_up(name)
            return value, name
    detail = f"no provider could serve {what} — " + "; ".join(reasons)
    # Every provider answered, and the answer was that none of them lists this
    # pair. Nothing is down — there is simply no such market here, which is the
    # ordinary state of a Binance-named pair under a Hyperliquid pin, and of
    # every spot pair under it. Callers turn this into 404 rather than 503, so
    # a pair the pinned venue does not carry stops reporting a *system fault*
    # on every poll of a panel that is working perfectly.
    if unlisted and unlisted == len(configured):
        raise SymbolNotListed(detail)
    raise MarketDataError(detail)


def normalise_interval(value: str | None) -> str:
    interval = (value or "1m").lower()
    if interval not in INTERVALS:
        raise ValueError(f"unsupported interval {value!r}")
    return interval


#: What a typed pair may carry between its halves: ``NVDA/USDC``, ``NVDA USDC``,
#: ``BTC-USDT``. None of them is part of any venue's symbol, and every one is
#: illegal in a Channels group name, which is where a symbol ends up.
_SYMBOL_SEPARATORS = re.compile(r"[\s/_\-]+")
#: The platform's canonical form: an optional HIP-3 dex prefix, then the pair.
_SYMBOL = re.compile(r"^(?:[A-Z0-9]{1,16}:)?[A-Z0-9]{2,40}$")


def normalise_symbol(value: str | None, default: str = "BTCUSDT") -> str:
    """A typed or stored pair -> the platform's canonical symbol.

    ``nvda/usdc`` -> ``XYZ:NVDAUSDC``. Raises ``ValueError`` for anything that
    still is not a symbol once the separators are gone, so no caller has to
    trust a client string as a cache key, a group name or a venue parameter.
    """
    # Completed before it is checked: ``W`` and ``S`` are listed coins whose
    # bare names are shorter than any pair, and only the completed form
    # (``WUSDC``) is the symbol. Completion is dictionary lookups, safe on junk.
    symbol = complete_symbol(_SYMBOL_SEPARATORS.sub("", (value or default).strip().upper()))
    if not _SYMBOL.match(symbol):
        raise ValueError(f"unsupported symbol {value!r}")
    return symbol


def normalise_market(value: str | None) -> MarketType:
    try:
        return MarketType(value or "futures")
    except ValueError as exc:
        raise ValueError(f"unsupported market {value!r}") from exc


def get_candles(
    *,
    symbol: str,
    interval: str = "1m",
    market: MarketType = MarketType.FUTURES,
    limit: int = DEFAULT_LIMIT,
    end: int | None = None,
) -> dict:
    """Real candles plus provenance, or ``MarketDataError``. Never invented data.

    ``end`` (UNIX seconds) asks for the window *before* that moment, which is
    how the chart pans back into downloaded history.
    """
    symbol = symbol.upper()
    # Two ceilings, because there are two sources. What a *venue* is asked for
    # stays at MAX_LIMIT — that is a page of an HTTP API on someone else's rate
    # limit. What the *archive* may return is far higher: it is a local table
    # with an index on exactly this query, and serving depth out of it is the
    # whole reason bars are kept.
    limit = max(10, min(limit, STORED_MAX_LIMIT))
    venue_limit = min(limit, MAX_LIMIT)
    key = f"md:candles:{symbol}:{interval}:{market.value}:{limit}:{end or 0}"
    cached = cache.get(key)
    if cached is not None:
        return cached

    try:
        candles, provider = _try_providers(
            lambda source: fetch_candles(
                source, symbol=symbol, interval=interval, market=market, limit=venue_limit, end=end
            ),
            what="candles",
        )
        if not candles:
            raise MarketDataError(f"{provider}: no candles for {symbol}")
    except MarketDataError as exc:
        # Downloaded history is real exchange data that is merely old. Serving
        # it beats a blank chart, but it is never presented as live.
        stored = stored_candles(
            symbol=symbol,
            interval=interval,
            market=market,
            limit=limit,
            end=end,
            # A pin says one venue may answer for this pair. History downloaded
            # from another one is still real, but it is another venue's prices
            # under a badge naming the pin — exactly the substitution the pin
            # exists to prevent. Better a blank chart than a quiet hand-off.
            exchange=pinned_provider(),
        )
        if not stored:
            raise
        payload = {
            "symbol": symbol,
            "interval": interval,
            "market": market.value,
            "source": stored[1],
            "live": False,
            "stored": True,
            "pinned": pinned_provider(),
            "feed_error": str(exc),
            "provider_ms": None,
            "candles": [candle.as_dict() for candle in stored[0]],
        }
        cache.set(key, payload, CANDLE_TTL)
        return payload

    _archive(provider=provider, symbol=symbol, interval=interval, market=market, candles=candles)
    series, from_archive = _with_archived_depth(
        symbol=symbol, interval=interval, market=market, limit=limit, end=end, live=candles
    )

    payload = {
        "symbol": symbol,
        "interval": interval,
        "market": market.value,
        "source": provider,
        # Kept on the wire and always true: every payload that reaches a client
        # came from an exchange. Nothing else can produce one any more.
        "live": True,
        "stored": False,
        # How many of the bars below the venue could not reach and the archive
        # supplied. Still real exchange data — it was downloaded from a venue
        # and is stamped with which one — but older than this call, so the panel
        # can say how deep the scrollback it is showing actually is.
        "stored_bars": from_archive,
        # Which venue this desk is *locked* to, or "" when the feed follows the
        # connected accounts. On the wire so the chart can name the pin rather
        # than only naming whoever happened to answer — those are the same
        # string today and a different promise, and the admin sizing an order
        # off this price is entitled to know which one they are looking at.
        "pinned": pinned_provider(),
        "provider_ms": last_rtt(provider),
        "candles": [candle.as_dict() for candle in series],
    }
    cache.set(key, payload, CANDLE_TTL)
    return payload


def _archive(*, provider: str, symbol: str, interval: str, market: MarketType, candles) -> None:
    """Keep the closed bars this call just fetched.

    Guarded by what is already on disk, so a chart polling every fifteen seconds
    offers the one bar that closed since the last poll rather than re-offering
    three hundred that are already stored.
    """
    from apps.exchanges import candlestore

    if not settings.MARKET_DATA.get("ARCHIVE"):
        return
    candlestore.persist_quietly(
        exchange=provider,
        symbol=symbol,
        market=market,
        interval=interval,
        candles=candles,
        since=candlestore.newest_stored(
            symbol=symbol, interval=interval, market=market, exchange=provider
        ),
    )


def _with_archived_depth(
    *,
    symbol: str,
    interval: str,
    market: MarketType,
    limit: int,
    end: int | None,
    live: list[Candle],
) -> tuple[list[Candle], int]:
    """The live bars, backed by however much more of the window is archived.

    A venue serves one page — a thousand bars at best, five hundred on most, and
    Hyperliquid caps at five thousand *ever*. The archive has whatever the
    platform has seen since it was first pointed at the pair, which after a
    backfill is a year. Asking for both and merging is what lets the chart pan
    back past the page the exchange is willing to return, and the live copy wins
    every collision because it is the exchange's current word on that bar.

    A pin restricts the archived half to the pinned venue: another exchange's
    bars under a badge naming the pin is exactly the substitution a pin exists
    to prevent.
    """
    from apps.exchanges import candlestore

    if len(live) >= limit:
        return live, 0
    stored = candlestore.read_window(
        symbol=symbol,
        interval=interval,
        market=market,
        limit=limit,
        end=end,
        exchange=pinned_provider(),
    )
    if not stored:
        return live, 0
    merged = candlestore.merge(stored[0], live)[-limit:]
    fresh = {candle.time for candle in live}
    return merged, sum(1 for candle in merged if candle.time not in fresh)


def stored_candles(
    *,
    symbol: str,
    interval: str,
    market: MarketType,
    limit: int,
    end: int | None = None,
    exchange: str = "",
) -> tuple[list[Candle], str] | None:
    """The newest ``limit`` archived bars at or before ``end``, oldest first.

    ``exchange`` restricts the answer to one venue's download; empty means any.
    The archive itself lives in `exchanges.candlestore`; this name stays because
    the 503 path below and the tests both reach for it.
    """
    from apps.exchanges import candlestore

    return candlestore.read_window(
        symbol=symbol, interval=interval, market=market, limit=limit, end=end, exchange=exchange
    )


def get_ticker(*, symbol: str, market: MarketType = MarketType.FUTURES) -> dict:
    """The last price, or ``MarketDataError``. Never an invented number.

    Within ``TICKER_GRACE`` of a successful call, a venue that has stopped
    answering is covered by that call's own quote — real exchange data, stamped
    with its age and marked ``live: false``, exactly as downloaded history
    covers the chart. Past the grace it raises, and the panel says "no feed".
    """
    symbol = symbol.upper()
    key = f"md:ticker:{symbol}:{market.value}"
    cached = cache.get(key)
    if cached is not None:
        return cached

    try:
        ticker, provider = _try_providers(
            lambda source: source.ticker(symbol=symbol, market=market),
            what="ticker",
            timeout=TICKER_TIMEOUT,
        )
    except SymbolNotListed:
        # The venue answered and has no such market. A quote from before it was
        # delisted is not the answer to that question.
        raise
    except MarketDataError as exc:
        stale = _stale_ticker(symbol, market, exc)
        if stale is None:
            raise
        return stale

    payload = {
        **ticker.as_dict(),
        "market": market.value,
        "source": provider,
        "live": True,
        "stale": False,
        "age_s": 0,
        "pinned": pinned_provider(),
        "provider_ms": last_rtt(provider),
    }
    cache.set(key, payload, TICKER_TTL)
    # The same payload, kept far longer than it is served as fresh. This is the
    # only thing that stands between a flapping venue and a blank price.
    cache.set(_last_ticker_key(symbol, market), payload, TICKER_GRACE)
    return payload


def _last_ticker_key(symbol: str, market: MarketType) -> str:
    return f"md:ticker:last:{symbol}:{market.value}"


def _stale_ticker(symbol: str, market: MarketType, exc: MarketDataError) -> dict | None:
    """The last real quote for this pair, if one is still inside the grace.

    Returned with ``live`` false and its own age, so every caller that needs a
    current price — sizing, the risk gate's drift check — refuses it on the
    flag it already reads, and the panel greys the number rather than dropping
    it. ``None`` when there is nothing recent enough, and then the outage is
    the answer.
    """
    payload = cache.get(_last_ticker_key(symbol, market))
    if not payload:
        return None
    age = max(0, int(time.time()) - int(payload.get("at") or 0))
    if age > TICKER_GRACE:
        return None
    return {
        **payload,
        "live": False,
        "stale": True,
        "age_s": age,
        "feed_error": str(exc),
    }
