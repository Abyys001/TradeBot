/**
 * Exchange slugs → the name shown to the admin.
 *
 * The wire carries slugs everywhere — the feed badge, the pong's `exchange`,
 * the accounts list — and a bare "hyperliquid" next to a price is a different
 * promise from "Hyperliquid". Keep the pretty name here so every surface reads
 * the same, and fall back to the slug rather than a guess when the backend
 * adds an exchange this map has not caught up with.
 */
const EXCHANGE_LABELS: Record<string, string> = {
  hyperliquid: 'Hyperliquid',
  bybit: 'Bybit',
  binance: 'Binance',
  okx: 'OKX',
  gateio: 'Gate.io',
  kucoin: 'KuCoin',
  toobit: 'Toobit',
  lbank: 'LBank',
  paper: 'Paper (demo)',
}

export function exchangeLabel(slug: string): string {
  if (!slug) return ''
  return EXCHANGE_LABELS[slug] ?? slug
}

/**
 * Split a canonical pair into base and quote for display.
 *
 * The venues this panel quotes settle in USDC (Hyperliquid perps) or USDT, so
 * the quote is read off the symbol rather than assumed — hardcoding "/USDT"
 * once rendered `BTCUSDC/USDT` in the watchlist.
 */
export function splitSymbol(symbol: string): { base: string; quote: string } {
  const quote = ['USDC', 'USDT', 'USD'].find((q) => symbol.endsWith(q)) ?? ''
  const base = symbol.slice(0, symbol.length - quote.length)
  // A Hyperliquid HIP-3 dex prefix is always lower case on the venue
  // (`xyz:XYZ100`), so it is restored here even before the catalogue, which
  // carries the exact spelling, has answered (Q43).
  const colon = base.indexOf(':')
  return { base: colon > 0 ? base.slice(0, colon).toLowerCase() + base.slice(colon) : base, quote }
}

/**
 * A pair as its venue writes it, from the catalogue's `display` when there is
 * one (`kPEPE/USDC`, `xyz:XYZ100/USDC`), else split from the platform symbol.
 */
export function pairParts(
  symbol: string,
  display?: string,
): { base: string; quote: string } {
  if (display) {
    const slash = display.lastIndexOf('/')
    if (slash > 0) return { base: display.slice(0, slash), quote: display.slice(slash + 1) }
  }
  return splitSymbol(symbol)
}
