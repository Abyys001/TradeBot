# TradeBot

Order-routing / execution layer. The admin trades once through one interface;
every action (entry, SL/TP change, close) fans out over API to N connected
accounts across ~10 exchanges, each account an isolated connection.

**Not an exchange. Not a signal service.** It holds live trading credentials for
real partner capital — see "Security invariants" below before touching anything.

## Status

Working end to end: the fan-out engine, sizing, SL/TP policy, credential
encryption, staff-gated order routing, per-account trade history, the WebSocket
channel, all eight exchange adapters, a public market-data feed with live
mark-to-market PnL, the runtime emergency halt, a watchlist, an installable
(PWA) bilingual Nuxt panel with draggable chart order lines, and a financial
ledger (manual deposits/withdrawals, per-account PnL since inception, a global
profit split), **bot mode** — a Pine Script **v5/v6** engine (the v1 subset
**plus user-defined types, methods and enums**, and plus what a *published*
strategy is actually made of: line wrapping, drawing objects accepted and drawn
nowhere, colours as ordinary values, `syminfo.*`/`timeframe.*`/`chart.*`, the
`strategy.*` performance figures, and TradingView's Properties tab honoured by
the backtest — `docs/decisions.md` Q24 amendments, `apps/pine/properties.py`,
editable per bot from the panel's Properties tab, which names every setting that
stops at the backtest),
backtest, supervisor and panel (`docs/bots.md`) — **with one warm-up shared by
the live loop and the backtest** (`feed.strategy_warmup`; when they differed, a
bot traded a strategy its own report had never described, Q38) — gated
per account by **one hand per account** — the admin's ticket or one bot
(`ConnectedAccount.bot`, Q42) — so **several bots run at once** on disjoint
books while the admin trades the manual accounts, with **how a trade ends as a policy rather than a constant** (Q37:
`protected` is spec §3's required stop-and-target and stays the default;
`strategy_managed` makes them optional and treats the strategy's own exit — a
`strategy.close`, a reversal, a level it computed — as the instruction that
closes the position at any PnL, with an optional `safety_net_pct` resting at
the venue for when this platform is not running), and **bots that take their
signals from outside** (`BUY`/`SELL`/`EXIT_BUY`/`EXIT_SELL` posted to
`apps/signals/`, joined to the *same* order path a Pine bar takes), and **a
manual control tab for when TradingView and the bot disagree** (Q41: open or
close this bot's position by hand, on that same order path, with the bot still
running the strategy and its own next exit signal closing what was opened by
hand — and a hand-*closed* side not re-entered until the script stops asking
and asks again) — and an
**optional security layer**: one On/Off row per control on
`/settings`, every one off by default, none of them on the order-routing path
(`docs/security-plan.md`).
**~2370 backend tests pass** (the DB-backed ones need Postgres; `./run.sh
setup`), **`ruff` clean, Nuxt build and typecheck clean.**

Every section of `docs/spec/platform-spec.md` is implemented. Two departures are
recorded rather than silent: failure notices moved from a docked card into a
top-bar notification centre (Q16 — they covered the chart), and success
confirmations, which §10 left open, are transient toasts while failures still
never expire.

Verified against a live stack, not assumed: an order routed across three demo
accounts of $10 / $50 / $100 produced margins of $9.90 (rejected — below the
exchange step), $49.50 and $99.00, fanned out in 0.3ms, amended, and closed,
with the skipped account raising a persistent notification.

**Not yet done** — see the caveats in `docs/adapters.md`
(every question is answered; `docs/decisions.md` holds them):

- Real exchange adapters are written from the vendored docs and unit-tested
  against mocked transports, but **none has been run against a live exchange or
  testnet**. Do that on testnet before any real capital. Reading them once for
  Q33's scale-out found a live example of why: Toobit's `place_order` accepted
  `reduce_only` and ignored it, deriving the hedge-mode `positionSide` from the
  order side, so a reduce-only sell against a long would have opened a short.
  Fixed, and still only proved against a mock.
- LBank futures is impossible to implement (Q10); the adapter raises
  `NotSupported` rather than guessing.
- Hyperliquid **agent wallets cannot withdraw** — answered by the admin, Q11,
  and no testnet drill gates the release. **Do not modify the Hyperliquid
  adapter's signing or permission handling.** Its market handling was opened
  once, by the admin, for HIP-3 builder dexes and case-sensitive coin names
  (Q43: per-dex reads, sizing off that dex's balance, isolated leverage there).
  Enforcement is unchanged: four exchanges (Hyperliquid, LBank, Gate,
  Toobit) publish no permission endpoint, so `verify_credentials` still reports
  the check as unprovable rather than quietly passing it, a key that proves
  withdrawal rights is still refused at connect time, and
  `ConnectedAccount.clean()` still blocks activating an unchecked credential.
  The panel shows no "unverified" badge — a permanent warning nobody can act on
  is alarm fatigue, not a dropped check.
- What Hyperliquid access *does* need watching is **expiry**: an agent approval
  lasts at most 180 days and the exchange **prunes** the wallet rather than
  refusing it, so a lapse is a silent disconnection. `apps/accounts/credentials.py`
  counts down to `ConnectedAccount.credential_expires_at`, raises a persistent
  notice inside `CREDENTIAL_EXPIRY_WARN_DAYS` (21) and clears it on renewal.
  Reported, never enforced — an expiring credential still trades.
- Market data is a **public** feed (no credentials, Q13). It is **pinned to
  Hyperliquid** by default (`MARKET_DATA_PIN`): one venue, no hand-off, so the
  chart cannot change exchange behind the admin's back when an account is
  connected elsewhere — a Binance mark compared against a Hyperliquid fill is a
  different number and sizing reads it. A pinned venue that cannot answer is a
  503 and "no price feed", never a quiet fallback — while a pair it simply does
  not **list** is a **404**, because "nothing is reachable" and "there is no
  such market here" are different facts and only the first is a fault. The panel
  draws no price either way; the log stops calling the second one a system error
  on every poll. A venue that *flaps* is the third fact: within
  `marketdata.TICKER_GRACE` (60s) the last real quote covers it, labelled
  `live: false` with its own age, exactly as downloaded history covers the
  chart — so sizing and the risk gate, which both require `live`, still refuse
  it. And the 503 that follows the grace is an **answer, not a fault**:
  `logging.middleware.expected_state` keeps the status, drops it to WARNING and
  silences `django.request`'s duplicate, because two ERROR rows a poll is two
  Telegram alerts a poll for an outage at a venue this platform does not run.
  Note Hyperliquid is perpetuals only, so the spot chart has no feed under the
  pin — and it names its 1000× perps `kSHIB`/`kPEPE`,
  case-sensitively, which `public_sources.hyperliquid_coin` resolves from the
  venue's own universe so that `KSHIBUSDT` and Binance's `1000SHIBUSDT` both
  reach it. Clear `MARKET_DATA_PIN` to restore the old behaviour: the venue an
  account sits on quotes itself, with `MARKET_DATA_PROVIDERS` (Hyperliquid →
  Binance → Bybit) behind it. Prices arrive **streamed** where the venue has a
  public WebSocket and **polled** everywhere else; both are real exchange data,
  and the panel names which is in force rather than blurring them.
- **TradingView is not a data source and cannot become one.** The Charting
  Library is a chart UI that consumes a datafeed you supply — it ships no
  prices. The feeds behind tradingview.com are licensed and reachable only via
  undocumented endpoints, so pointing the panel at them would put order sizing
  behind something that can vanish without notice. Swapping the *chart* for the
  Charting Library later changes nothing here: the data keeps coming from
  `public_sources` and `public_stream`.
  **Real prices only:** where no provider is reachable the API returns 503 and
  the panel shows "no price feed" — there is no synthetic series, and with no
  price nothing sizes an order. `MARKET_DATA_PROXY` pins the egress proxy for
  those calls (a shell `socks://` URL is normalised; an unusable one is dropped
  rather than failing every call).
- The chart is Lightweight Charts. TradingView's Charting Library swaps in
  behind the same `ChartAdapter` seam once access is granted.
- **Bot mode is built but has never run live.** Phase 7's 14-day soak and Phase
  10's checklist are calendar and human items; `apps/bots/gate.py` measures them
  and cannot shorten them, and `paper → live` is refused while any row is unmet.
  Q29 is decided — every `ta.*` golden value comes from a TradingView export,
  the simple indicators included — but none is committed yet, so the indicator
  tests still compare against oracles transcribed from `reference/pinescriptv6/`,
  which pin the incremental implementations against the textbook formulas but
  share any misreading of them. `backend/tests/fixtures/pine/golden/README.md`
  holds the file format, and the test goes live the moment an export is committed.
- **Bots signal from the instrument they trade** (Q35): on the target venue,
  the Hyperliquid perpetual — and the engine is now checked against a
  TradingView run on **that** instrument, not only on the spot chart beside it
  (`tests/test_tradingview_parity_perp.py`: ZEC perp 30m, 100 USDC compounding
  at 100% of equity with 2 ticks of slippage, every trade on the bar, at the
  price, to the lot and to the cent). What is *not* checked is most of the
  year: Hyperliquid sells the latest 5000 bars, so 60 of the 86 trades in the
  admin's 365-day export predate any bar the venue will still serve.
  `manage.py import_tradingview` turns the next export into a fixture and
  archives the bars on the way past, so the gap closes rather than repeats.

Every policy question is a **setting with all branches built**, so changing an
answer is a `.env` change rather than a rewrite. `/risk` in the panel answers Q5a from
numbers.

## Layout

```
backend/    Django 5 + DRF + Channels, apps/ under it, config/ project root
frontend/   Nuxt 3 + TS + Tailwind + Pinia + i18n
docs/
  spec/platform-spec.md              authoritative requirements (§ numbering used everywhere)
  spec/conformance.md                every clause -> where it lives -> the test that proves it
  spec/gap-analysis.md               audit of where the code did *not* match the spec, and the fix for each
  spec/exchange_list.original.txt    admin's raw exchange list, verbatim
  exchanges/coverage.md              exchange matrix + per-exchange capability checklist
  frontend/tradingview.md            chart setup: Lightweight Charts now, Charting Library later
  bots.md                            **bot mode, as an operator uses it** — the subset, writing a
                                     strategy, backtesting, the promotion path, the runbook
  bot-mode.md                        the eleven-phase plan behind it, and why each phase exists
  bot-plan.md                        the execution plan under that — file manifest, settings, the test per item
  decisions.md                       every question asked, Q1–Q35, with the setting or module that
                                     implements it — there is no open-questions file
  strategy-settings.md               the two settings tabs: strategy() properties, and the inputs a
                                     script declares — detection, classification, gating, storage
  security-plan.md                   the optional-by-default security layer: one switch per control,
                                     none of them on the order-routing path
reference/                           read-only vendored docs & SDKs — never imported
  pinescriptv6/                      the Pine language reference (v6). The v1 subset is v5, but
                                     operators, the execution model and every ta.* formula are
                                     shared — this is what apps/pine/ is checked against.
```

### Backend map

| Path | What |
|---|---|
| `apps/exchanges/base.py` | **The adapter seam.** `ExchangeAdapter` + `Capabilities`. Everything above it is exchange-agnostic. |
| `apps/exchanges/paper.py` | In-memory adapter: spec §9 demo mode *and* the fan-out test fixture (injectable latency/failures). |
| `apps/engine/fanout.py` | `fan_out()` — concurrent legs, per-leg deadline, failures returned as data. |
| `apps/engine/executor.py` | `open_trade` / `amend_sltp` / `close_trade`; Q5e failure policy lives in `_protect`. |
| `apps/trading/sizing.py` | Spec §5 — 99% as margin, round down, skip below minimum. |
| `apps/trading/sltp.py` | Q5a both readings; `compare_bases()` powers `/risk`. |
| `apps/exchanges/marketdata.py` | **Public** prices (Q13). Credential-free, cached, provider fallback, real-or-503 — never an adapter. Also times the engine→exchange round trip the top bar shows. An outage is reported **once** and its recovery once, not once per poll, and a quote survives a short one: `TICKER_GRACE` serves the venue's own last price, `live: false` and stamped with its age. |
| `apps/exchanges/candlestore.py` | **The candle archive.** Every closed bar the platform sees is written here and never deleted — including the bot feed's own, which used to be the one path that read bars and threw them away (Q38), leaving holes exactly where a bot had been running. `persist`, `read_window`, `merge`, and `series_floor`/`record_series_floor`: how far back a venue has been **proved** to go, so a window reaching past it is not re-downloaded on every backtest. `manage.py import_candles` is the other door, for bars a venue will not sell any more. |
| `apps/exchanges/public_stream.py` | The **live** sibling of the above: exchange WebSockets pushing bars. Same rules — never an adapter, no credentials, Decimal in. Bybit/Hyperliquid/Binance; anything else keeps polling. |
| `apps/trading/streamhub.py` | One upstream socket per pair, reference counted, fanned out to every panel. Runs in the ASGI process — a broker hop would add latency to the one thing meant to be immediate. |
| `apps/trading/market_views.py` | Candles, ticker, and `/positions/` — legs marked to market, PnL in Decimal on this side of the wire. |
| `apps/trading/possync.py` | **The exchange is the source of truth.** Sweeps every account's real position every few seconds and corrects the record both ways: a stop that fired on the venue closes the leg here, a position the platform wrote off is put back where close can reach it. Read-only against exchanges — it never places or cancels an order. It also **recovers the exit**: a leg the venue closed by itself has its exit price and realised PnL read back out of the exchange's own fills (`get_closed_pnl`), so the trade log carries money rather than a dash. Runs inline on `/positions/` and as the `possync` compose service. |
| `apps/trading/killswitch.py` | Spec §7 halt (Q14). Cache-backed so the routing path costs no query; env pin cannot be cleared from the panel. |
| `apps/accounts/visibility.py` | Read-side account filtering. One hardcoded username. Nothing in `engine/` or `services.py` may import it. |
| `apps/accounts/credentials.py` | **When a credential stops working.** A Hyperliquid agent approval is *pruned* at its expiry, not refused, so a lapse is a silent disconnection. Counts down to the recorded date, raises one persistent notice, escalates it on expiry and clears it on renewal. Measures and reports only — it never pauses an account or drops one from a fan-out. |
| `apps/accounts/sessions.py` | **Who is signed in.** One shared staff login, so access is a list of *sessions*: one row per browser, last-seen throttled to one write a minute, and only the SHA-256 of the session key — never the key. Any of them can be ended from the dashboard, which means walking the live sessions and hashing each key: the invariant is that this platform never stores one. |
| `apps/security/flags.py` | **The switches, and why they are free.** A singleton row behind one cache key, and on top of that a **process-local memo** — so a request with every control off costs a dict lookup and a float compare, no I/O at all. The price is a flip taking up to a second to reach every worker. Fails to **off** on a database error: the kill switch fails to *halted* because routing on a guess is the wrong side, and here the wrong side is locking the operator out of a live book. |
| `apps/security/middleware.py` | The three controls that have to see every request — allowlist, session window, admin-write limiter. Shaped as a guard clause on a precomputed `_middleware_active` boolean, dual-stack so the ASGI path takes no thread hand-off. `/api/trading/stop-all/` is exempt from the allowlist **by name**: a lock-out that also disables the brake is the failure this whole layer is designed around. |
| `apps/security/stepup.py` | Asking for the password again — before credentials, money records and putting a bot live, and **never** before opening, amending or closing a position, or the halt. That exclusion is the design: a prompt in front of "close this" costs money during the one minute it matters, and the attacker it would stop already holds the session. |
| `apps/security/totp.py` | The second factor, in three steps — scan, prove, save. The switch stays refused until all three are done, which is the lock-out escape written as a refusal rather than a warning. Recovery codes are SHA-256 like the session hash, and for the same reason: they are `secrets` output, not something a person chose. |
| `apps/security/audit.py` | The access history — and, more often, *not* writing it: every call returns before it builds anything while the switch is off. One write ignores that, because a log you can switch off without leaving the fact behind is not a log. `REDACTED` keeps the allowlist's contents out of it. |
| `apps/accounts/detection.py` | **How much is unexplained.** Subtracts the legs it closed itself, and the flows already on record, from what equity did. Compares flat reading to flat reading, so unrealised PnL is never inside a window. Measures only — it does not decide what the remainder *was*. |
| `apps/accounts/classify.py` | **Which of the two it was, without asking.** The platform trades every account at once, so a change that hit the whole set is the trade and one that hit a single account is somebody's own money. Plus: an emptied account is a withdrawal, and money arriving while nothing has traded is a deposit. Ordered rules, each with a reason code the panel shows. `LEDGER_AUTO_RESOLVE` decides how much it may book by itself; everything it books is a `LedgerEvent` and is reopenable. |
| `apps/accounts/bookkeeping.py` | The only place a money record is written. Every create/edit/delete/accept/attribute/reopen leaves a `LedgerEvent` with the actor — blank for the platform — and the before/after. |
| `apps/accounts/report.py` | **One account, whole.** The per-account page's single payload: connection, ledger row, every leg with what it returned, the realised curve, cash flows and detections. Derives, never decides — the money is `ledger.py`'s arithmetic and the trades are the account's own legs. |
| `apps/accounts/statement.py` | **The same account, as a document that leaves the platform.** Windowed by the two dates the operator picks, laid out with ReportLab and handed over as a PDF. It talks in money only — **no percentage appears anywhere in it**, because a rate on a page invites the reader to apply it to a number that is not there — and it says throughout that the bot placed every order. Derives nothing: `report.statement_report` does the arithmetic. |
| `apps/accounts/statement_text.py` | **Both languages, side by side.** Every phrase in the statement in English and Persian, so a wording change cannot land in one and miss the other. Also owns what makes Persian *render*: the embedded Vazirmatn faces (Helvetica has no Arabic glyphs) and `shape()`, which reshapes and reorders a run — and deliberately leaves a run with no Arabic letter alone, since running bidi over `+$1,234.00` moves the sign to the wrong end. |
| `apps/pine/` | **The Pine Script v5/v6 engine.** Lexer, parser, the Q24 subset as data, validator, incremental `ta.*`, `objects.py` (the value model for user-defined types and enums), `properties.py` (TradingView's Properties tab as data — resolved platform → script → panel, and naming every setting the backtest honours that live will not), `symbol.py` (the instrument and interval, fed in rather than looked up), `explain.py` (what a strategy computes and what makes it trade, read off its own AST and sliced back out of the operator's source by span — a paraphrase would be a second opinion), and a bar-at-a-time runtime that emits a `StrategyIntent`. That intent carries no size and one *share*: `position_fraction`, what a `strategy.close(id, qty_percent =)` scale-out left running (Q33) — a proportion of a position the platform already sized, which is the same kind of thing as `sl_pct` and not a quantity. Imports **stdlib only** — no `django.*`, no `apps.*` — which is what makes it the *same object* in a backtest and in the live loop. Checked against `reference/pinescriptv6/`, pinned by `tests/test_pine_purity.py`. |
| `apps/bots/` | **A bot is a signal source, not a second execution path.** `translate.py` turns an intent into the `route_*` calls that already exist and nothing below it is forked; `backtest.py` replays; `riskgate.py` is Q25's seven auto-stops; `supervisor.py` is one asyncio task per bot in the ASGI process, started in **a context of its own** — a task that inherits the request's dies with it, and a bot whose task died sits in the panel reading `live` while evaluating nothing (`tests/test_bot_supervisor_context.py`); `gate.py` is the measured `paper → live` gate, with two operator switches on top of it — `Bot.gate_enforced` turns it off entirely and `Bot.gate_waived` does the same per row, both recorded on the bot and neither stopping the rows being measured; `drills.py` is now only the adapters acknowledgement, the two drill rows and the drills that fired them having been removed at the admin's instruction (they sent real close orders through a live book to clear a checkbox — the §7 halt in the top bar is still one press away, and `riskgate.py` still fires all seven auto-stops for real); `jobs.py` runs a backtest on a thread behind a progress bar, because a first run on an unseen pair is mostly downloading; `narrate.py` projects the stored bars and actions into journal events as **codes and params, never sentences**, which is the only way narration exists in six locales. **Both drivers tell the runtime what is held before the bar, never after** (`sync_position`): an intent is "what should be true *after* this bar", so it starts from the position the exchange says is open — a runtime that is never told starts every bar flat, and the first quiet bar after an entry becomes an instruction to close it. A **scale-out** (Q33) is the fourth route and the one action that leaves the side alone: `route_reduce` sends a reduce-only market order for the difference, the target is where the position should *end up* so re-planning a bar cannot take a level twice, and an account that cannot express a partial exit keeps the whole position rather than being flattened. |
| `apps/bots/chart.py` | **The chart tab, and why it is not a log.** **One `backtest.run` per bot, and a page is a slice of it** (Q40): the arrows are where this strategy would have entered and exited, at the fill model's own price, whether or not a bot was running then. A page-sized replay of its own started *flat* on the page's left edge — mid-campaign that opens a position TradingView never opened and sizes every one after it off the wrong equity, and two pages then disagreed about the same bar. `BotAction` rows are drawn beside the replay's marks and `summary.unrouted` counts the entries nothing was sent for — per **campaign**, since a long that scaled out three times is one decision. Marks are per campaign too, labelled with the script's own `comment=` (TradingView's Signal column), and a `plotshape` is a **mark, not a line**: its series is a condition, and `float(False)` drawn on the price scale is a flat run at zero that leaves the candles a sliver. `before=` pages backwards through the cached replay, and its oldest bar is `no_history` rather than an error. |
| `apps/pine/inputs.py` | **The settings panel a script declares.** `properties.py` is the broker's half of TradingView's dialog; this is the author's. The validator transcribes every `input.*` call site; this derives the three things the call site does not say — a **widget**, a **category** (risk / execution / backtest / logic / visual, read off the *sinks the value reaches*, never off its name, because the next uploaded strategy will not use this one's vocabulary), and a **dependency**, the condition every non-visual use sits under, intersected so one use outside the guard drops it. That last one is **advisory**: a gated row is dimmed and still editable, because an input wrongly greyed out is a setting the operator cannot reach on a live book. Also `validate_values` — the one door a submitted value comes through, keeping only what differs from the script's own default. `docs/strategy-settings.md`. |
| `apps/bots/intervene.py`, `desk.py` | **The operator's own hand, and the evidence for using it (Q41).** TradingView and the bot come apart — the bot was stopped when the signal fired, the feed was repairing a gap, a bar arrived late — and waiting for the *next* signal means sitting out the trade the strategy is already in. `intervene.act` is the door for "do it anyway", and **not a second order path**: a press becomes the same `StrategyIntent` a Pine bar produces and goes through the same `translate.plan` → `RiskGate` → `route_*`, so the halt still refuses an entry and sizing is still §5. A hand-opened trade is stamped with the run, so `sync_position` tells the runtime about it and the script's own exit closes it. A hand-*closed* one is guarded: the entry the operator overrode is the one **still being asked for**, so `decide` waits for the script to stop asking and ask again — HOLDING → ARMED → released — which is what "the next valid signal" means when the signal is a condition rather than an event. Paper is a property of the **position**, not of `dry_run`: `supervisor.stop` sets that flag on every bot it stops, so a bot that stopped itself while holding would otherwise have its close recorded as a would-have-been and answered `ok`. `desk.py` is the tab's single read — what the script last said, what is held marked to market, the money over the accounts this bot can actually reach, and the divergence between the first two as a code. Derives, never decides. |
| `apps/bots/exitguard.py` | **The exit the platform takes itself (Q38).** A stop or target sent to a venue and no longer there looks exactly like one quietly waiting — there is no callback — so the level is watched from this side too, off the `Trade` row's own recorded percentages, and a bar that reaches it becomes an ordinary `CLOSE` on the one order path. It is the backtest's rule (`_check_exits`), not a second one, so switching it on moves live *towards* the report. It can invent nothing: a trade with no level recorded gets none enforced. One verb, one direction: out. |
| `apps/trading/protection.py` | **What bounds a trade's loss, and which of the two ways (Q37).** `protected` is spec §3 unchanged — both percentages required, refused before any account is touched, and the default everywhere. `strategy_managed` makes them optional and lets the strategy's own exit signal be the instruction that closes the position, at any PnL. The single door every caller comes through, so "what counts as a routable order" is one function rather than four agreeing conventions. `resting_sl` is where the safety net's precedence over a blank stop lives — the net is a *fallback*, never a second stop (Q5d), and one past liquidation is refused as decoration rather than stored. |
| `apps/signals/` | **The second signal source, and deliberately not a second order path.** `BUY`/`SELL`/`EXIT_BUY`/`EXIT_SELL` arrive at the one unauthenticated write endpoint on the platform, are parsed into the *same* `StrategyIntent` a Pine bar produces, and go through the same `translate.plan` → `RiskGate` → `route_*`. A source is bound to one bot, which owns the pair, the leverage, the size and the stop button; a payload naming `qty`, `leverage`, `price` or an account is refused **by name**. Everything the session normally provides is carried in the request instead: token in the path, HMAC over the raw body, a signed timestamp, and `UNIQUE (source, signal_id)` for the retries every alert system makes. Every delivery is recorded, the refused ones included — an endpoint that logs only what it accepted cannot tell you somebody has been posting to it for a week. |
| `apps/core/crypto.py` | Fernet encryption + rotation for credentials. |
| `apps/telegram/` | **Telegram notifications (Q36): the log table is the outbox.** The `run_telegram` service tails `LogEntry` from a stored cursor (settled rows only — ids commit out of order across processes) and sends what `events.py` names, rendered in English or Persian by `messages.py`. An event is a plain `system_log(..., error_code=CODE, context={...})` at the place it happens — nothing that emits imports this app. Accounts travel as `account_id` or `context["legs"][].account_id`, because that is the only place `sink.py` looks when it drops hidden accounts (Telegram reads as a non-`_svc` reader). `commands.py` is read-only by decision and answers only the linked chat, which is linked by a one-time deep link *and* a username match. The bot token is a credential: Fernet at rest, and `_redact` strips it from both log handlers, since httpx logs every URL and this one carries the token in its path. |

### Frontend map

| Path | What |
|---|---|
| `stores/order.ts` | The working order. All three SL/TP surfaces write here, so they cannot disagree (spec §3). |
| `stores/market.ts` | One price feed for the whole page: candles, ticker poll, `seriesKey` (which series, so a refresh never moves the admin's view) and `feedDown`. |
| `stores/positions.ts` | The open position per account, polled from `/positions/`. PnL is never recomputed in the browser. |
| `stores/bots.ts` | Strategies and bots together — a bot's identity is "this version of that script", and splitting them means two loading states for one question. Recomputes nothing: metrics, gate rows and leg outcomes all arrive in Decimal from the server. |
| `stores/watchlist.ts` | The admin's pairs. The pinned block (`PINNED_SYMBOLS`) is code and always present; the cookie holds only what the admin added on top. One batched quote request feeds both watchlists. |
| `composables/useSltpAmend.ts` | The one path a mid-trade SL/TP change takes. Ticket, chart drag and position row all call it; one fan-out is in the air at a time and the last edit wins, because a run of drags must not let an older amend land last. |
| `composables/useChartAdapter.ts` | The chart seam — Lightweight Charts now, Charting Library later. Owns the draggable SL/TP/limit lines. |
| `pages/accounts/[id].vue` | One connection's own page, reached from every row of the accounts list: when it connected, what was paid in and out, every leg it was given and what each returned. One request (`/accounts/accounts/<id>/report/`); nothing is recomputed in the browser. |
| `components/accounts/StatementDialog.vue` | The dialog in front of that page's download: which period, and which language the *recipient* reads — asked rather than assumed, because the file is what a partner is sent and it opens on the panel's language only as the likelier answer. |
| `components/app/StopAll.vue` | The spec §7 halt, in the top bar of every page. **It stops every running bot too** (Q22) — a halt that flattens while a bot is still evaluating is a halt that re-enters ninety seconds later. |
| `pages/bots/index.vue`, `pages/bots/[id].vue` | The bots, stopped ones first: Q25's premise is that nobody is watching at 03:00, so a bot that stopped itself does not sort under the running ones where it reads as idle. The detail page's spine is the promotion gate — measurements rather than a confirmation dialog, each row waivable and the whole gate switchable off, because who may promote an untested bot is the admin's call and not this platform's. The header line (`BTCUSDT 1h · 1×`) is the edit button: everything a bot *is* except the version it pins, which is its identity. |
| `components/bots/InputsForm.vue`, `StrategyInputs.vue`, `InputsDialog.vue` | **The other half of that dialog — the script's own settings, and the only editable tab whose values reach live untouched.** Every row is drawn from the version's stored schema: the groups the author wrote, in the order they wrote them, `inline=` runs on one line, the control the type asks for, and a note saying which toggle turns the row off. It recomputes nothing — the effective value, the widget, the category and the gate all arrive resolved, because a browser holding a second opinion about which of script-or-panel won a field is how the report and the form that produced it start disagreeing. Saving is a diff: "reset" deletes the key rather than writing the default back, so a later version moving that default still reaches the bot. |
| `components/bots/StrategyProperties.vue` | **TradingView's Properties tab, per bot.** The third step of `properties.resolve` — platform → script → panel — given a form. Every row names which of the three won it, because "the author chose 25,000" and "nobody chose anything" are the same number in a bare input. It recomputes nothing: the merge, the floors and the two warning sentences all arrive from `apps/pine/properties.py`, so the panel cannot hold a second opinion about whether a setting reaches live. And it says up front that it does not — this tab configures the **backtest**, live sizing is §5, and the rows that stop at the replay carry the reason on their own line. |
| `utils/clock.ts` | **One clock: `Europe/London`.** Both charts' axes and crosshairs, the trade log, the journal and the activity list, all on the zone the admin's TradingView is set to — never the browser's. Nothing is *shifted*: Lightweight Charts has no timezone and the usual workaround moves every value by the offset, leaving the chart holding numbers that are not the instants they claim to be. The formatters are replaced instead. BST comes from `Intl` with the IANA zone, not a `+1` constant. |
| `components/bots/BotDesk.vue` | **Manual control (Q41), where the decision and the buttons are one screen.** The verdict comes first — aligned, or the exact way the chart and the platform differ — and everything under it is the evidence for that line: what the strategy last said and whether that bar was an entry *signal* or a position persisting, the position per leg, total capital and free balance over the **eligible** accounts, PnL, the mark, and the tail of what was actually sent. It recomputes nothing; `apps/bots/desk.py` prices all of it. Two clicks to send, because a market order across every partner account is not an undo, and a dead button says *why* rather than leaving it to be discovered by pressing it. A refusal is an answer: the code comes back translated, and the server's own sentence is shown when there is no key for it. |
| `components/bots/BotJournal.vue`, `BotChart.vue`, `BotLogic.vue`, `BotActivity.vue` | **What the bot is doing, in four tabs.** The journal renders `narrate.py`'s codes through i18n and folds the quiet bars behind one toggle — every evaluated bar gets a line, because "no bars recorded yet" on a running bot reads as a bot that is not working. The chart is a **visual backtest** (Q39, Q40): `apps/bots/chart.py` replays the venue's own bars **once**, continuously, and every page is a slice of that one run — so the position, the size and the running total on a bar are the Strategy Tester's and not a fresh start at the left edge. The arrows are where the strategy *would* have traded whether or not the bot was running then, carrying the script's own labels; dragging left fetches the page before, and the last bar ticks off the socket. Its timeframe selector **re-replays for display only**: picking an interval the bot does not run on changes nothing about the running bot and says so on the badge. Its canvas host is mounted unconditionally with the loading and empty states drawn *over* it — Lightweight Charts measures the element it is handed, so a container behind a `v-if` on `loading` is a chart that is never created. The logic tab is `explain.py`. `BotActivity.vue` is the routed orders and the accounts each reached, shown both in its own tab and beside the chart — across every run, because a restart is not the start of the bot's history. There is no bars tab: "no actions" and "no bars either" are one question, so the activity tab carries the evaluated-bar count in its empty state. |
| `components/ui/Progress.vue`, `SymbolPicker.vue` | The two pieces the backtest form needed: a bar that reports the phase it is in (a first run is mostly downloading, and a spinner there is indistinguishable from a hang), and a searchable pair picker over the downloaded catalogue that still accepts free text — the archive is not the list of pairs that exist. |
| `components/bots/PineEditor.vue` | The editor: a textarea, a gutter and a highlight layer. Not CodeMirror, for the reason `utils/icons.ts` is not an icon package — what it needs is line numbers, a Tab that inserts four spaces (Pine is whitespace-significant), auto-indent, and the validator's errors on their own lines. |
| `components/dashboard/Sessions.vue` | "Signed in": every browser holding the shared login, with device, address and last-seen, each one endable from its row. On one password this is the only place a second participant is visible — and reading that without being able to act on it was the gap. |
| `components/security/SecurityCard.vue`, `stores/security.ts` | The security layer as one card on `/settings`: a switch per control, each one's tunables underneath it and only while it is on. A refusal is an answer rather than a failure — the second-factor row says "enrol an app first" instead of springing back — and a `step_up_required` raises the password prompt and replays the click. |
| `components/telegram/TelegramCard.vue`, `stores/telegram.ts` | The Telegram notifier on `/settings` (Q36): write-only token, recipient, deep-link linking, language, one checkbox per event group, a test message, and the service's heartbeat — shown because a notifier that died is indistinguishable from a quiet book. Step-up replays like the security card. |
| `components/app/NotificationCenter.vue` | Spec §4 failure notices (Q16 amendment). Nothing here auto-expires. |
| `public/manifest.webmanifest`, `public/sw.js` | Installable panel (Q17). The worker never caches `/api` or `/ws`. |

## Running it

```bash
cp .env.example .env          # then set CREDENTIAL_ENCRYPTION_KEYS — see the file
docker compose up -d --build  # panel on :3000, API on :8000
```

**Production launch** (fresh VPS, domain `maxbot.cybercina.co.uk`):
`cp .env.production.example .env` → `docker compose -f docker-compose.prod.yml
up -d --build`. Caddy in that stack terminates TLS (auto Let's Encrypt) and
forwards to a *built* Nuxt bundle; the Django API is never exposed to the host.
Runbook: `docs/deploy.md`.

**The WebSocket is same-origin everywhere.** The browser always dials
`/ws/trading/` on the panel's own host; `frontend/server/routes/ws/[...].ts` is
a nitro **WebSocket handler** that relays it to Channels, forwarding the session
cookie so `TradingConsumer.connect()` still does the staff check. Caddy
short-circuits `/ws/*` straight to Channels in the production stack — one hop
fewer, same contract.

Still **never a route rule**: `routeRules[].proxy` is an h3 `proxyRequest`,
which forwards the HTTP request and drops the `Upgrade` handshake. That is what
left the socket on "Connecting" with both latency readings blank. A handler is
a different mechanism (nitro hands upgrades to the worker) and does carry it.

And the socket only *stays* up while the Redis read outlives the blocking pop
underneath it. An idle consumer parks in `channels_redis`' `BZPOPMIN` for
`brpop_timeout` (5s); redis-py 8 made the async socket read timeout default to
5s as well, so the two expired together, the client won, and every consumer
died on a command that was working — the panel reconnecting every few seconds
and logging a system error each time. `REDIS_SOCKET_TIMEOUT` (30s) is passed
per host in `settings.channel_layer_config`, and `tests/test_channel_layer.py`
keeps it above `brpop_timeout` from both sides.

`NUXT_PUBLIC_WS_BASE` survives only as an escape hatch for putting Channels on
a separate hostname, and `stores/live.ts` **ignores** it when it names a
loopback the browser cannot reach or a `ws://` URL on an `https://` page — the
baked `ws://localhost:8000` it used to hold is exactly why the panel connected
in development and never on the VPS.

Without Docker: `backend/.venv` + `python manage.py migrate runserver`,
and `npm run dev` in `frontend/`. Tests: `cd backend && .venv/bin/python -m pytest`.

## Target architecture

Backend Python throughout. Frontend Nuxt 3 + TypeScript + Tailwind + Pinia,
**English complete first, Persian second** — every string goes through i18n from
day one and layouts are RTL-capable from the start, so Persian is a translation
pass rather than a rebuild. Visual design follows
`reference/skills/frontend-design.SKILL.md`; the panel has to be good-looking,
not just functional.

```
Admin browser (Nuxt 3 + TradingView)
        │ WebSocket
        ▼
API / gateway (Django 5 + DRF + Channels)  ← accounts, auth, history, encrypted key vault
        │ in-process command bus
        ▼
Execution engine (async Python, asyncio)   ← the fan-out lives here (spec §4, `FANOUT_TIMEOUT_SECONDS`)
        │ N independent adapter tasks, one per connected account
        ▼
Exchange adapters (one module per exchange, common Adapter interface)
```

Why the engine is separate from Django: spec §4 caps mid-trade propagation at a
per-leg deadline (`FANOUT_TIMEOUT_SECONDS`, default 10.0 — Q19) across all
accounts. That means one `asyncio.gather` over per-account
tasks with per-task timeouts, not a Celery queue (broker round-trip + worker
prefetch blows the budget). Celery stays for non-latency work only — history
aggregation, balance polling, reconciliation.

### The Adapter interface is the core seam

Every exchange implements the same interface; the engine knows nothing about any
specific exchange. Minimum surface, derived from the spec:

`get_balance` · `set_leverage` · `place_market` · `place_limit` ·
`set_sltp` · `amend_sltp` · `close_position` · `get_position` · `get_closed_pnl` ·
`stream_events`

Capability differences (native SL/TP vs emulated, per-symbol vs per-account
leverage) are declared per adapter and handled behind the interface — never with
`if exchange == "binance"` in engine code.

## Invariants — do not violate

**Security (spec §7)**

- API keys are **encrypted at rest**, never plaintext, never in logs, never in
  API responses (not even masked-by-frontend — the server must not send them).
- Every connected key must be **trade-only, non-withdrawable**. Verify the
  permission scope at connect time where the exchange API allows it; refuse the
  connection when withdrawal rights are detected.
- Never log request bodies containing signatures or secrets.
- No key material in `reference/`, fixtures, tests, or scratch files.
- The **WebSocket is staff-only and same-origin-only**, gated in
  `TradingConsumer.connect()` and by `AllowedHostsOriginValidator` in
  `config/asgi.py`. It carries balances, positions, per-leg failures and the
  halt state — everything the `IsAdminUser` endpoints withhold — and a
  handshake is exempt from CORS, so an ungated socket is readable by any page
  the admin has open. Pinned by `tests/test_consumer.py`.

**Account access control**

- `ConnectedAccount.hidden` controls read-side filtering only. The account
  participates in every fan-out identically. Nothing in `apps/engine/` or
  `apps/trading/services.py` reads this field.
- Only `visibility._svc` sees them — a hardcoded username, not a Django
  permission and explicitly **not** `is_superuser`.
- Every read surface filters, **totals included**. New read surface → filter it,
  and add a case to `tests/test_account_access.py`.
- Provision with `python manage.py ensure_deploy_accounts`.

**Execution (spec §4, §5)**

- Account isolation is absolute: one account's failure, rate limit, or exchange
  outage must never block, delay, or abort another. Per-account tasks, per-account
  clients, per-account rate limiters, per-task timeouts.
- Identical **leverage and SL/TP percentages** across all accounts; only dollar
  size differs (spec §5).
- **How a trade may end is a policy, not a constant (Q37).** `protected` is the
  old rule — both percentages required, refused before any account is touched —
  and is the default for every bot, every order, and every row written before
  it. `strategy_managed` makes them optional and treats the strategy's own exit
  as a first-class instruction: `desired_side=None` becomes a `CLOSE` against
  whatever the exchange says is held, **at any PnL, with no threshold read
  anywhere on that path**. Both branches go through `protection.resolve` and
  then through the one order path; a second one would be a second set of rules
  about partner capital. What `strategy_managed` gives up is that its
  protection is a *running process* — `safety_net_pct` rests a disaster stop at
  the venue for when this platform is not there, and the panel says plainly
  when nothing rests at all. New way to end a trade → a branch in
  `protection.py` and a case in `tests/test_exit_policy.py`.
- **Sizing:** margin = 99% of that account's available **USDT** balance, with
  leverage multiplying on top (not 99% as notional). Spot uses the same 99% with
  no multiplier. An account not denominated in USDT is **reported on the
  dashboard as unusable**, not traded. Below the exchange's minimum notional →
  **skip that account** with a failure notification; never round up past 99%.
  Round sizes **down** to the exchange step, never up.
- One open trade per account at a time — and an account whose last entry is
  *unconfirmed* counts as possibly holding one.
- **A failed leg is not proof that nothing happened.** Cancelling a coroutine
  cannot unsend a request the exchange already received, so every leg that
  fails after its order went out is re-read from the exchange and reported as a
  fill when the position is there (`executor._reconcile*`, `confirm_open`,
  `services.reconcile_open_trade`). Only a code in `fanout.NEVER_SENT_CODES`
  may be treated as "this account did nothing"; adding a failure path means
  deciding which side of that line it is on. A venue that will not answer the
  re-read is reported as **unknown**, never as a failure — see Q19.
- No account joins a trade already in progress (spec §6).
- **The exchange decides what is open, not this database.** A stop firing, a
  liquidation, or a close performed in the venue's own app changes the position
  with no request from here, so `possync.sync_positions` re-reads every account
  on a timer and writes what the exchange says — a leg the venue no longer holds
  is closed here, a position the platform had written off is restored so close
  can reach it. It never sends an order, and it never writes about an account
  whose read failed: silence proves nothing, the same rule `NEVER_SENT_CODES`
  encodes above. New way for the two to disagree → a branch in `possync`, and a
  case in `tests/test_possync.py`.
- Failed order → persistent notification (~190×110px) that only manual dismissal
  clears (spec §4).

**Money**

- `Decimal` everywhere for prices, sizes, balances. No floats. Round to each
  exchange's tick/step rules *before* sending, never after.
- **A trade result and a transfer are different events, not two readings of
  one.** PnL is `balance - net invested`, so attributing a change to trading
  means writing *nothing* — leaving capital alone is exactly what puts the
  change in PnL — while a transfer moves capital so PnL does not count it.
  Booking either as the other is a wrong PnL. `classify` decides which, the
  panel offers both answers, and `bookkeeping.reopen_detection` undoes any
  decision, the platform's own included. New signal for telling them apart →
  a rule in `classify`, in its precedence order, and a case in
  `tests/test_ledger_classify.py`.

## Build path

Nothing here is runnable yet. In order:

0. **Start the external lead-time item** — it blocks nothing locally but takes
   days-to-weeks: apply for the TradingView Charting Library
   (`docs/frontend/tradingview.md`). LBank private futures docs are the other
   one (`docs/decisions.md` Q10), shipped around rather than waited on.
1. Answer Q5 and Q12 — they set SL/TP semantics and exact sizing, which the
   adapter interface encodes. *(Both answered; see `docs/decisions.md`.)*
2. Scaffold `backend/` (Django + DRF + Channels) and `frontend/` (Nuxt 3),
   Docker-first: `cp .env.example .env` → `docker compose up -d --build`.
3. Build the Adapter interface + an in-memory **paper adapter** first — it is
   also spec §9's demo mode, and it lets the fan-out engine be tested with no
   real credentials.
4. Fan-out engine against the paper adapter, with timing assertions on the per-leg deadline.
5. Real adapters in the order in `docs/exchanges/coverage.md`, Hyperliquid
   first — it is the flagged-important one *and* has the most unusual auth
   model (agent wallets, per-signer nonces), so it stress-tests the interface
   hardest. Verify Q11 on testnet before it ships.
6. Trading UI: chart (`docs/frontend/tradingview.md`), order entry, 3-way SL/TP
   editing, positions panel. English strings complete before Persian starts.

## Working notes

- Cite the spec by section (`§4`) when justifying behaviour; the spec is the
  contract with the admin.
- The spec is explicitly a starting point (§10), not frozen — but changes to it
  get recorded there, not silently in code.
- Exchange API facts come from `reference/` or the `hyperliquid-docs` MCP server,
  not from memory. Exchange APIs drift.
- New ambiguity found mid-task → **ask the admin directly**, never park it in
  a questions file. Record the answer in `docs/decisions.md` under the next
  number (Q36 on). Keep building the parts that don't depend on the answer.
