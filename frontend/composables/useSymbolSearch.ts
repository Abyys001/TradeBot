import { PINNED_SYMBOLS } from '~/stores/market'

/** One row of a pair picker: what to send, and what to show. */
export interface SymbolOption {
  symbol: string
  base: string
  quote: string
  name?: string
}

/**
 * Enough for the admin's whole Hyperliquid list (Q43) with the busiest of the
 * rest behind it. Typing narrows it; a pair beyond it is still one search away.
 */
const MAX_ROWS = 400

/**
 * The pair list both pickers show — the terminal's and the bot form's.
 *
 * They used to keep a copy each, and the bot form downloaded its own catalogue
 * as well, so a fix to one (matching by name, the venue's spelling) never
 * reached the other. The order is the point and is the same in both: the pins
 * (code, always present, even before `/symbols/` answers), then the catalogue
 * in the order the server ranks it. A query matches the platform symbol, the
 * venue's spelling or the instrument's name, case-insensitively — "nasdaq"
 * finds `xyz:XYZ100`.
 */
export function useSymbolSearch(query: Ref<string>) {
  const market = useMarketStore()

  const option = (row: SymbolInfo): SymbolOption => ({
    symbol: row.symbol,
    ...pairParts(row.symbol, row.display),
    name: row.name,
  })

  const options = computed(() => {
    const needle = query.value.trim().toUpperCase()
    const hit = (row: SymbolOption) =>
      !needle ||
      row.symbol.includes(needle) ||
      row.base.toUpperCase().includes(needle) ||
      (row.name ?? '').toUpperCase().includes(needle)

    const pinned = PINNED_SYMBOLS.map((symbol) => {
      const known = market.symbolIndex.get(symbol)
      return known ? option(known) : { symbol, ...splitSymbol(symbol) }
    }).filter(hit)
    const rest = market.symbols
      .filter((row) => !PINNED_SYMBOLS.includes(row.symbol))
      .map(option)
      .filter(hit)
      .slice(0, MAX_ROWS)
    return { pinned, rest }
  })

  return { options, load: () => market.loadSymbols() }
}
