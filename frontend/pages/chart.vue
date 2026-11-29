<script setup lang="ts">
/**
 * The trading screen (spec §3) — chart, order ticket, positions.
 *
 * SL/TP is editable from three surfaces — ticket, chart, position bar — and all
 * three write to the same order store, so one edit produces one fan-out no
 * matter where it came from. A limit order's entry line is draggable too, which
 * makes the chart a fourth *input* rather than only a picture.
 *
 * Everything on this page marks against one price (stores/market.ts), which is
 * what makes a live PnL possible. That price is always an exchange's: when none
 * is reachable the page says the feed is down and draws nothing, rather than
 * filling the gap with a series nobody quoted.
 *
 * Layout is genuinely different per size rather than a shrunk desktop:
 *
 *   lg+      chart + position bar + per-account detail, ticket in a side rail
 *   md       chart full width on top; ticket and routing list side by side
 *            beneath it. A tablet has the width for both panes at once, so the
 *            pane switcher would be hiding half a screen of nothing.
 *   phone    one pane at a time, switched by a tab strip — three columns on a
 *            390px screen leaves the chart 90px wide, which is not a chart
 */
const { t } = useI18n()
const order = useOrderStore()
const trading = useTradingStore()
const positions = usePositionsStore()
const { pushAmend } = useSltpAmend()
const market = useMarketStore()
const ui = useUiStore()
const { isDark } = useTheme()

// `/terminal` was this page's old address; keep it working rather than 404 on
// a link someone bookmarked.
definePageMeta({ alias: ['/terminal'] })

useHead({ title: t('nav.chart') })

const chartEl = ref<HTMLElement | null>(null)
let chart: ChartAdapter | null = null

/** Which detail panel sits under the chart on a wide screen. */
const detail = ref<'positions' | 'fanout' | 'history'>('positions')

const paneOptions = computed(() => [
  { value: 'chart', label: t('terminal.pane.chart') },
  { value: 'ticket', label: t('terminal.pane.ticket') },
  { value: 'accounts', label: t('terminal.pane.accounts') },
])

// Spec §8's trade log sits beside the open position rather than only on its own
// page: "what did the last entry on this pair do" is asked while sizing the
// next one, and answering it elsewhere costs the chart.
const detailOptions = computed(() => [
  { value: 'positions', label: t('terminal.detail.positions') },
  { value: 'fanout', label: t('terminal.detail.fanout') },
  { value: 'history', label: t('terminal.detail.history') },
])

/**
 * The price every line on the chart hangs off.
 *
 *   open position → the fill it actually got
 *   limit order   → the limit price, which is the thing being dragged
 *   market order  → the live mark
 */
const anchor = computed(() => {
  const open = positions.trade?.admin_entry_price
  if (open) return Number(open)
  if (order.orderType === 'limit' && order.limitPrice) return Number(order.limitPrice)
  return market.mark
})

/** A limit order's entry is an input; a filled position's entry is a record. */
const entryDraggable = computed(
  () => !positions.hasPosition && order.orderType === 'limit',
)

/**
 * Every entry and exit on the instrument currently on screen.
 *
 * One name per *exchange*, not per account: two accounts on Bybit filled at the
 * same moment on the same venue, and "Bybit, Bybit" says nothing the one name
 * does not. The adapter dedupes, so listing an exchange twice is harmless — it
 * is just noise this never generates.
 *
 * Failed legs are not marked. A leg that never filled has no moment of entry to
 * point at, and inventing one on the price would be a lie about what happened;
 * the notification centre is where a failure is answered.
 *
 * A bot's own trades go through this exact same marker mechanism as a manual
 * one (bots.md §7) — the only difference is the label: a bot's name leads its
 * group instead of "you", because the platform's own action is what "we"
 * entered whether the click came from the ticket or from a running strategy.
 */
const tradeMarkers = computed<TradeMarker[]>(() => {
  const seconds = (iso: string | null) => {
    if (!iso) return null
    const ms = new Date(iso).getTime()
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
  }
  const you = t('terminal.marker.you')
  const out: TradeMarker[] = []

  for (const trade of trading.trades) {
    if (trade.symbol !== market.symbol || trade.market !== market.market) continue
    const side = trade.side === 'short' ? 'short' : 'long'
    const label = trade.bot_name ? t('terminal.marker.bot', { name: trade.bot_name }) : you

    // The platform's own action — the one thing on the chart that is "when
    // *we* entered" rather than when some exchange got there. Same mechanism
    // whether the order came from the ticket or from a bot's own signal.
    const opened = seconds(trade.opened_at)
    if (opened !== null) out.push({ time: opened, kind: 'entry', side, label, admin: true })
    const closed = seconds(trade.closed_at)
    if (closed !== null) out.push({ time: closed, kind: 'exit', side, label, admin: true })

    for (const leg of trade.legs) {
      if (!leg.ok) continue
      const label = exchangeLabel(leg.exchange)
      const legIn = seconds(leg.opened_at)
      if (legIn !== null) out.push({ time: legIn, kind: 'entry', side, label, admin: false })
      const legOut = seconds(leg.closed_at)
      if (legOut !== null) out.push({ time: legOut, kind: 'exit', side, label, admin: false })
    }
  }
  return out
})

async function mountChart() {
  if (!chartEl.value || chart) return
  chart = useChartAdapter()
  await chart.mount(chartEl.value)
  chart.setEntryDraggable(entryDraggable.value)
  paintSeries()
  chart.setTradeMarkers(tradeMarkers.value)
  painted.value = market.seriesKey

  // Scrolling back off the left edge pages into the stored archive. The store
  // decides whether there is anything left to fetch; the chart only says the
  // admin has arrived. Awaited so the adapter knows when the page settled and
  // can let the next one through.
  chart.onNeedOlder(() => market.loadOlder())

  // Surface 2 of 3: dragging the lines on the chart.
  chart.onSLTPDrag(async (kind, price) => {
    if (kind === 'entry') {
      // Dragging the limit line *is* how the limit price is set. Round to the
      // same two decimals the ticket shows so the two never disagree by 1e-9.
      order.limitPrice = Math.round(price * 100) / 100
      syncPosition()
      syncChartLines()
      return
    }
    if (kind === 'sl') order.setSLFromPrice(price)
    else order.setTPFromPrice(price)
    // A drag on an open trade is a mid-trade amendment (spec §4). The push is
    // serialised in `useSltpAmend` — a run of quick drags must not put two
    // fan-outs in the air, where the older one can land last.
    await pushAmend()
  })

  syncChartLines()
}

function paintSeries() {
  if (!chart || !market.candles.length) return
  chart.setCandles(market.candles.map((c) => ({ ...c, time: c.time as never })))
}

onMounted(async () => {
  await Promise.all([trading.ensureTrades(), trading.loadPolicy(), market.start()])
  positions.start()
  // A reload mid-position must not land on an empty ticket.
  if (trading.openTrade) order.hydrateFromTrade(trading.openTrade)
  // The ticket and the chart must never disagree about the instrument.
  // On first load the market restores from cookie; the order follows it.
  if (order.symbol !== market.symbol) order.symbol = market.symbol
  await mountChart()
})

onBeforeUnmount(() => {
  market.stop()
  positions.stop()
  chart?.destroy()
  chart = null
})

// On a phone the chart element only exists while its pane is showing, so it is
// mounted when that pane appears rather than once at page load.
watch(
  () => ui.chartPane,
  async (pane) => {
    if (pane !== 'chart') return
    await nextTick()
    await mountChart()
  },
)

watch(isDark, () => chart?.applyTheme())

// Fires on a symbol change (the list is filtered by instrument) and whenever a
// trade opens or closes. The adapter holds the set across a repaint, so this is
// the only place it needs pushing.
watch(tradeMarkers, (markers) => chart?.setTradeMarkers(markers))

watch(entryDraggable, (value) => {
  chart?.setEntryDraggable(value)
  syncPosition()
})

// The order always names the instrument on screen. The picker writes both, but
// a trade hydrated from the server can arrive with a different symbol.
watch(
  () => market.symbol,
  (symbol) => {
    order.symbol = symbol
  },
)

// A whole new series (symbol or timeframe changed) replaces the data outright;
// a tick only updates the last bar, which is why these are two watchers.
//
// The view is only ever snapped back when the *instrument* changed. The candle
// poll refreshes this same series every 15 seconds, and resetting on that
// yanked the chart back to the newest bar while the admin was scrolled back
// looking at a level — repeatedly, and with no way to stop it. Panning and
// zooming now belong to the admin; `resetView` is the button next to the chart.
const painted = ref('')
watch(
  () => market.revision,
  () => {
    paintSeries()
    if (market.seriesKey !== painted.value) {
      painted.value = market.seriesKey
      chart?.resetView()
    }
    syncPosition()
    syncChartLines()
  },
)

watch(
  () => market.lastCandle,
  (bar) => {
    if (bar) chart?.appendCandle({ ...bar, time: bar.time as never })
  },
  { deep: true },
)

watch(
  () => market.mark,
  () => {
    syncPosition()
    // While flat the SL/TP lines hang off the live price, so they move with it.
    if (!positions.hasPosition) syncChartLines()
  },
)

watch(
  () => [order.slPct, order.tpPct, order.leverage, order.side, order.basis, order.limitPrice],
  () => {
    syncPosition()
    syncChartLines()
  },
)

/** The open trade's real fill is the anchor; when flat, the live mark is. */
watch(
  () => positions.trade,
  () => {
    syncPosition()
    syncChartLines()
  },
)

function syncPosition() {
  const price = anchor.value
  if (price === null || chart?.isDragging) return
  order.entryPrice = price
  order.liquidationPrice =
    order.side === 'long' ? price * (1 - 1 / order.leverage) : price * (1 + 1 / order.leverage)

  // Entry is drawn in every state, including flat with a market order working.
  // It used to be hidden there on the grounds that the axis already shows the
  // live price, but spec §3 asks for entry, SL and TP *on the chart* — and the
  // admin reads the three together to judge a trade, so leaving one to the axis
  // made the picture incomplete. A fixed entry never competes for a grab:
  // `lineNear` only considers it while `entryDraggable` is true.
  chart?.showPosition({
    entry: price,
    liquidation: positions.hasPosition ? order.liquidationPrice : null,
    side: order.side,
  })
}

/** The admin's own "put it back" — the only thing that re-fits the view. */
function resetView() {
  chart?.resetView()
}

function syncChartLines() {
  // Repainting mid-drag would snap the held line back to the stored value.
  if (chart?.isDragging) return
  chart?.showSLTP(order.priceFor('sl'), order.priceFor('tp'))
}
</script>

<template>
  <div class="lg:h-[calc(100dvh-3.5rem)] lg:grid lg:grid-cols-[1fr_22rem] xl:grid-cols-[1fr_24rem]">
    <!-- Pane switcher: phones only. From md up every pane is on screen. -->
    <div class="md:hidden sticky top-14 z-20 bg-base/90 backdrop-blur border-b border-line p-2">
      <UiSegmented
        :model-value="ui.chartPane"
        :options="paneOptions"
        size="sm"
        @update:model-value="ui.showPane($event as any)"
      />
    </div>

    <!-- Chart column -->
    <section
      class="flex flex-col min-w-0 lg:h-full"
      :class="ui.chartPane === 'chart' ? '' : 'hidden md:flex'"
    >
      <TerminalSymbolBar />

      <div
        ref="chartEl"
        class="chart-surface flex-1 lg:min-h-0 touch-pan-y relative
               min-h-[min(20rem,58dvh)] sm:min-h-[min(24rem,62dvh)] md:min-h-[min(28rem,65dvh)]"
      >
        <!-- History is being fetched for a pair nothing has ever charted. The
             backend answers 202 while the download runs, so this is a promise
             of data to come — a dead feed is the 503 state below, and the two
             must not read the same. -->
        <div
          v-if="market.downloading && !market.candles.length"
          class="absolute inset-0 grid place-items-center p-6"
        >
          <div class="text-center max-w-xs">
            <UiIcon name="spinner" :size="22" class="animate-spin text-ink-muted" />
            <p class="mt-3 text-sm font-medium text-ink">{{ t('terminal.downloadingHistory') }}</p>
            <p v-if="market.historyPercent" class="mt-1 text-xs text-ink-muted">
              {{ market.historyPercent }}%
            </p>
            <p v-if="market.historyQueued" class="mt-1 text-xs text-ink-muted">
              {{ t('terminal.downloadQueued', { n: market.historyQueued }) }}
            </p>
          </div>
        </div>

        <div
          v-else-if="market.loading && !market.candles.length"
          class="absolute inset-0 grid place-items-center text-xs text-ink-muted"
        >
          {{ t('common.loading') }}
        </div>

        <!-- No exchange reachable and nothing real to draw. The panel says so
             instead of showing a chart, because the only alternative would be
             inventing prices. -->
        <div
          v-else-if="market.feedDown && !market.candles.length"
          class="absolute inset-0 grid place-items-center p-6"
        >
          <div class="text-center max-w-xs">
            <!-- 404 and 503 are different facts: the venue answered and does
                 not list this pair, or nothing answered at all. -->
            <template v-if="market.unlisted">
              <p class="text-sm font-medium text-signal">{{ t('terminal.unlistedTitle') }}</p>
              <p class="mt-1 text-xs text-ink-muted">
                {{ t('terminal.unlistedBody', { symbol: market.symbol }) }}
              </p>
            </template>
            <template v-else>
              <p class="text-sm font-medium text-signal">{{ t('terminal.feedDownTitle') }}</p>
              <p class="mt-1 text-xs text-ink-muted">{{ t('terminal.feedDownBody') }}</p>
            </template>
            <button class="btn btn-ghost mt-3 text-xs" @click="market.loadCandles()">
              {{ t('common.retry') }}
            </button>
          </div>
        </div>

        <!-- The pair's history is still downloading but stored bars already
             exist, so the chart is not blank — just incomplete. Says so in the
             corner rather than pretending the series is finished. -->
        <div
          v-if="market.downloading && market.candles.length"
          class="absolute top-12 end-3 z-10 flex items-center gap-1.5 rounded-md border border-line
                 bg-sunken/90 backdrop-blur px-2 py-1 text-[0.7rem] text-ink-muted"
        >
          <UiIcon name="spinner" :size="11" class="animate-spin" />
          <span>{{ t('terminal.downloadingHistory') }}</span>
        </div>

        <!-- Top-right corner: how long this candle has left, and the only
             control that moves the view. Everything else on this surface is
             the admin's own pan and zoom, which nothing else touches. -->
        <div class="absolute top-2 end-3 flex items-center gap-1.5 z-10">
          <TerminalCandleTimer />
          <button
            class="pointer-events-auto rounded-md border border-line bg-sunken/90 backdrop-blur
                   p-1.5 text-ink-muted hover:text-ink transition-colors"
            :title="t('terminal.resetView')"
            :aria-label="t('terminal.resetView')"
            @click="resetView"
          >
            <UiIcon name="fit" :size="14" />
          </button>
        </div>

        <!-- Says what can be grabbed. The lines carry a ⇕ for the same reason:
             a draggable control nobody knows is draggable is a static one. -->
        <p
          class="absolute bottom-2 start-3 text-[0.65rem] text-ink-faint pointer-events-none
                 hidden sm:block"
        >
          {{ entryDraggable ? t('terminal.dragHintLimit') : t('terminal.dragHint') }}
        </p>
      </div>

      <TerminalPositionBar />

      <!-- Detail under the chart. On a wide screen there is room for the
           per-account breakdown without hiding it behind a navigation. -->
      <div class="hidden md:flex flex-col border-t border-line lg:max-h-[15rem] min-h-0">
        <div class="px-3 py-2 shrink-0">
          <UiSegmented v-model="detail" :options="detailOptions" size="sm" :block="false" />
        </div>
        <div class="overflow-y-auto min-h-0">
          <TerminalPositionsTable v-if="detail === 'positions'" />
          <TerminalRecentTrades v-else-if="detail === 'history'" />
          <div v-else class="p-4">
            <TerminalFanOutSummary v-if="trading.lastResult" :result="trading.lastResult" />
            <UiEmpty v-else icon="bolt" :title="t('fanout.noneTitle')" :body="t('fanout.noneBody')" />
          </div>
        </div>
      </div>

      <!-- Phones get the per-account table under the bar, scrolled with the
           page — but only when there is a position; an empty-state card between
           the chart and the ticket on a 390px screen is pure noise. -->
      <div v-if="positions.hasPosition" class="md:hidden border-t border-line">
        <TerminalPositionsTable />
      </div>
    </section>

    <!-- Side rail on desktop; a pane on a phone. -->
    <aside
      class="border-t border-line lg:border-t-0 lg:border-s min-w-0
             md:grid md:grid-cols-2 lg:block lg:h-full lg:overflow-y-auto"
      :class="ui.chartPane === 'ticket' ? '' : 'hidden md:grid lg:block'"
    >
      <TerminalTicket />
      <div class="hidden md:block border-s border-line lg:border-s-0 lg:border-t">
        <TerminalAccountsPane />
      </div>
    </aside>

    <!-- The routing list gets the phone's third pane: "what else is going on"
         rather than part of the order itself. -->
    <section class="md:hidden" :class="ui.chartPane === 'accounts' ? '' : 'hidden'">
      <TerminalAccountsPane />
    </section>
  </div>
</template>
