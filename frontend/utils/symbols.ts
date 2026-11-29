/**
 * `nvda/usdc`, `NVDA USDC`, `btc-usdt` -> `NVDAUSDC`, `BTCUSDT`.
 *
 * No venue symbol carries a separator, and the symbol becomes the engine's
 * live-room name, where one is illegal. Completing a pair to the market it
 * names (`NVDAUSDC` -> `XYZ:NVDAUSDC`) is the server's job: the candles
 * response carries the canonical name and the market store adopts it.
 */
export function cleanSymbol(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s/_-]+/g, '')
}
