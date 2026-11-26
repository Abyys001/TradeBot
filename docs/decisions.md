# Decisions — binding

Every question this project has closed, with the reasoning and the setting or
module that implements it. There is no open-questions file: a new question goes
to the admin directly, and its answer lands here under the next number.

Q-numbers are cited from code comments (`Q5a` in `config/settings.py`, `Q10`
in `exchanges/lbank.py`) and from
`docs/spec/conformance.md`; they mean the same thing here. Q1–Q4 and Q6–Q9 were
answered by the admin on 2026-08-11; Q5, Q10 and Q12–Q19 are answered by the
shipped default, each with both branches implemented and a test that pins it, so
what remains on those is a `.env` change rather than a decision; Q20–Q27 were
taken on 2026-08-23 ahead of `docs/bot-mode.md` being built; Q29, Q31, Q32,
Q34 and Q35 were answered by the admin on 2026-09-12. The spec §11 legal item
is closed — the activity has been signed off by a lawyer, and this repository
is a technical one.

Where an answer names a setting, `backend/config/settings.py` is the authority
on its current default.

---


## Q1. Exchanges ✅ All 8 in v1

Binance · Bybit · OKX · Gate.io · KuCoin · Hyperliquid · LBank · Toobit.
Hyperliquid uses the connected `hyperliquid-docs` MCP server as its doc source.

**Done since:** LBank and Toobit docs downloaded and converted to Markdown —
`reference/exchanges/lbank/api/` (spot + contract) and
`reference/exchanges/toobit/api/` (27 pages incl. copy-trading). Hyperliquid
integration notes written to `reference/exchanges/hyperliquid/README.md`.
The two placeholder `TODO.md` files are gone. Toobit's adapter was rebuilt
(2026-08-16) against those docs — the previous one was Binance request shapes
pointed at Toobit; see `docs/exchanges/coverage.md`.

Caveat: LBank futures is blocked — see Q10.

## Q2. Stack ✅ Python backend, split execution engine, bilingual frontend

- Backend Python. Django 5 + DRF + Channels for UI, accounts, key vault,
  history; **separate async execution engine** for the fan-out. Confirmed:
  "high speed and accurate with minimal latency, change if necessary."
- Frontend: **Nuxt 3 + TypeScript + Tailwind + Pinia**, deployed as a static/
  Node target in the same compose stack. Chosen for easy deploy and no
  constraints on charting or trading widgets.
- **i18n: English first and complete, then Persian.** Every string goes through
  i18n from day one — no hardcoded copy — and layout is built RTL-capable from
  the start, so Persian is a translation pass, not a rebuild.
- Visual design follows the `frontend-design` skill (Q7).

## Q3. TradingView ✅ Free now, Charting Library applied for in parallel

Confirmed: TradingView charts are mandatory, and visual SL/TP + indicator
editing on the chart is mandatory. Also confirmed: **no Charting Library access
today**, so start with the free option.

The catch: the free **embeddable widget** is an iframe. You cannot draw on it,
cannot read its price scale, and cannot drag an SL line on it. It satisfies
"show a chart" and nothing else in spec §3.

So the plan is two-phase, behind one `ChartAdapter` interface:

- **Phase 1 — TradingView Lightweight Charts** (free, Apache-2.0, self-hosted,
  no application). It is a real TradingView library, it renders our own
  datafeed, and it supports price lines we can make draggable. This is what
  makes chart-based SL/TP editing possible *now*. Cost: no built-in indicator
  suite or drawing toolbar — we implement a starter set (MA, EMA, RSI, MACD,
  Bollinger) ourselves.
- **Phase 2 — TradingView Charting Library** (also free, but access-gated behind
  an application). Full indicator suite, drawing tools, native order lines.
  **Apply now** at https://www.tradingview.com/advanced-charts/ — it is a form,
  approval takes days-to-weeks, and it is pure external lead time. When it
  lands, swap the adapter; nothing above it changes.

The setup steps for both are written up in `docs/frontend/tradingview.md`.

## Q4. Position sizing ✅ 99% as margin, leverage on top

Confirmed: leverage is used continuously, and 99% of each account's balance is
committed. So margin = 99% of the account's available balance, and leverage
multiplies on top of that (**not** 99% as notional).

- Sizing is per-account and independent: $50 account → $49.50 margin,
  $100 account → $99 margin. (See Q12 on the $10 → $9 example.)
- Balance is measured in **USDT**. An account whose balance is not in USDT is
  **reported on the dashboard** as unusable/needs-conversion rather than traded.
- **Spot uses the same 99% rule** (no leverage multiplier).
- Below exchange minimum notional → skip that account, raise the persistent
  failure notification, never round up past 99%.

Risk note, stated once so it is on the record: committing 99% of the account as
margin means a liquidation wipes essentially the whole account, since there is
no uncommitted balance left to absorb it. The liquidation *distance* is set by
leverage alone — 10% away at 10x, 20% at 5x, before fees and funding — not by
the 99%. This is your explicit instruction and is implemented as specified.

## Q5. SL/TP semantics ✅ All five decided; the shipped default is the answer

Five separate decisions, each now a setting in `settings.TRADING` with **every
branch implemented and tested**. The default *is* the decision; flipping one is
a config change, not a rewrite.

| | Decision | Setting | Default |
|---|---|---|---|
| Q5a | SL/TP % is a move in **price** | `SLTP_BASIS` | `price` |
| Q5a guard | An SL at or beyond liquidation is refused | `REJECT_SL_BEYOND_LIQUIDATION` | `true` |
| Q5b/Q5c | Each account anchors on **its own fill** | `SLTP_REFERENCE` | `own_fill` |
| Q5d | Place the new pair, **then** cancel the old | `SLTP_AMEND_STRATEGY` | `place_then_cancel` |
| Q5e | Retry twice, then close at market | `SLTP_FAILURE_POLICY` · `SLTP_FAILURE_RETRIES` | `retry_then_close` · `2` |

`apps/trading/sltp.py`, `apps/engine/executor.py` (`apply_sltp`, `_protect`),
`backend/tests/test_sltp.py`. The reading in force is written onto
`Trade.sltp_basis` at entry, so an old trade is never re-read under a new
setting. To revisit Q5a on numbers rather than prose, `/risk` in the panel —
or `POST /api/trading/risk-preview/` — renders both readings side by side.

### Q5a. Percent of price, not of margin

Worked example — $1,000 account, 10x leverage, BTC at $100,000. Margin is 99% of
$1,000 = **$990**; notional = $990 x 10 = **$9,900** ≈ 0.099 BTC.

`SL = 2%` can mean two very different things:

| Reading | Price move | SL trigger price | Loss if hit | % of account |
|---|---|---|---|---|
| **A — 2% of entry price** | 2% | $98,000 | 2% of $9,900 = **$198** | **19.8%** |
| **B — 2% of margin** | 0.2% | $99,800 | 2% of $990 = **$19.80** | **1.98%** |

Reading A loses **10x** what reading B loses — the leverage multiple. Both are
reachable here: liquidation at 10x sits 1/leverage = **10%** away ($90,000), so
a 2% stop triggers long before it.

**Decided: A, percent of price.** It is how traders and TradingView think, and
it is what a chart drag naturally produces. Its trap — that a small-sounding
number costs a fifth of the account, and that `SL = 10%` or more at 10x can
never trigger because liquidation comes first — is priced in rather than
ignored: the order ticket shows the dollar risk and the % of account beside the
input in real time, and `REJECT_SL_BEYOND_LIQUIDATION` refuses a stop that
liquidation would reach first (≥10% at 10x, ≥20% at 5x).

*(Correction: an earlier version of this file put liquidation ~1% from entry and
the loss at $1,980. Both were wrong — liquidation distance is 1/leverage and does
not depend on how much margin is committed, and the notional was overstated 10x.
The numbers above are the ones the code computes; `backend/tests/test_sltp.py`
asserts them.)*

### Q5b / Q5c. Each account anchors on its own fill price

Spec §4 says identical SL/TP percentages on every account, and every account
fills at a slightly different price — different sizes, different exchanges,
different moments inside the fan-out window. The same fork appears when the
admin **drags** the SL line, which produces one absolute price on one chart.

**Decided: the same percentage off each account's own fill price**
(`SLTP_REFERENCE=own_fill`). A drag is converted to a percentage relative to the
admin's entry and that percentage is what propagates. This is literal spec §4
and it makes each partner's risk identical in percentage terms. The other
branch, `admin_price`, pushes one absolute price to everyone and is built but
not the default.

### Q5d. Place first, then cancel — reduce-only on every stop

Some exchanges cannot modify a stop order; they need cancel-then-place. Two
orderings:

- **Cancel first, then place**: for ~50–300ms the position has **no stop at
  all**. If price gaps in that window, the loss is uncapped.
- **Place first, then cancel**: for that window there are **two stops**. If both
  trigger, the second one opens a position in the opposite direction (unless
  reduce-only is supported, which mostly it is).

**Built as `SLTP_AMEND_STRATEGY` (default `place_then_cancel`), in
`engine/executor.apply_sltp`**, with reduce-only set on every stop so a
double-trigger cannot flip the position. The stale orders are snapshotted with
`adapter.list_conditional_orders()` *before* the new pair is placed, so the
cancel can never take away what was just placed. Only **Bybit** (and the paper
adapter) truly amend in place — `POST /v5/position/trading-stop`. Hyperliquid
does **not**, despite the earlier note here: its TP/SL are ordinary trigger
orders and go through the same cancel. OKX has an `amend-algos` endpoint but
this adapter does not use it, and `native_sltp_amend` now says so rather than
claiming an amend that never happens.

### Q5e. Entry filled but SL/TP placement failed — retry twice, then close

The most dangerous state in the system, and the spec does not cover it: the
account holds a 10x leveraged position with **no stop loss**.

**Decided: retry twice over ~2 seconds, then close at market and raise a
persistent failure notification** (`SLTP_FAILURE_POLICY=retry_then_close`,
`SLTP_FAILURE_RETRIES=2`), in `engine/executor._protect`. Never leave a
leveraged position unprotected. The other implemented branch,
`retry_then_notify`, retries and then lets the position ride while notifying —
it exists for an admin who would rather keep the trade than be flattened, and
it is deliberately not the default.

## Q6. Exchange reference material ✅ Keep and use it

Goal is copy-trade execution with full API access per exchange. All vendored
docs stay. `bybit.pdf` stays.

## Q7. `SKILL.md` ✅ Keep — it is the site design guide

The root `SKILL.md` was the `frontend-design` skill. Confirmed intentional: the
panel must be beautiful as well as usable. Kept at
`reference/skills/frontend-design.SKILL.md` and referenced from `CLAUDE.md` as
the design authority for the frontend.

## Q8. `reference/` stays in the repo ✅

Needed so every exchange's API contract is available while building adapters.

## Q9. Testnet ✅ Per-exchange, and reported in the panel

Wire testnet where the exchange has one; where it does not, do not fake it —
the panel shows "this exchange has no test environment and cannot be used in
test mode". Tracked per exchange in `docs/exchanges/coverage.md`.

Known so far: **Hyperliquid has a testnet** (`api.hyperliquid-testnet.xyz`).
**Toobit: none found** in its docs. Others to be confirmed as each adapter is built.

## Q10. LBank futures ✅ Shipped spot-only; futures raises `NotSupported`

LBank's published contract API (`reference/exchanges/lbank/api/contract.md`,
downloaded in full) documents **only the public namespace**
`/cfd/openApi/v1/pub` — server time, contract list, market list, order book.

There are **no publicly documented private futures endpoints**: no place order,
cancel, position, balance, set-leverage, or SL/TP. The futures host
(`https://lbkperp.lbank.com`) is live and responds, but without the private
request/signature schemas an adapter cannot be written. LBank spot, by contrast,
is fully documented and implementable today. Three ways forward:

1. **Ask LBank for the private futures API docs** — email service@lbank.com from
   an account with futures API enabled. This is the only path to real LBank
   futures. Unknown lead time.
2. **Ship LBank as spot-only** in v1, panel shows "futures unavailable".
3. **Drop LBank** from v1 and use one of the two free slots for another exchange.

**Decided and shipped: (2).** LBank is spot-only and the panel says futures is
unavailable; the adapter raises `NotSupported` for futures rather than guessing
a signature scheme. (3) was declined — all 8 exchanges are in v1 (Q1). (1) stays
live as an *external action* with unknown lead time, not an open decision: if
the private docs arrive, futures is added then.

**Spot is a full round trip.** `close_position` sells
the holding back at market (`sell_market`, sized in the base asset) instead of
raising `NotSupported`, so the Q5e policy can actually flatten a spot leg and a
bought position is never stranded. Note LBank's asymmetric market orders: a buy
carries the *quote* amount to spend, a sell carries the *base* quantity. Spot
still has no SL/TP through the documented API, so with the default Q5e policy a
spot leg with SL/TP set will buy and immediately sell back — which is the
policy working, not a bug, but it costs two fees. Set SL/TP to blank on LBank
spot, or wait for (1).

## Q11. Hyperliquid agent wallets ✅ They cannot withdraw; no testnet check

**Answered by the admin 2026-08-23.** An agent wallet has no withdrawal
function to sign with — not on Hyperliquid and not on any of the other seven —
so a testnet drill to prove it is not a release gate. The Hyperliquid adapter
ships as it stands and is not to be modified: it works.

The §7 enforcement around it is unchanged. A credential that *proves* withdrawal
rights is still refused at connect time, and `ConnectedAccount.clean()` still
blocks activating one that was never checked. Nothing was loosened by this
answer.

*On the record about the evidence:* the vendored docs and the `hyperliquid-docs`
server are silent on the question — they neither grant an agent withdrawal
rights nor deny them (checked again 2026-08-23). The answer here is the admin's
determination, not a citation, which is why it is written down rather than left
implied.

### The part that *is* a platform problem: expiry

From the technical team, and the one thing about agent access this platform must
handle itself: **an approval lasts at most 180 days.** Confirmed in the exchange
docs — `approveAgent` takes an optional `valid_until` capped at 180 days, and an
expired API wallet is **pruned** rather than refused. There is no error, no
rejection, and no endpoint to ask. The account simply stops trading.

So the platform tracks the date and counts down to it:

| Piece | Where |
|---|---|
| The date, recorded at connect time, validated against the 180-day ceiling | `ConnectedAccount.credential_expires_at`, `ConnectedAccountCreateSerializer.validate_credential_expires_at` |
| The countdown and its three states (`""` / `expiring` / `expired`) | `apps/accounts/credentials.py` |
| The persistent notice — raised once, escalated on expiry, **cleared on renewal** | `credentials.sync_notifications`, swept from `/accounts/accounts/balances/` |
| The panel: a banner in wallet management, a badge per row, the countdown on the account page | `pages/accounts/index.vue`, `pages/accounts/[id].vue`, `components/accounts/ConnectForm.vue` |
| `CREDENTIAL_EXPIRY_WARN_DAYS` (default **21**), `CREDENTIAL_MAX_AGENT_DAYS` (**180**) | `settings.CREDENTIALS` |

Three decisions inside that, each with a test in
`backend/tests/test_credential_expiry.py`:

1. **Reported, never enforced.** An expiring credential still trades, and an
   expired one is not removed from the fan-out. Dropping an account because a
   date is near would stop it for a reason the exchange never gave, on a guess
   that the partner has not quietly renewed. When it really is dead, the leg
   fails through the path every other failure already takes.
2. **A blank date warns about nothing.** Seven of the eight venues have no expiry
   at all, and an approval whose `valid_until` nobody recorded has a date this
   platform does not know. Filling in "connect + 180 days" would put a confident
   wrong number on screen; the ceiling rejects a typo, it never invents a date.
3. **The notice clears itself on renewal.** Spec §4's rule that a notice never
   expires on its own is about a failure that already happened. This is a
   countdown, and one that has been reset is a stale claim by the platform, not
   news the admin should have to dismiss by hand. It is still never cleared by
   *time* — only by the condition ending.

## Q12. Sizing arithmetic ✅ Flat 99%, so $9.90 — then rounded down to the step

Your example: accounts of $10, $50, $100 → use $9, $49.50, $99. $49.50 and $99
are exactly 99%, but 99% of $10 is **$9.90, not $9** ($9 is 90%).

**Decided: a flat 99% everywhere** — `BALANCE_FRACTION=0.99`, so $10 → $9.90.
The $9 is read as a typo, not a second rule. The result is then rounded **down**
to the exchange's quantity step, never up, and an account below the exchange's
minimum notional is skipped entirely rather than rounded up past 99% (spec §5,
Q18). `apps/trading/sizing.py`, `backend/tests/test_sizing.py`.

## Q13. Market data — where the chart's prices come from ✅ Public feed, labelled

Spec §3 wants a chart; nothing in the spec says where the prices come from. The
platform holds trading credentials, so the decision taken is that **market data
never touches them**: `apps/exchanges/marketdata.py` is a separate, credential-
free module that calls public endpoints (Binance, then Bybit) and caches the
result across all accounts. It is not an adapter and is not per account.

Three rules fall out of that, and they are implemented rather than assumed:

1. **There are no fake prices.** *(Amended 13 Aug 2026 — see below.)* With no
   provider reachable the API returns 503 and the panel says the feed is down.
   Nothing draws a candle nobody quoted.
2. **No price means no trade sized.** A market order has no price of its own,
   and sizing needs one (qty = notional / price). The reference price reaches
   the engine only when an exchange actually answered; otherwise the adapter
   must price itself (the paper adapter does) or the leg fails loudly.
3. **PnL is computed server-side, in Decimal.** `/api/trading/positions/` marks
   every leg to market and returns the numbers as strings. The browser renders
   them; it does not re-implement the formula in floats.

Set `MARKET_DATA_ENABLED=false` for an air-gapped deployment, or reorder
`MARKET_DATA_PROVIDERS`.

**Amendment, 13 Aug 2026 — the synthetic fallback is gone.** The original answer
allowed a labelled synthetic series so the chart still drew something. The admin
rejected that: the panel must carry real prices only. `SyntheticSource` is
deleted, `get_candles`/`get_ticker` raise, the endpoints answer 503, and the
panel renders an explicit "no price feed" state.

Removing it exposed why it had been firing on the development machine at all:
`httpx` inherits the shell's `ALL_PROXY`, and a `socks://` URL — what most
shells export — is a scheme it refuses outright, so *every* provider call failed
on a machine that could reach Binance directly. `marketdata.resolve_proxy()`
now normalises that to `socks5://` (with `socksio` installed), drops a proxy it
cannot parse instead of failing the call, and takes `MARKET_DATA_PROXY` as an
explicit override. A silent fallback had been hiding a plain configuration bug,
which is the second argument against having one.

## Q14. Emergency halt — a control, not a redeploy ✅ Runtime switch, env can pin

Spec §7 recommends a "stop all" and left the shape open. Decided:

- A `KillSwitch` row, flipped from the panel's top bar (any page) or Settings,
  effective on the next order — no restart.
- `STOP_ALL=true` in the environment **pins** it on: the API refuses to clear a
  halt that was deployed, and the panel renders the control locked.
- Halting is one click with no dialog; **resuming** asks. The moment a halt is
  wanted is not the moment to fill in a form.
- Closing and amending open positions keep working while halted. A halt that
  stranded open leveraged positions would be more dangerous than what it stops.
  (Amending only *said* so until the audit: `amend_sltp` fanned out with the
  default `respect_stop_all=True`, so a halted amend returned HTTP 500. Both
  paths now pass `respect_stop_all=False` and both have a test —
  `test_sltp_can_still_be_amended_while_halted`.)
- When the switch cannot be read at all (database down), routing is treated as
  **halted**. Failing open would route partner capital on a guess.
- **Amended in use (2026-08-19).** The panel's Stop-all now *also flattens*:
  one request that halts routing and then market-closes every open trade. The
  admin's reading of the control is the operative one — stopping the next order
  does nothing about the leveraged position already running, which is the
  situation the button is reached for. The halt is applied first so nothing can
  be routed into the gap while the close fans out, and a leg the exchange would
  not flatten leaves its trade OPEN with its own §4 notice rather than being
  reported as closed.
  The API keeps the old meaning by default: flattening happens only when the
  caller sends `close_positions: true` (what the button sends), so a halt
  flipped by anything else still touches nothing that is already live.
  Pinned by `test_stop_all_can_flatten_every_open_trade` and
  `test_a_plain_halt_still_leaves_open_positions_alone`.

## Q15. One open trade per account ✅ Enforced server-side, per account

Spec §5 states it; nothing enforced it. A second entry now excludes accounts
that already hold a filled, unclosed leg, rather than refusing the whole
fan-out: one account still winding a position down is no reason to keep the
other nine flat. If *no* account is eligible the API answers 409 rather than
recording an empty trade — a ghost open trade would sit in the positions panel
looking like a position nobody holds.

## Q16. Failure notices moved into the top bar ✅ Spec §4 amendment, on the record

Spec §4 asks for a persistent ~190 × 110px notice at the top of the screen. Built
as specified, it covered the chart at exactly the moment the admin needed to
read it — reported in use, so the placement changed and the requirement did not:

- the notices now live in a **notification centre in the top bar**, present on
  every page, with an amber count on the bell whenever anything is outstanding;
- **nothing auto-expires.** Only an explicit dismiss clears an item, and the
  dismissal is recorded server-side so it survives a reload;
- a newly arrived failure **opens the panel by itself**, so it is still
  unmissable rather than merely available;
- each card keeps the spec's dimensions inside the panel.

The requirement spec §4 is protecting — a failed order on a partner's account
cannot be missed or silently timed out — is intact. The fixed screen position is
what was given up, and this is where that is recorded (spec §10 allows it).

## Q17. Installable panel (PWA) ✅ Manifest, icons, minimal worker

Requested after first use on a phone. `frontend/public/manifest.webmanifest`
plus a 192/512/maskable icon set and a 180px `apple-touch-icon`; iOS reads the
`apple-mobile-web-app-*` meta tags instead of the manifest, so those are set too.

`public/sw.js` exists **for installability, not for offline trading**, and is
written so it cannot make the panel lie: `/api/**` and `/ws/**` are never
cached, navigations are network-first, and only content-hashed build assets are
served from the cache. A cached balance or price is a wrong number presented as
a current one, which on this panel is worse than an error.

## Q18. Minimum notional on OKX and Gate.io ✅ Derived, not guessed

Spec §5 says an account below the exchange's minimum is **skipped** with a
notice. That decision is only as good as the minimum it compares against.

`OkxAdapter.get_symbol_rules` and `GateioAdapter.get_symbol_rules` both returned a
hardcoded `min_notional = D("5")`. Neither exchange publishes a per-symbol
minimum notional in the instrument endpoint the adapter already calls — OKX
enforces `minSz` (a quantity), Gate enforces a whole number of contracts — so
the 5 was a stand-in, not a reading.

It was demonstrably wrong elsewhere: Binance returns **50** for BTCUSDT, verified
live on 2026-08-13. A small account that should have been skipped could therefore
be sent an order the exchange rejects, and a leg fails at the exchange instead of
being cleanly skipped by sizing.

Options:

- Derive the floor from what the exchange *does* publish (`minSz` × mark price
  on OKX; `quanto_multiplier` × mark price on Gate) — correct, one extra call.
- Keep a constant but make it per-exchange and sourced, not a shared 5.
- Leave it and accept exchange-side rejections for tiny accounts.

*Resolved 2026-08-16 with the first option* — implemented in both adapters:

- **OKX**: `min_notional = minSz × ctVal × price`, where price is the mark price
  for futures (`GET /api/v5/public/mark-price`) and the last trade price for spot
  (`GET /api/v5/market/ticker`, futures-only mark endpoint otherwise).
- **Gate.io**: `min_notional = quanto_multiplier × mark price`, one whole
  contract valued at today's price. The adapter also stopped declaring `SPOT` in
  its capabilities — it never supported it.

The engine already reads `rules.min_notional` (via `get_symbol_rules`) when
sizing, so the fix flows straight into skip decisions. See
`docs/exchanges/coverage.md`.

## Q19. Fan-out deadline 1s → 4s → 3s → 5s → 10s, and the re-read behind it ✅ Spec §4 amendment, on the record

Reported in use: on the production VPS a healthy entry was failing the §4
deadline. Each leg's exchange round trips (balance, leverage, order, then
SL/TP placement) were landing at 1–2 seconds, the 1s cap turned that into a
failure notification nobody could act on, and the panel showed a fake
"within the budget" reading against the same number that was being blown.

The change and what it deliberately is not:

- `FANOUT_TIMEOUT_SECONDS` now defaults to **10.0** (`config/settings.py`,
  `.env.example`, `.env.production.example`), with an env override per
  deployment. Test hooks take an explicit `timeout=` so the suite stays fast
  and the platform default is only exercised at its true value. The number has
  moved 1.0 → 4.0 → 3.0 → 5.0 → 10.0; each step was reported from live use, and
  the direction is deliberate. The deadline is a tripwire for an exchange that
  has genuinely stopped answering, not a service-level target for a healthy
  leg, and every second of it costs nothing when nothing is stuck.
- It is **not** a relaxation of §4's concurrency contract. Legs still run in
  one `asyncio.gather`; one slow exchange still cannot hold up the others past
  the deadline; a leg that overruns is abandoned, not awaited; a failed order
  still raises a persistent notification.
- The spec text (platform-spec.md §4), conformance table, gap analysis, and
  the deploy runbook now all name the setting rather than the number.

Why not instead make the fan-out tolerate the 1s by pooling connections or
warming adapters? Pooling *one account's leg into another's* is still
forbidden — §2 isolation is absolute — and that was the version rejected in
the first amendment. What was added instead is a **warm adapter pool**
(`apps/exchanges/pool.py`): each account keeps its own isolated adapter, its
own client, its own rate limiter, and the pool only keeps *already-created*
adapters alive between actions. A leg no longer pays a TCP + TLS handshake
(and Hyperliquid no longer re-downloads its asset catalogue) before its first
real call, so a healthy leg lands in tens of milliseconds — which is what lets
the default sit at 3.0 rather than 4.0.

**Note:** the change moves the *deadline*. The panel's "within the budget"
check and the audit `fanout_ms` both read `FANOUT_TIMEOUT_SECONDS`, so they
stay truthful together.

### The deadline was never the real bug — the reporting was

Raising the number does not fix "the panel said the trade failed and the
exchange had opened it"; it only makes it rarer. Cancelling a coroutine cannot
unsend a request the exchange already received, so **any** leg that fails after
the order goes out may describe a position that exists.

Two things were wrong, and both are fixed:

1. **Only the deadline was re-read.** The reconcile ran for `leg.timed_out`
   alone. But the HTTP client's own ceiling sits *below* the fan-out deadline
   (`rest.default_timeout` is 0.75 of the budget), so a slow venue almost
   always raised `ExchangeUnavailable: request timed out` first — a plain
   adapter error, which never reconciled. That was the reported bug. The
   re-read now covers every **unconfirmed** leg: everything whose failure code
   is not in `fanout.NEVER_SENT_CODES` (sizing skips, the SL/TP resolver, the
   local rate limiter, a rejected credential — the failures the platform can
   name the moment it stopped).
2. **"Unknown" was reported as "did not happen".** A re-read now has three
   outcomes, not two: `late_fill` (the exchange holds the position — it is a
   fill, with protection attached or confirmed), `not_filled` (the exchange
   answered and holds nothing — the reason is kept, the account is freed), and
   *unchanged plus a warning* when the venue will not answer at all, which
   tells the admin in as many words that it is **not known** whether the order
   landed. Only the second one is treated as proof that nothing happened, and
   only for a market order — a resting limit order shows no position and is
   still live.

And because the response to the admin has to end, there is a second half:
`services.reconcile_open_trade()` asks the same question again, later, off the
positions poll (rate-limited to one sweep every five seconds across all open
panels). A fill that landed twenty seconds past the deadline still becomes a
position the panel counts, with real size, entry and PnL. Until it settles, the
account is **not** offered a new trade — spec §5's one-position-per-account
rule reads "unknown" as "possibly holding", because the alternative is routing
a second entry into an account that already has one.

## Bot mode — Q20–Q27 ✅ Answered 2026-08-23

Eight decisions that shape `docs/bot-mode.md`, taken before any of it is built,
because every one of them is cheap now and expensive in that document's Phase 6.
Same standing as Q1–Q9: binding.

The frame all eight sit inside: **a bot is a signal source, not a second
execution path.** It calls `route_open` / `route_amend` / `route_close` — the
same calls the admin's own button makes — and inherits §5 sizing, the §4 fan-out
and its deadline, account isolation, `NEVER_SENT_CODES` reconciliation, the §7
halt and §8 history by going through the front door. A second order path for the
bot would be a second set of all of those, silently different.

What actually changes when the human leaves the loop, and what every answer
below is defending against: a bug **repeats** — once per bar, at 99% of every
partner's balance; **nobody is watching at 03:00**, so "the admin sees the
notification and acts" is not a failure plan; and the blast radius is the whole
book, because there is no diversification anywhere in this system by design.

### Q20. Who decides position size ✅ The platform, always

`strategy.entry("L", strategy.long, qty=2)` names a quantity. §5 says margin is
99% of *that account's* balance with leverage on top. Both cannot hold.

**The script decides direction and timing; the platform decides size.** `qty`,
`strategy.percent_of_equity`, `default_qty_value` and `default_qty_type` are
parsed for compatibility and then **ignored, with a warning shown at upload
time** — never silently, per Q24's rule against a script that lies.

Honouring `qty` would hand a $50 account and a $50,000 account the same two
units, which is not a smaller version of the same trade — it is a different
strategy on each account. Rounding stays where it already is: `sizing.py` floors
to the exchange step and skips below minimum notional, and the bot rounds
nothing itself.

The type carries the decision: `StrategyIntent` has no quantity, leverage,
account or price field at all, so there is nowhere for a script's `qty` to
travel to.

### Q21. Leverage and SL/TP ✅ Bot-level settings; a percent `strategy.exit` wins per trade

The bot's configuration carries `leverage`, `sl_pct` and `tp_pct` exactly as the
order ticket does, and they are identical across accounts like every other
trade (§5).

If the script *also* calls `strategy.exit(loss=…, profit=…)` **in percent**, the
script wins for that trade — it is the more specific instruction — converted to
whichever Q5a basis is in force and validated against the liquidation distance
the same way the ticket validates a typed-in stop.

`strategy.exit` **in ticks or points is rejected at validation.** Converting
either needs the symbol's tick size and contract rules, which the script has no
access to and which differ per exchange; a silent guess there is a stop in the
wrong place on seven venues out of eight.

### Q22. Contention for an account ✅ First claim wins, and the admin outranks a bot

One open trade per account (§5, Q15) means two bots on two symbols will contend,
and so will a bot and a manual entry.

1. A bot entry **skips** any account already in an open trade. The existing
   `accounts_in_open_trades` check already refuses it; the bot reports it as
   **"sat out"**, not as a failure — it is the spec §6 rule, not an error, and
   the account joins the next trade.
2. A **manual** entry on an account a bot is holding is **refused**, with a
   message naming the bot and a one-click "stop the bot and take the trade".
   Quietly taking the position would leave the bot's state machine describing a
   position it no longer has.
3. **`close-all` and Stop-all stop every running bot.** This is the most
   important line of the eight. A halt that flattens positions while a bot is
   still evaluating is a halt that re-enters ninety seconds later — which is not
   a halt. `killswitch.set_stop_all(True)` and the panel's flatten path both
   stop bots, pinned by `test_stop_all_stops_every_running_bot` and
   `test_a_stopped_bot_does_not_re_enter_after_a_flatten`.

### Q23. Bar timing ✅ Confirmed bars only; `calc_on_every_tick=true` is a validation error

The bot evaluates **once, on bar close**, and routes immediately after. A
realtime bar repaints — the value a condition read mid-bar can be gone by the
close — and the backtest never sees that, which is the mechanism behind nearly
every "it backtested beautifully and lost money live". Removing it makes backtest
and live identical except for slippage, which is measurable.

`calc_on_every_tick=true` is therefore **honoured nowhere**: there is no
configuration in which this platform evaluates intrabar in v1. It was a
validation *error* until 2026-09-04 and is now an accepted-and-reported inert
property (`properties.INERT`) — the behaviour is identical and the script still
loads, because refusing a whole strategy over a setting that changes nothing
here is a rejection with no remedy.
Intrabar can return in v2 behind a per-bot flag, on top of the snapshot/restore
hooks the runtime is built with anyway, and only with a divergence test.

### Q24. The Pine subset ✅ The v1 list in `docs/bot-mode.md` §1.3 — everything else rejected by name

Full Pine v5 is a large language and chasing all of it is how this runs for six
months. v1 covers the subset listed there — series, `ta.*`, `math.*`, control
flow, user functions, inputs, `strategy.entry/close/close_all/exit`, plots as
recorded annotations — and the validator **rejects anything outside it by name,
line and column**.

Nothing outside the subset is ever silently ignored. `request.security`,
`array`/`matrix`/`map`, drawing objects, `strategy.order`/`cancel`, `pyramiding`,
`import`, and `strategy.risk.*` each get their own message saying which construct
and why. The rule is the same one Q13 took for prices: a script that loads and
quietly does not do what it says is worse than a script that will not load,
exactly as a synthetic price series is worse than a 503.

**Amendment (2026-09-03): user-defined types, methods and enums are now in the
subset.** They were three of the rejections above — "needs a type system" — and
the type system now exists (`apps/pine/objects.py`): `type` declares an object
with typed fields and defaults, `method f(T this, …)` binds a function to a type
and is dispatched and overloaded by receiver type, `enum` is a closed set of
named members usable as a `switch` subject. Objects are assigned by reference,
`var` persists one and its fields, and `Name.copy()` is the shallow copy that
breaks the reference. The Q24 rule is unchanged and still applies *inside* the
feature: the validator rejects an unknown field type, a duplicate type or
method, a method on an unknown receiver, an order call inside a method, and
recursion through methods — each by name, line and column — and `obj.field[n]`
(per-field history) stays rejected the same way `(a + b)[n]` is. What the
lightweight `var → type` inference cannot reach is a located runtime error on
the first bar, never a silent `na`. `apps/pine/parser.py`, `validate.py`,
`runtime.py` and `objects.py` hold it; `tests/fixtures/pine/accept/24_*`,
`25_*` and five `reject/semantic__*` fixtures pin it.

**Amendment (2026-09-04): what a *published* strategy is made of.**
Running the example the admin supplied — `McGinley T3 Flow Campaign`, 731 lines,
`//@version=6` — through the engine produced sixty-eight errors, not one of which
named the real problem. Q24's rule was intact; what was wrong was where the line
had been drawn. Four changes, and one refusal that stands:

- **Line wrapping is read.** TradingView continues a line indented by any number
  of spaces that is *not* a multiple of four (`style_guide.md`). The lexer
  accepted only a trailing backslash, which no exported script contains, so a
  wrapped ternary chain was a syntax error — and the parse error was then
  *replaced* by a sweep of the rest of the file for rejected namespaces, turning
  one unreadable line into sixty confident errors about lines that were fine.
  Both are fixed; the sweep now only reports what sits at or before the failure.
- **Drawing objects are accepted and drawn nowhere.** `line`, `label`, `box`,
  `table`, `polyline` and `linefill` used to be five rejections whose message
  read "has no execution effect here" — and then errored, which is the one
  combination that cannot be right, since a construct with no execution effect
  is exactly the kind this subset already accepts and records (`plot`,
  `bgcolor`). Constructors return an opaque handle so `if na(myLine)` decides
  create-or-move as it does on TradingView. The half that *can* reach an order
  is still refused by name: `DRAWING_READBACKS` — `line.get_price` and its
  family — because a coordinate read back out of a drawing becomes a condition,
  and a condition becomes an order.
- **Decorative constants are values, not argument-list decorations.** `color.*`,
  `size.*`, `position.*` and the rest were accepted only inside a `plot()`
  argument list. Every real script writes `col = up ? color.green : color.red`
  on a line of its own, so the rule cost scripts and bought nothing: a colour
  still has no arithmetic that produces a side, a price or a percent.
- **v6 is read as well as v5**, on the argument this repository already makes —
  the operators, the execution model and every `ta.*` formula are shared, and
  `reference/pinescriptv6/` is what the implementation is checked against. The
  two differences that could bite are **Q34**, below.

The refusal that stands is **`strategy.close(qty_percent = …)`** — a partial
close. Q20 drops `strategy.entry(qty = …)` with a *warning* because the
platform's own sizing is a complete answer to the question that argument asked.
Nothing answers a scale-out: `ExchangeAdapter.close_position` takes no size, so
the nearest available action is to flatten an account the script meant to keep
most of. That is a different strategy and a silent one, which is what this
decision exists to refuse. **Q33** carries the feature, alongside `pyramiding`,
which is the same multi-lot position model seen from the other side.

Also added rather than left to be discovered from a rejection: `syminfo.*`,
`timeframe.*`, `chart.*`, `timenow`, the `int`/`float`/`bool`/`string` casts,
the rest of `str.*` and `math.*`, `input.color`/`time`/`price`/`session`/
`symbol`, and the `strategy.*` performance figures (`closedtrades`,
`netprofit_percent`, `max_drawdown_percent`, …) that every published dashboard
is built from. The performance figures come from the **driver** —
`backtest._Engine._performance` and `supervisor._performance` — for the same
reason `strategy.position_size` does: the account is the driver's, and a runtime
keeping its own scoreboard would be a second one that could disagree.

`tests/fixtures/pine/accept/27_published_strategy.pine` is that example, kept as
a fixture with one edit (the scale-out), so it is lexed, parsed, validated, run
and checked for reproducibility on every commit.

### Q20 note (2026-09-04): the Properties tab is honoured by the backtest

`strategy()`'s ten Properties-tab settings — initial capital, base currency,
order size, pyramiding, commission, limit-fill verification, slippage, margin,
recalculation, fill model — used to be nine warnings saying "parsed and then
ignored". They are now `apps/pine/properties.py`, resolved in one direction
(platform default → what the script declared → what the panel overrode) and
honoured by the backtest, which is what makes a report comparable with the one
TradingView produced from the same script.

Q20 itself is unchanged and is why they are *backtest* properties: live margin
is 99% of each account's own balance with leverage on top, identical across
accounts. So `StrategyProperties.live_departures()` names every setting that
would make the report describe a platform the bot will not run on, the report
header prints them, and `Assumptions._sizing_line` says whose sizing rule
produced the curve rather than always claiming §5. `inert_here()` is the second
list: `calc_on_every_tick` (Q23 — no tick data to recalculate from) and
`fill_orders_on_standard_ohlc` (no Heikin Ashi candles to correct) are accepted
and reported as doing nothing, rather than refusing the script over a setting
that changes no behaviour here.

### Q25. The bot's own halt ✅ Seven auto-stop triggers, none of them auto-resume

Separate from and on top of the §7 platform kill switch, because the kill switch
answers "the admin wants everything stopped" and this answers "nobody is awake
and this bot is behaving in a way that means something is wrong".

| Trigger | Default |
|---|---|
| Consecutive losing trades | 5 |
| Drawdown from the bot's own peak equity | 15% |
| Bar feed gap that could not be repaired | any |
| Runtime error in the script | any — the first one |
| Broker state disagrees with bot state after 2 reconcile passes | any |
| Trades in a rolling hour | > 10 |
| Running with no confirmed bar for | 3× the timeframe |

Every row is configurable per bot with these as defaults, and every row is
**auto-stop, never auto-pause-and-resume**. A bot that stopped itself is
restarted by a person who has read why. An unrepairable feed gap stops rather
than skips, because the strategy's state machine now disagrees with the market;
a state disagreement stops rather than self-corrects, because auto-correcting a
disagreement nobody understands is how a recovery becomes a liquidation.

### Q26. Retention ✅ Every intent and action forever; bars by timeframe

`BotAction` and the intent that produced it are kept **forever**. That is the
audit trail — what the bot decided, when, why, and which legs came back — and it
is small.

Bars are the volume: 1,440 rows/day/bot at 1m. At **15m and above, every
evaluated bar is kept for the bot's lifetime**. At **1m and 5m**, only bars where
a signal or a plot value changed, plus a rolling 7-day full window for
debugging. The audit trail never depends on the bars, so trimming them loses
detail, never accountability.

### Q27. Hidden accounts ✅ Unchanged — routed to like everything else, filtered on every read

`ConnectedAccount.hidden` stays read-side only. A bot fans out to hidden
accounts identically, and nothing in `apps/pine/` or `apps/bots/` may import
`accounts.visibility` — the same prohibition `apps/engine/` is under.

Every bot **read** surface filters: bot list, bot detail, run history, backtest
reports that name accounts, and every `bot.*` WebSocket payload carrying
per-account data — totals included. Each gets its own case in
`tests/test_account_access.py`. A new bot page shipped without a filter is the
most likely way this invariant gets broken, so the test file is the checklist.

---

## Q28. Cash-flow detection threshold ✅ Per exchange, built that way from the start

**Answered by the admin 2026-08-23.** Not global-for-now-and-split-later: this
platform is meant to run for years, so the shape it will need is the shape it
gets built in. Retrofitting a per-venue threshold later means touching the money
path with live history behind it, which is the worst time to do it.

What was wrong with one number: a perpetual venue pays funding several times a
day and a spot venue pays none, so a single percentage either hides small real
transfers on spot or proposes funding as a withdrawal on perps. It cannot be
right in both places.

```
LEDGER_DETECT_MIN_PCT_HYPERLIQUID=0.5
LEDGER_DETECT_MIN_USDT_BYBIT=2
```

`settings._detect_overrides()` reads any `LEDGER_DETECT_MIN_{USDT,PCT}_<EXCHANGE>`
out of the environment into `LEDGER["DETECT_PER_EXCHANGE"]`, and
`detection.threshold(equity, exchange)` reads the override before the global.
Three properties, each with a test in `tests/test_ledger_detection.py`:

- **Each half falls back on its own.** Overriding the floor does not silently
  reset the percentage to a default nobody chose.
- **An untuned venue behaves exactly as before.** The global pair is the
  fallback, not an error — so this change moved no existing threshold.
- **Adding an exchange needs no change here.** The names come from the
  environment, not a hardcoded list.

The defaults stay global and identical until real venue data says what each
spread actually is. That measurement is not a decision, and the code no longer
waits for it.

---

# Recorded — not questions

### Legal and regulatory standing ✅ Signed off (2026-08-23)

Spec §11 flagged that routing trades for $50k–$100k of other people's capital
can trigger financial-services or trading-adviser registration depending on
jurisdiction and compensation structure.

**The admin confirms this has been reviewed and signed off by a lawyer.** It is
closed and it is not a repository question: no code change follows from it, and
nothing here gates on it. The spec's own §11 note stays as written — it records
why the question was asked, and the spec is the contract.

### Financial Management — the ledger and profit split (2026-08-16)

The admin trades once; the ledger records what capital each account has and
splits profit by role. Four decisions, now binding:

1. **Cash flows are recorded manually.** Deposits and withdrawals are entered
   in the panel, not imported — §7 requires trade-only, non-withdrawable API
   keys, so no exchange can move money and no import API exists to call. This
   is a feature boundary, not a missing one.
2. **The split divides profit only.** On a loss there is nothing to divide;
   the loss is the PnL shown, and every share is 0.
3. **One global split** in the panel settings (default investor 60 / trader 20
   / programmer 20) applies to every account; the percentages must sum to
   exactly 100. Percentages, not dollars — each account's profit is scaled by
   them.
4. **PnL is since inception**, per account and in the totals, from
   `last_balance` (the live balance poller). Nothing in the ledger is an
   exchange import; mark-to-market comes from the existing balance feed.

Backed by `backend/apps/accounts/ledger.py`, `/accounts/ledger/*` endpoints
(`tests/test_ledger.py`, `tests/test_hidden_accounts.py`) and the `/finance`
page + Settings "Profit split" card.

### Detecting a cash flow the exchange will not report (2026-08-20)

An amendment to decision 1 above, not a reversal. Cash flows are still recorded
by a person — §7 keys are trade-only and no import API exists — but the platform
no longer stays silent when it can see money move. It subtracts:

```
equity now − equity at the last flat reading
  − PnL of the legs it closed itself in that window       (A: a trade result)
  − deposits and withdrawals already recorded in it       (already explained)
  = unexplained                                            (B: out, C: in)
```

Five decisions, now binding:

1. **Equity, not available balance.** Available drops the moment margin is
   locked into a position, which would read as a withdrawal on every entry.
   `ConnectedAccount.last_equity` is the exchange's `Balance.total`.
2. **Flat to flat only.** Equity carries unrealised PnL, so mid-trade it moves
   with the market. `ledger_cursor_*` only advances on a reading taken while the
   account holds no open leg, so no window can contain a market swing.
3. **Proposed, never booked.** A `DetectedMovement` is a queue item. Invested
   capital changes only when an operator accepts it, and they may correct the
   direction and the amount on the way in — the platform inferred both by
   subtraction, and the person who moved the money knows better.
4. **A threshold, not exactness.** Fees, funding and exchange rounding move
   equity without anyone moving money. `LEDGER_DETECT_MIN_USDT` (a floor) and
   `LEDGER_DETECT_MIN_PCT` (a share of the account), larger wins. Below it the
   cursor still advances, so the noise never accumulates into a false proposal.
5. **Every write is attributed.** `LedgerEvent` is append-only and records the
   actor, the action, and the before/after of the fields that actually changed
   — including deletions, which outlive the row they describe. A blank actor
   means the platform itself, which is only ever the `detected` action.

Whether the threshold should be per-exchange is **Q28** — it is.

Backed by `backend/apps/accounts/detection.py`, `backend/apps/accounts/
bookkeeping.py`, `/accounts/ledger/detections/*` and `/accounts/ledger/events/`
(`tests/test_ledger_detection.py`), and the `/finance` page's "Unexplained
balance changes" and "Who changed what" cards.

---

## Q33. A scale-out is a real feature, not a refusal

**Raised 2026-09-04 reading a published strategy through the engine; answered
the same day.** `apps/pine/subset.py`, `apps/engine/executor.py:reduce_trade`,
`apps/trading/services.py:route_reduce`, `TradeReduction`.

`strategy.close(id, qty_percent = 30)` — take 30% off, keep the rest running —
is standard in published strategies, and the example that prompted this pass
defaults to a TP1/TP2/TP3 scale-out. It is now supported.

**The cost estimate that came with the question was wrong, in the platform's
favour.** It said `ExchangeAdapter.close_position` would have to gain a size
across eight adapters, none of which has been run live. It does not: a partial
exit is a **reduce-only market order in the opposite direction**, and
`place_order(..., reduce_only=True)` has been on the seam since it was written.
So the whole change sits above the adapter layer, and **the Hyperliquid adapter
is not touched**.

Five decisions inside it:

1. **The intent carries a fraction, and a fraction is not a quantity.**
   `StrategyIntent.position_fraction` is a proportion of a position the platform
   already sized — no currency, no contracts, no account — which makes it the
   same kind of field as `sl_pct`: identical on every account, with only the
   dollar size differing (spec §5). `strategy.close(qty = 2)` stays refused,
   because a contract count means a different thing on every account under Q20
   sizing and there is nothing to translate it into.

2. **The instruction is a target, not an amount.** "End up at 60% of the entry",
   never "take 40% off". That makes it idempotent: re-planning the same bar
   after a restart asks the exchanges for a size they are already at, and the
   level is not taken twice. Every level is a share of what the *entry* filled,
   so the exchange's rounding grid does not compound across TP1/TP2/TP3.

3. **Percent-of-remaining, because that is what TradingView does.** A 40/30/30
   split leaves **29.4% running**, which exits on the stop or a reversal rather
   than on TP3. Surprising, and correct: the alternative is a script that
   backtests differently here than on the chart it was written against, which is
   the one thing Q24 exists to prevent.

4. **An account that cannot take its share keeps the whole position**, with a
   spec §4 notification — no reduce-only on the venue, or a share (or a
   remainder) under the exchange's minimum. Rounding up to reach the minimum
   would exit *more* than the script asked for, and flattening the account
   instead would be a different strategy, silently. Same treatment as an account
   too small to have taken the entry.

5. **Out of range is refused, not clamped.** TradingView clamps `qty_percent` to
   0–100. A clamp here would turn a bug in the arithmetic that produced the
   number into a full exit without saying so, so a literal outside the range is
   a validation error (`bad_close_percent`) and a computed one stops the bar.

Two things found on the way, both fixed:

- **Toobit's `place_order` accepted `reduce_only` and ignored it**, deriving the
  hedge-mode `positionSide` from the *order* side. A reduce-only sell against a
  long would have opened a short instead of reducing the long. Latent until this
  feature made it reachable.
- **The paper adapter ignored it too**, which would have made the scale-out
  tests pass against a fixture that replaces a long with a small short.

**`pyramiding` is still refused and still reported.** It is the same multi-lot
question from the other side, but §5 commits 99% of each balance on the first
entry, so there is nothing left to add to — and honouring one direction without
the other would let a backtest scale in and never out.

A scale-out is money that settles into the account long before the leg closes,
so it gets its own row (`TradeReduction`) rather than waiting for
`TradeLeg.pnl`: without one the cash surfaces in `accounts.detection` as an
unexplained balance change and is offered to the operator as somebody's deposit.
`possync` writes one for a position that shrank with no order from here, at an
**unknown** price — `get_closed_pnl` reports a closed position, not a slice of an
open one, so there is nothing at that seam to price it from, and a mark price is
not a fill.

---

## Q29. `ta.*` golden values ✅ TradingView exports, every indicator

Answered by the admin, 2026-09-12. The seeded family — `rma`, `rsi`, `atr` and
everything built on them — is pinned to values exported from TradingView, where
a seeding misreading is silent and permanent. The arithmetically unambiguous
ones (`sma`, `stdev`, `highest`, `change`) are pinned to TradingView output as
well, rather than to values recomputed from the reference formulas: an oracle
written from the same formulas as the code cannot disagree with it.

The exports are a sitting at TradingView, not code. Until they are committed,
`tests/test_pine_ta.py` compares the incremental implementations against naive
transcriptions of `reference/pinescriptv6/` and asserts the warm-up shape and
the `rma` seeding; `test_the_exported_golden_values` runs the moment a file
lands in `backend/tests/fixtures/pine/golden/` (format in its README).

---

## Q30. A percent exit is spelled `loss_pct=` / `profit_pct=` ✅ Answered in code

Raised and answered 2026-08-25, implementing Phase 1. A deliberate difference
from TradingView, not an omission.

Q21 says a percent `strategy.exit` wins for that trade and a tick or point exit
is rejected. Pine's own `strategy.exit` spells both the same way: `loss=` and
`profit=` are **in ticks**, and `stop=`/`limit=` are absolute prices. There is no
percent argument to accept, and reading `loss=10` as "10 percent" would give a
TradingView script a different meaning here without saying so — the failure Q24
exists to prevent, on the argument that limits the loss.

So `loss`, `profit`, `stop`, `limit`, `trail_points`, `trail_offset` and
`trail_price` are **rejected by name**, each with its own message, and the
platform provides `loss_pct=` / `profit_pct=`. A script written for TradingView
fails to load rather than trading a different stop, and the error says which
argument to change to what. `apps/pine/subset.py` holds both halves —
`EXIT_PERCENT_ARGS` and the `unsupported_exit_*` rejections — and
`tests/test_pine_validate.py` proves each message, line and column.

Two narrowings were recorded with it: decorative constants accepted only inside
a visual call (since widened, see the Q24 amendments), and the **Q27 read-surface
carve-out** — `accounts.visibility` may be imported by `apps/bots/views.py` and
`apps/bots/serializers.py` and nowhere else in `apps/pine/` or `apps/bots/`,
enforced by `tests/test_account_access.py` walking both packages' imports.

---

## Q31. Passkeys ✅ Not part of the panel

Answered by the admin, 2026-09-12: the passkey in use guards the **VPS**, not
the application login, so it has no bearing on the panel. The access model is
unchanged — one shared staff login, `PanelSession` rows as the access list,
the authenticator-app second factor (A1) and "remember this browser" (A2) as
the optional layer in `docs/security-plan.md`. No passkey phase is planned.

---

## Q32. WAF in front of the panel ✅ No

Answered by the admin, 2026-09-12: latency and WebSocket performance matter
more. Caddy in `docker-compose.prod.yml` keeps short-circuiting `/ws/*` straight
to Channels, and no proxying WAF sits in front of either path — fronting HTTP
alone would be two paths to one host with only one protected.

---

## Q34. Pine v5 and v6 ✅ One implementation, checked against TradingView

Answered by the admin, 2026-09-12: both versions run on the current
implementation, and TradingView's output is the check. The two differences that
could bite — v6's boolean short-circuiting and `na` in a condition — have no
reachable effect inside the subset (an operand has nowhere to put a side
effect; a `ta.*` site advances every bar regardless of branch,
`runtime._advance_untouched`; `series._Na.__bool__` is false in both), so
`validate.SUPPORTED_VERSIONS` stays `{5, 6}` over one runtime. A TradingView
export of a script under each version is what confirms it, the same kind of
fixture as Q29's and `tests/test_tradingview_parity.py`.

---

## Q35. Which series a bot reads its signal from ✅ The instrument it trades

Raised 2026-09-12 replaying the admin's McG T3 Flow run, which TradingView drew
on **Hyperliquid spot** `UZEC/USDC` while the bots trade the `ZEC`
**perpetual**. The admin named Hyperliquid futures as the target and left the
design to this repository.

**Decision: signal and execution share one series — the traded instrument,
which on the target venue is the Hyperliquid perpetual.** No separate signal
source is built.

- **A signal on one series and fills on another put every exit on a price the
  position does not have.** `sl_pct` / `profit_pct` are measured from the
  fill; spot and perp differ by basis and funding (one bar: low 1002.7 on spot,
  1001.2 on the perp), so a stop the script placed on spot fires, or fails to,
  on a perp that went somewhere else. Live PnL would stop tracking the Strategy
  Tester — the one comparison the gate exists to make.
- **Hyperliquid spot `UZEC` is a thin, bridged market.** Its filler bars are why
  `feed.untraded` exists. Evaluating a strategy on it to trade 99% of every
  partner account on the perp is the thinner market steering the deeper one.
- **It is what already runs.** A bot reads bars from the instrument it trades;
  a second feed per bot would be a second archive key and another way for the
  chart, the backtest and live to disagree.

What it asks for: McG T3 Flow is re-run on TradingView's `ZECUSDC.P`
(Hyperliquid perpetual), and that Strategy Tester export is the result to review
before it goes live — a new result, not the spot one. Committed beside the spot
fixture, it gives `tests/test_tradingview_parity.py` a perp case. The spot
parity test stays: it proves the engine, which does not depend on the series.

`backtest.run(price_tick =)` stays a replay argument for lining up with a
TradingView chart quoted coarser than the venue; it is not a panel setting.
Untraded filler bars are dropped from backtest and live alike
(`feed.untraded`), which parity needs on any thin pair.

## Q36. How the admin watches an unattended book ✅ One Telegram chat, read-only commands

Raised 2026-09-12: the admin asked for every important panel event — trades,
bot starts and stops, deposits and withdrawals, SL/TP, auto-stops, feed gaps,
reconciliation, risk-gate refusals, errors, admin actions — delivered to their
Telegram (`@Abyys01`), so running bots does not mean watching the panel.
Answered directly by the admin:

- **Notifications plus read-only commands** (`/status`, `/positions`,
  `/balance`, `/bots`, `/help`), answered only in the linked chat. Nothing
  from Telegram can place, amend or close an order, touch the halt, or start a
  bot.
- **Message language is a setting, English or Persian.**
- **One recipient.**

**Decision: the log table is the outbox.** `apps/telegram/` adds a
`run_telegram` compose service that tails `LogEntry` from a stored cursor.
Every process already writes there (backend, `possync`, `run_bots`), so it sees
them all, resumes after a restart, and adds nothing to the routing path. An
event is an ordinary `system_log(..., error_code=CODE, context={...})` call at
the place it happens, and `apps/telegram/events.py` lists which codes are
events; any other ERROR row goes out as a generic "system error".
`tests/test_telegram.py` fails when a code has no title in both languages, or
when nothing emits it.

- **Telegram reads as a non-`_svc` reader.** The chat has no Django user, so a
  hidden account's rows never leave, and a fan-out is counted over its visible
  legs only. A free-text error that names a hidden label is dropped.
- **Linking is a one-time deep link and a username match.** The Bot API cannot
  message a username. The chat links only when the `/start` code matches, the
  sender is the named recipient, and the chat is private.
- **The token is a credential.** It is Fernet at rest, never returned, and
  redacted from both log handlers: the Bot API URL carries it in the path, and
  httpx prints request URLs. The proxy is explicit only (`TELEGRAM_PROXY`).
- **Silence must not read as calm.** The card shows the service's heartbeat.
  Switching the notifier off, unlinking it or replacing the token first tells
  the chat who did it. A backlog (the service was down) arrives as one summary
  message rather than a flood.
- The credential-expiry sweep also runs hourly from this service, since it
  otherwise ran only when a panel polled balances.

**Amendment (2026-09-13): linking switches delivery on.** Reported by the
admin: the chat linked, answered "this chat will now receive the panel's
notifications", and a trade opened afterwards sent nothing — delivery waited on
the separate *enabled* switch, which linking left off. The `/start` link now
sets `enabled` and starts the cursor at the head. The same report asked for
every sign-in and every account change, so three events were added:
`signed_in` (every sign-in; a new browser is still `new_device` instead, never
both), `account_paused`, and `account_changed` (the manual/bot trading
switches), all in the admin group.

## Q37. A strategy exit is a trading instruction ✅ Exit policy, per bot and per order

**Asked by the admin (2026-09-13).** A strategy decides its own exits — a
structure break, a trailing rule, a reversal, a target it computes on the bar.
The platform required every order to carry a fixed stop *and* a fixed take
profit, so that kind of strategy could not run: it was made to declare levels
nobody chose, and those levels then fired ahead of the logic that was supposed
to close the trade. The ask: let the strategy's own exit be a first-class
instruction, keep percentage protection as an option rather than the only way
out, and make the API, the webhook payload, the order path, the position
manager and the bot engine agree about it.

**Most of it already existed, and that is the important half of the answer.**
`StrategyIntent.desired_side` has always been `long | short | None`.
`translate.plan()` has always diffed that against what the *exchange* says is
held and emitted `OPEN` / `CLOSE` / `AMEND` / `REDUCE`. A `strategy.close()` on
any bar has always produced a close, at whatever the PnL happened to be. No
line on that path reads a percentage, a target or a threshold. Execution was
already separate from how exits are decided.

What blocked it was one rule in four places: `executor._require_protection`,
`order_views._percent`, `supervisor.protection_gap` (which refused to *start* a
bot whose script managed its own exits and whose percentages were blank), and
§3 of the spec, which says "both are required".

**The answer is a policy with both branches built, defaulting to the old one.**
`apps/trading/protection.py` owns it, and it is the single door every caller
comes through — the ticket, `route_open`, the bot translator and the webhook.

| | `protected` (default) | `strategy_managed` |
|---|---|---|
| SL and TP | both required, refused before any account is touched | both optional |
| What rests at the venue | the stop and the target | whatever was supplied, or the safety net, or nothing |
| What closes the trade | the resting orders, or a close | the strategy's exit signal, at any PnL |
| Start-up check asks | "can this bot supply both?" | "can this script ever close a position?" |

Every bot and every trade written before Q37 is `protected`, the manual ticket
defaults to it, and an order body with no `exit_policy` behaves exactly as it
did. **Nothing changed for anyone who did not ask for it** — that is what the
regression half of `tests/test_exit_policy*.py` is for.

- **The exit was never the hard part; the refusal was.** Below `plan()`
  everything was already policy-neutral — `sltp.resolve` returns `None` prices
  for a `None` percentage and `open_trade` already had an `else` branch for a
  leg with no protection. The change is mostly the removal of one guard, made
  conditional, plus the bookkeeping to say which branch a trade took.

- **A strategy-managed position is protected by a running process, not by the
  venue.** A crash, a deploy, a severed feed, a lapsed credential — and it is
  live at leverage with nothing resting anywhere. `safety_net_pct` is the
  answer and is deliberately **not** a stop loss: it sits far enough out that
  the strategy's own exit always reaches the position first, and it exists so
  that *something* ends the trade when this platform is not there to. It
  engages only where no real stop was given (`Protection.resting_sl`), because
  two stops on one position is the state Q5d exists to prevent.

- **A net past liquidation is decoration.** At 10x liquidation sits 10% away,
  so a "wide" 20% net can never fire — the position is gone first. That is
  refused at the form and at the intent, naming the leverage and the ceiling,
  rather than arriving as `stop sits below liquidation` from inside a fan-out
  that opened nothing. Under the margin basis the same number is always inside,
  so the basis is read rather than assumed (`protection.net_reachable`).

- **The policy is recorded per trade, not just per bot.** Same reason
  `sltp_basis` is: a bot's policy can change tomorrow, and a trade log read
  against today's setting would call a position unprotected when it was not.

- **The new failure this introduces, and where it is caught.** A protected bot
  with no exit logic is merely inefficient — its stop or its target ends the
  trade eventually. A *strategy-managed* bot with no exit logic opens a
  position that nothing will ever close. `protection_gap` therefore swaps its
  question with the policy: a strategy-managed script that never calls
  `strategy.close`, `strategy.close_all` or `strategy.exit` is refused at the
  start button, to somebody who can fix it.

### The webhook — `BUY` · `SELL` · `EXIT_BUY` · `EXIT_SELL`

`apps/signals/` is the second signal source. **It is not a second order path**,
and that is its whole design: a delivery is parsed into a `StrategyIntent` —
the same object a Pine bar produces — and goes through the same
`translate.plan`, the same `RiskGate`, the same `translate.dispatch`, the same
`route_*`, the same fan-out, reconciliation and history. Below `plan()` nothing
can tell the two apart.

- **A source is bound to exactly one bot**, and that binding is what makes an
  unauthenticated endpoint safe to have at all. The bot owns the pair, the
  market, the leverage, the exit policy, the risk gate, the journal, the
  one-open-trade rule and the stop button. A payload that names `qty`,
  `leverage`, `price` or an account is **refused by name**, not ignored — a
  silently dropped `qty` is a strategy author who believes sizing is theirs.
  The worst a leaked secret can do is trade the pair the admin already chose,
  at the size §5 already fixed.
- **Four checks replace the session** this endpoint cannot have: the token in
  the path says who, an HMAC-SHA256 over the raw body says it was really them,
  a timestamp inside the signed material says it is not a replay, and the
  `UNIQUE (source, signal_id)` constraint says it is not a duplicate. An alert
  system that retries gets a `200 duplicate` rather than a 4xx, because a 4xx
  is what makes it retry the retry.
- **`EXIT_BUY` while short is a no-op, not a flatten.** The verb names the side
  it acts on, and a stale duplicate is exactly how that arrives.
- **A signal is never queued.** A stopped bot refuses it: by the time the bot
  is restarted, the market the signal described is gone.
- **The halt stops a webhook bot too** (Q22). It has no evaluation task, so
  `supervisor.stop_all` was changed to read `Bot.state` rather than the task
  map — otherwise the §7 halt would have sailed straight past the one kind of
  bot that can still be told to open a position by something this process does
  not control. `stop_all_sync` was already database-first for the same reason.
- **`/api/signals/hooks/` is exempt from the panel allowlist**, for a different
  reason from `stop-all`'s: the allowlist bounds where the admin's *session*
  may be used from, and a webhook carries no session — the caller is a host
  this platform has never seen, which is precisely the address the allowlist
  refuses. It keeps its own per-source allowlist, plus a signature the panel
  allowlist cannot offer. It is exempt from the write rate limiter too: one
  sender posts for every account at once, and a rate-limited exit is a position
  nobody closed. Volume is bounded where it should be — by Q25's trade-rate
  auto-stop, which counts trades and stops the bot rather than silently
  discarding a request.
- **Every delivery is recorded, the refused ones included.** An endpoint that
  logs only what it accepted cannot tell the operator that somebody has been
  posting to it for a week. The caller gets `invalid signature` and a 404 that
  does not distinguish unknown from disabled; the operator gets the real code.

**Amendment (2026-09-13): the panel was answering for the server.** Reported
from live use immediately after the above shipped — a bot whose script manages
its own exits was still refused at Go live, with *"Every order this platform
sends carries both a stop loss and a take profit… Set SL % and TP % on the bot,
then go live."* That sentence was a hardcoded i18n string, `bots.unprotectedHere`,
written before Q37. Both bot pages caught the `unprotected` code and threw the
server's `detail` away, so the message that named the second option — the one
this whole decision added — was computed, sent, and never displayed.

The refusal itself was correct: the bot was still on `protected`, which is the
default and should be. What was wrong is that the panel made a correct refusal
look like a dead end.

- **The panel renders the server's own words now.** It knows which half is
  missing and which of the two questions it was asking; the page knows neither.
  The two stale strings are deleted rather than left resolving, because a
  sentence that still renders is one the next edit reaches for.
- **The refusal carries `can_switch`**, from `supervisor.can_self_exit` — does
  this script actually call `strategy.close` / `close_all` / `exit`? When it
  does, the detail page offers *"Let the strategy close its own trades, and
  start"*, which saves `exit_policy` through the ordinary bot endpoint and
  retries the start. When it does not, nothing is offered: swapping one refusal
  for a bot that opens a position nothing ever closes is the failure the
  strategy-managed gate exists to catch.
- **The switch is never made for the operator.** Flipping a policy on their
  behalf would be the platform deciding how partner capital is protected. It is
  one click, in front of them, recorded on the bot.
- **The create-bot form can set the policy up front**, which it could not — so
  every new bot was born `protected` and the only way to change it was a dialog
  on another page.

---

## Q38. A bot held a position the backtest would have closed ✅ One warm-up, and an exit of our own

Reported from live use on 2026-09-17, in the admin's words: *"the bot entered a
trade, but the trade was not closed and I do not know why."* Nothing had
errored. The run was healthy, every bar was recorded, the risk gate had not
fired, and the position sat open for thirty-three bars until the §7 halt was
pressed.

**What it actually was.** The supervisor and the backtest were warming the same
script on different amounts of history. The backtest used
`warmup_bars_needed(longest_lookback(result))` — three times the longest period
any `ta.*` call is made with. The supervisor used `max(20, ta_call_sites * 10)`
— the *count* of `ta.*` call sites, times ten. For the admin's strategy, whose
deepest indicator is `ta.atr(200)`, that is **600 bars against 300**. An `rma`
seeded three hundred bars ago is not the same number as one seeded six hundred
bars ago, so the live bot was evaluating a strategy that had never been
backtested. Replayed over the venue's own ZEC perpetual bars, the two disagree
on **131 of 200 consecutive bars**: the converged run scales 30% off at TP1 and
the unconverged one never does, and the reversal that should have closed the
position fires on a different bar or not at all.

- **There is now one function**, `apps/bots/feed.strategy_warmup`, and both
  drivers call it and nothing else. `tests/test_bot_warmup_parity.py` asserts
  that by reading the two call sites, so a future divergence fails a test
  rather than a book.
- **It reads the bot's configured inputs too.** A period the operator raised —
  `McGinley Length` from 65 to 400 — appears in no literal anywhere in the
  source, so a warm-up derived from the AST alone would converge nothing and
  leave no sign of it.
- **Every bar the bot's own feed sees is archived** (`BarFeed._archive`). It was
  the one path in the platform that read bars and threw them away, which left
  holes in the archive exactly where a bot had been running — a panel nobody has
  open is not archiving either. The gap that made this diagnosis harder was
  fourteen hours wide.

**And the exit the platform takes itself.** The second half of the report was
that a stop or a target may not fire — so the platform must be able to raise its
own exit rather than trust what it sent to a venue. It cannot know: there is no
callback saying "your stop is gone", and an order that was rejected, dropped,
cancelled or lost with a re-read leg looks exactly like one quietly waiting.

`apps/bots/exitguard.py` watches the level from this side. On every confirmed
bar, before the script is asked anything, the held trade's own stop and target
are resolved from the percentages recorded *with that trade* and compared
against the bar's range; a level that was reached while the position is still
open becomes an ordinary `CLOSE` on the one order path, reaching every
connected account exactly as any other close does.

- **It is the backtest's rule, not a second one.** `_check_exits` already closes
  a simulated position on the bar whose range reaches its level, stop first when
  one bar touches both. The guard makes the same comparison through the same
  `sltp.resolve`, so switching it on moves live *towards* the report.
- **It cannot invent a level.** Everything comes off the `Trade` row — side,
  admin entry price, `sl_pct`/`tp_pct`, `safety_net_pct`, leverage and the Q5a
  basis that was in force. A strategy-managed trade with nothing recorded gets
  nothing enforced, and is still reported as unprotected rather than quietly
  given a stop nobody chose.
- **One verb, one direction: out.** It never opens, amends or reverses.
- `BOT_EXIT_GUARD` turns it off. On by default, because an unenforced stop is
  not a stop.

**The backtest, in the same report.** *"Two backtests with exactly the same
settings sometimes produce different results."* Three causes, none of them in
the replay — which has always been a pure function of its bars, and says so
through `intent_digest`:

1. the window's end came off the date picker as "today, 23:59", which is in the
   future for most of the day, so no archive could ever cover it and every run
   re-downloaded;
2. the download paged back from *now* rather than from the end of the window,
   spending its budget on this week before reaching a bar it would replay;
3. it stopped on a ninety-second wall clock, so a window reaching further back
   than the venue serves was re-walked every run and came back short by a
   different amount each time.

The window is now pulled back to the last closed bar and the report says so; the
walk starts at that end; and a venue's proved history floor is remembered
(`trading.SeriesFloor`) so a window reaching past it counts as covered instead
of being re-walked forever. `tests/test_backtest_determinism.py` is one test per
cause.

**Starting capital is a hundred dollars.** `BOT_BACKTEST_INITIAL_CAPITAL`, and a
field on the backtest form. TradingView defaults to a million and this platform
used to default to ten thousand; the accounts it actually fans out to are two
figures, and a return quoted off a notional account nobody holds is a percentage
of the wrong number. `apps/bots/config.platform_properties` is the one place the
first layer of `properties.resolve` is built, so the form and the report can no
longer show different starting capitals for the same run.

**And the bars a venue will not sell.** `manage.py import_candles` reads a
TradingView **Export chart data** CSV straight into the archive. Hyperliquid
serves the latest 5000 bars — 104 days at 30m — so 60 of the 86 trades in the
admin's TradingView year happened on bars nothing can fetch. They are not lost;
the chart still has them. The importer copies: no resampling, no gap filling, no
rounding to anybody's tick, and a bar off the interval's grid is refused rather
than stored beside the real one.

## Q39. The bot's chart ✅ A visual backtest of real history, on UK time

**Asked:** the Chart tab draws only what the running bot recorded, so a bot
started this morning has a chart that begins this morning. TradingView took
trades overnight and this platform did not — and the chart could not be used to
see where the two diverged, because it had no overnight to show. The Activity
tab reads empty. The price does not tick. The clock is wrong.

**Answered — five things, and the first is the shape of the other four.**

**1. The chart is a replay, not a log.** `apps/bots/chart.py` builds every page
by running `backtest.run` over the venue's own bars for that window, with the
bot's leverage, inputs and property overrides. The arrows are where this
strategy *would* have entered and exited, at the fill model's own price — the
same model the Strategy Tester report uses, because a second one would be a
second opinion about where a trade happened. It draws whether or not the bot
was running then, which is the whole point: "would this have traded last night"
is a question about the strategy, not about the platform's uptime.

`BotBar` is no longer read by the chart at all. It was the honest source while
the question was "what did the bot see", and the wrong one for "what does this
strategy do" — and being the only source is what made the tab useless on a bot
that had just been started.

**2. What was really routed is drawn separately, and counted.** `BotAction`
rows inside the window become their own ring marks, across **every** run rather
than the latest one, and `summary.unrouted` is replayed entries with no action
of any kind within a bar of them **while the bot was switched on**. Both halves
of that matter: the bot cannot be blamed for a trade on a bar it was off for, and
a paper bot's decisions are `shadow` rows which route nothing on purpose, so
excluding those would report every correct paper decision as a fault. An entry
with no ring beside it inside a run's own span is the execution discrepancy, and
leaving it to be spotted by eye across a hundred marks is leaving it unfound.

**3. Dragging back fetches history.** `before=<oldest bar on screen>` returns
the page before it. Each page was originally replayed on its own, with warm-up
bars ahead of the window so its indicators were converged — **amended by Q40**,
which found that converging the indicators is not enough and the page has to be
a slice of one replay instead. The scrollback ends on `note: "no_history"` —
now the oldest bar that replay covers — rather than on an error, because the
end of the history is not a fault.

**4. The price ticks, from Hyperliquid.** The bars and the stream are the pinned
venue's (`MARKET_DATA_PIN`, Hyperliquid by default), and the payload names it so
a chart nobody can check against anything is not on offer. The panel takes the
engine's pushed frames through `live.onBar` rather than through the market
store, which belongs to the admin's own trading chart: a bot page must not move
the symbol that chart is on to get its own ticks.

**5. One clock, and it is London's.** `frontend/utils/clock.ts`. Every
timestamp in the panel — both charts' axes and crosshairs, the trade log, the
journal, the activity list — renders in `Europe/London`, the zone the admin's
TradingView is set to. Not the browser's: two screens disagreeing about when a
trade happened is the one thing a trade log exists to settle. Nothing is
shifted. Lightweight Charts has no timezone and the usual workaround is to move
every value by the offset, which leaves the chart holding numbers that are not
the instants they claim to be; the *formatters* are replaced instead, so every
timestamp in the chart stays the epoch second the server sent. BST is handled by
`Intl` with the IANA zone rather than a `+1` constant.

**And the Activity tab.** It was empty because it read the newest `BotRun` only,
so a restart emptied it. It now reads across `run__bot`, the journal falls back
through earlier runs when the newest has evaluated nothing yet, and the list is
its own component (`components/bots/BotActivity.vue`) shown both in its own tab
and beside the chart — the mark on the candle and the accounts a routed order
reached are one glance apart rather than one tab apart.

**And `when =`, in passing.** The validator now refuses an order argument it
does not know by name — silence is the one answer that cannot be told apart from
"honoured" — which caught that `strategy.entry/close/close_all/exit(when = …)`
was neither. TradingView dropped `when` in v6 in favour of an `if`; this engine
reads v5 too, and v5 scripts use it. It is accepted and **gated on** at the top
of `runtime._call_strategy`, because accepting it and ignoring it would turn a
conditional exit into one that fires on every bar.

`tests/test_bot_chart.py`.


## Q40. The chart did not look like TradingView ✅ One replay, sliced — and a condition is not a price

**Asked:** the admin put the panel's chart beside the same script's TradingView
chart, on the same pair, the same 30m and the same week, and they did not look
like the same thing. Both are a replay of the McGinley T3 Flow Campaign on the
ZEC perpetual; `tests/test_tradingview_parity_perp.py` proves the *engine*
matches TradingView trade for trade, to the lot and to the cent. So the
difference was above the engine, in what the chart tab did with it — and it was
three separate faults with one appearance.

**1. A condition was being drawn on the price scale.** The script ends with four
`plotshape` calls — `Primary Long`, `Primary Short`, `Long Follow-up`,
`Short Follow-up` — whose series are conditions, not prices. The runtime
recorded each as one number per bar on `intent.plots`, and `chart._series_from`
drew everything in `plots` as a line: `float(False)` is a perfectly valid `0.0`,
so four flat lines ran along zero for the whole page, the price scale stretched
to include them, and a 1,500-dollar instrument was rendered as a two-pixel
ribbon at the top of the chart. It is the first thing the eye sees and it has
nothing to do with trading.

`plots` cannot fix this from the inside: one number per bar is all it holds, and
0 and 1 are as legitimate there as 1,548.50. So the call site now rides out as
what it is. `apps/pine/intent.py` gains `ShapeMark` — title, style, location,
text — and `intent.shapes` carries one per `plotshape`/`plotchar` **on the bars
where it fired**, which the chart draws as marks where TradingView draws labels.
`plots` is unchanged, so the journal still shows the boolean per bar; the chart
skips booleans outright, belt and braces.

**2. Four arrows under one candle for one entry.** A scale-out is several rows
of a List of Trades sharing one entry — TradingView's own export has `Long TP1`,
`Long TP2`, `Long TP3` and `Long Exit` all opened on 2026-08-17 15:30 at
513.9102 — and `_trade_markers` drew an entry per row. Stacked under one bar
that reads as four entries the strategy never made, beside a TradingView chart
drawing one. The marks are now **per campaign**: one entry, and an exit per row
labelled with the script's own `comment=`, which is TradingView's Signal column.
"3 Exit" became "Long TP2", so a mark here and a row there can be compared by
name instead of by counting arrows. `summary.unrouted` counts campaigns too — a
long that scaled out three times is one decision the bot took or did not, and
counting its rows reported one missed entry as four.

**3. Every page was its own backtest, and started flat.** This is the one that
changes numbers rather than pictures. Warm-up converges indicators and does not
trade (Q38), so a page-sized replay begins with **no position** on the page's
left edge. Half way through a campaign that is a strategy TradingView holds long
and this replay does not: it opens one of its own on the next signal, sizes it
as a percentage of the untouched starting capital rather than of the equity ten
trades of compounding produced, and every figure after that belongs to a run
nobody is looking at. Measured on the fixture, the same short entered on the same
bar at the same price in both — and carried **27.1038** contracts on the page
against **44.4230** in the continuous run. Worse, two pages disagreed with each
other: a bar in the middle of one page and near the left edge of the next had
two different sets of marks, so dragging the chart moved the history.

There is now **one replay per bot**, from a fixed origin
(`BOT_CHART_REPLAY_BARS`, 4,000 bars) to the newest closed bar, and a page is a
slice of it. Paging back re-slices rather than re-replays, so an older page
costs a cache read; the replay is keyed on the version, the inputs, the
properties and the last bar, so a new bar or an edited input is a new key rather
than a stale chart. A page carries every trade with **either** end inside it,
because an exit whose entry is off the left edge is the commonest thing on a
chart and dropping it leaves the page showing an exit from nothing.

**What this does not fix, and is not a fault.** The live bot still starts flat
when it starts. A bot switched on mid-trend opens a campaign TradingView is
already in, and its first trade is its own — recorded in
`tests/fixtures/pine/tradingview/mcg_t3_flow_perp/README.md` since the parity
fixture had to be started on a reversal for exactly this reason. The chart now
shows that honestly rather than adding a second, invented version of it: the
replay's arrows are the strategy's, the ring marks are the bot's, and
`summary.unrouted` is the distance between them.

`tests/test_bot_chart.py`, `tests/test_pine_runtime.py`.

## Q41. TradingView and the bot disagreed ✅ A control tab, on the one order path

**Asked:** the admin watches the same strategy on TradingView and on this
platform, and the two can come apart. The bot was stopped when the signal
fired. The feed was repairing a gap. A bar arrived late, or the script's
condition landed one tick the other side. Whatever the cause, the chart says
long and the platform is flat — and waiting for the *next* signal means sitting
out the trade the strategy is already in. The ask: a section of the bot
dashboard to do the missing thing by hand, with enough on the screen to decide
whether to, and **the bot still running the strategy afterwards** — still
waiting for, and correctly processing, the next exit signal.

**Answered:** a ninth tab, `Control`, and two rules underneath it.

**There is no second order path.** `apps/bots/translate.py` opens with that
rule and `apps/signals/service.py` repeats it; `apps/bots/intervene.py` is the
third caller and not an exception. A press becomes a `StrategyIntent` — the
same object a Pine bar produces — and goes through the same `translate.plan`,
the same `RiskGate`, the same `translate.dispatch`, the same `route_*`, the
same fan-out, the same reconciliation, the same history. Everything below
`plan()` cannot tell a press from a bar. So an override of the *strategy* is
not an override of the platform: the §7 halt still refuses an entry, sizing is
still §5, an account that has not opted into bot trading is still not asked,
and a manual entry carries the bot's own SL/TP percentages rather than a second
pair typed into a dialog.

The consequence that answers the second half of the ask is free: the trade is
stamped with the run (`translate._link_trade`), so `read_held` finds it,
`sync_position` tells the runtime about it before the next bar, and the
script's own exit — a `strategy.close`, a reversal, a level it computed —
closes what the operator opened, exactly as if the bot had opened it. Nothing
teaches the strategy anything. It is told what is held, which is what it is
told on every other bar.

**A manual exit is not an invitation to re-enter.** This is the hard half, and
the naive reading — "ignore the next entry" — is wrong in both directions. A
strategy whose entry condition is a *state* (`emaFast > emaSlow`) calls
`strategy.entry` on every bar the state holds, so ignoring one bar re-enters on
the next; a strategy that signals on a *crossing* asks once and may not ask
again for days, so ignoring its next ask would skip a trade the operator
wanted. What both have in common is the transition. The entry the operator
overrode is the one **still being asked for**; the next valid one is the ask
that arrives after the script has stopped asking. Two fields on `BotRun`
(`manual_flat_side`, `manual_flat_bar`) hold that as a state machine — HOLDING
while the script keeps asking, ARMED once it goes quiet, released and retired
on the next ask — with no timer and nothing re-derived from the script's
source. `intervene.decide` is pure and the panel says which of the two states a
quiet bot is in, because an operator who closed by hand and sees nothing reopen
deserves to know whether that is the strategy or the guard.

**The evidence, in one payload.** `apps/bots/desk.py` answers the tab's one
question — does what the platform holds match what the chart says it should? —
with the strategy's last bars and whether each was an entry *signal* or a
position persisting, the held trade marked to market through the positions
panel's own `mark_to_market`, equity and free balance **over the accounts this
bot can actually reach**, the public mark, the recent routed actions, and the
divergence between the first two named as a code rather than left for the
reader to spot. It derives and never decides; the browser recomputes nothing.
`unknown` is its own answer and not a quiet `aligned`: a bot with no evaluated
bars has said nothing to compare against.

**Two faults found on the way, both of the same shape — an answer that was
wrong rather than absent.**

`supervisor.stop` sets `dry_run` on every bot it stops, the Q22 halt and the
Q25 auto-stops included. So a live bot that stopped itself at 03:00 while
holding read as *paper* from this door: its close was recorded as a
would-have-been, routed nowhere, and answered `ok`. The panel would have said
flat while the venue still held the position, and the operator would have found
out from the balance. Paper is now a property of the **position**, not of the
flag — a trade that is there was really sent, so a close of one really goes
out, whatever the flag says now.

And a halted platform answered an entry with `bot_not_running`, because Q22 had
already stopped the bot. That is the symptom, and acting on it means pressing
Start, which the halt refuses as well. The halt is checked first now, in
`intervene.act` and in `desk._can` in the same order, so the button and the
press give the same reason.

`backend/tests/test_bot_manual_control.py`.

---

## Q42. Manual and bot trading at the same time ✅ One hand per account, one bot per account

**The question.** The admin wanted each account handled *either* by hand *or*
by a bot — one bot per account — and both kinds of trading running at once:
while a bot trades its accounts, the manual ticket still trades the rest.

**What stood in the way.** Two independent switches per account
(`manual_trading_enabled`, `bot_trading_enabled`) let an account take both
hands, and every running bot fanned out to every bot-enabled account, so only
one bot could run (`start` stopped the others, `resume_all` elected one). The
manual ticket was then refused outright while any bot held any position
(`bot_holds_position`), whatever the account. And the reconciliation sweeps —
`reconcile_open_trade` and `possync` — each looked at only the newest open
trade.

**The answer.**

- `ConnectedAccount.bot` replaces both switches: null is manual, otherwise the
  one bot that drives it. A bot may drive several accounts. Migration 0009
  hands bot-enabled accounts to the bot that was running (at most one existed)
  and pauses accounts that had opted out of both hands, rather than quietly
  opening them to the ticket.
- `eligible_accounts(source="bot", bot_id=…)` / `source="manual"` select the
  two disjoint books. A bot entry that does not name its bot is a `ValueError`.
- Several bots run at once; `resume_all` brings every one back.
- The manual ticket's bot check is gone — it cannot reach a bot's book.
- `reconcile_open_trade` settles every open trade; `possync` checks every open
  trade's legs and adopts a found position only into a trade whose owner (bot
  or manual) matches the account's, and never an account already in another
  open trade.
- `/positions/` draws the newest *manual* trade and counts bot trades
  separately (`bot_open_trades`); each bot's position is on its own card.
- The risk gate's account cap, drawdown and notional are measured over the
  bot's own accounts — the cap had been counting *manual*-eligible accounts.
- **Reassigning an account that holds a position** (admin: "close that
  specific account by asking on a modal"): 409 `account_has_position`, a modal,
  then `close_position: true` closes that account's leg only and reassigns
  once the venue confirms it flat. `_persist_close` now ends a trade only when
  every leg is flat, so a one-account close leaves the rest running.
- `GET /bots/bots/<id>/performance/` — realised curve over every run, plus the
  open position marked to market — feeds the dashboard's bot cards. A read
  surface: hidden accounts are dropped before summing.

**The panel** (admin: fewer tabs, everything at a glance, bot logs in the log
section, bots below Dashboard and above Chart, seamless install, mobile): bots
on the dashboard with running ones shown automatically; the bot page reduced to
Overview / Settings / Strategy; the journal and routed-order activity moved to
`/logs` under a Bots tag; an install prompt for the PWA.

`backend/tests/test_services.py`, `test_accounts_api.py`, `test_account_access.py`,
`test_bot_api.py`, `test_bot_stop_all.py`.

## Q43. Hyperliquid's full market list, HIP-3 dexes included ✅ Resolved names, per-dex reads, isolated margin

**The question.** The admin asked for 300 Hyperliquid markets in the market
list, under their exact names, tradeable through the existing order path.
About half are HIP-3 **builder-dex** perps (`xyz:XYZ100`, `xyz:GOLD`,
`para:UNITREE`), and six are the case-sensitive 1000x perps (`kPEPE`,
`kSHIB`, `kBONK`, `kLUNC`, `kNEIRO`, `kFLOKI`).

**What stood in the way.** CLAUDE.md said *do not modify the Hyperliquid
adapter*, and trading these needs it: a builder dex is its own clearinghouse,
with its own asset ids (100000 + dex index × 10000 + position), balance,
positions, mids and open orders. And the adapter upper-cased every coin, so an
order on `KPEPEUSDC` went out as `KPEPE` — a coin the exchange does not list.
The chart side already resolved `kSHIB`; the order side never had.

**The answer** (admin, 2026-11-26):

- **The adapter may change, scoped:** coin names, asset ids and per-dex reads.
  Signing, the Q11 permission report and credential expiry are untouched.
- **Sizing reads that dex's own balance.** In standard account mode the main
  dex's USDC cannot fund an `xyz:` order. An account with nothing on the dex
  sizes to zero and is skipped by §5 with the usual notice. The platform never
  moves funds between dexes.
- **Builder-dex leverage is always isolated.** Many HIP-3 assets refuse cross,
  and one mode for all of them keeps §4's "identical on every account" true.
  Main-dex perps stay cross, as before.

**Where it lives.**

- `apps/exchanges/hyperliquid_markets.py` — the list, `(coin, label)` in the
  admin's order. `BUILDER_DEXES` is derived from it, so a market on a new dex
  is one row. The platform symbol is the coin upper-cased plus `USDC`
  (`XYZ:XYZ100USDC`), the canonical form every other pair has.
- `hyperliquid.py` — `_coin` resolves the venue's spelling from every dex's
  universe (`KPEPEUSDC` and `1000PEPEUSDT` → `kPEPE`); per-dex `user_state`,
  `all_mids` and `frontend_open_orders`; `update_leverage(..., is_cross=False)`
  on builder dexes; `get_trading_balance(symbol)`. The SDK `Info` is built
  with the builder dexes named and shared with `Exchange`; if a builder dex
  cannot be read, the main dex still trades.
- `ExchangeAdapter.get_trading_balance(symbol)` — the balance sizing reads,
  defaulting to `get_balance()`; `executor._open_one` calls it. The other
  seven adapters are unchanged.
- `public_sources.HyperliquidPublicSource` — names, quotes and listings across
  every dex, with a builder dex's outage dropping only its own markets.
- `trading/order_views._SYMBOL` and the panel's watchlist accept an optional
  `DEX:` prefix; `streamhub.room_key` swaps the colon, which a Channels group
  name may not carry.
- `/trading/market/symbols/` returns `display` (`xyz:XYZ100/USDC`) and `name`
  for the listed markets and puts them first, in the admin's order. The panel's
  two pickers now share `useSymbolSearch` and `UiSymbolOption`, and match a
  query against the name too ("nasdaq" finds `xyz:XYZ100`).

**Not proven.** As with every adapter here, this is checked against mocked
transports only. Run an `xyz:` market on testnet before real capital: the
asset-id offset comes from the SDK's reading of `perpDexs`, and accounts in
unified or portfolio-margin mode report per-dex balances the docs call "not
meaningful".

`backend/tests/test_hyperliquid_markets.py`, `test_adapters.py` (`_DexSdk`),
`test_marketdata.py`, `test_streamhub.py`.
