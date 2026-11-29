"""The Hyperliquid markets the panel lists, by the venue's own names (Q43).

Each row is ``(coin, label)``: the coin exactly as Hyperliquid spells it on the
wire — ``BTC``, ``kPEPE``, ``xyz:XYZ100`` — and the instrument's name for the
picker. The platform's own symbol is that coin upper-cased with ``USDC`` on the
end (``XYZ:XYZ100USDC``), the same canonical form every other pair has; the
venue spelling is resolved back from the universe at the boundary, which is
what ``public_sources.hyperliquid_coin`` already does for ``kSHIB``.

A ``dex:`` prefix names a HIP-3 builder-deployed perp dex. Those are separate
clearinghouses: their own asset ids, their own balance in standard account
mode, and isolated margin only on this platform (Q43). ``BUILDER_DEXES`` is
derived from this list, so adding a market on a new dex is one row here.

Order is the order the admin gave, and is the order the picker shows them in
after the pinned pairs.
"""

from __future__ import annotations

QUOTE = "USDC"

MARKETS: tuple[tuple[str, str], ...] = (
    ('BTC', 'Bitcoin'),
    ('ETH', 'Ethereum'),
    ('xyz:XYZ100', 'Nasdaq index (Derivatives)'),
    ('xyz:SKHX', 'SK hynix Inc (Derivatives)'),
    ('HYPE', 'Hyperliquid'),
    ('xyz:SP500', "Standard and Poor's 500 index (Derivatives)"),
    ('xyz:NVDA', 'NVIDIA (Derivatives)'),
    ('xyz:SOXL', 'Direxion Daily Semiconductor ETF (Derivatives)'),
    ('ZEC', 'Zcash'),
    ('xyz:SILVER', 'Silver (Derivatives)'),
    ('SOL', 'Solana'),
    ('xyz:MU', 'Micron Technology Inc (Derivatives)'),
    ('xyz:SPCX', 'SpaceX (Derivatives)'),
    ('xyz:GOLD', 'Gold (Derivatives)'),
    ('xyz:SKHY', 'SK Hynix (Derivatives)'),
    ('xyz:SNDK', 'SanDisk Corporation (Derivatives)'),
    ('xyz:DRAM', 'Roundhill Memory ETF (Derivatives)'),
    ('VVV', 'Venice Token'),
    ('xyz:CL', 'Crude Oil Futures (Derivatives)'),
    ('xyz:GOOGL', 'Alphabet Inc (Derivatives)'),
    ('NEAR', 'NEAR Protocol'),
    ('XMR', 'Monero'),
    ('xyz:BRENTOIL', 'Brent Oil (Derivatives)'),
    ('xyz:AAPL', 'Apple Inc (Derivatives)'),
    ('xyz:NBIS', 'Nebius Group NV (Derivatives)'),
    ('xyz:SMSN', 'Samsung Electronics Co Ltd (Derivatives)'),
    ('XRP', 'XRP'),
    ('xyz:AMD', 'Advanced Micro Devices Inc (Derivatives)'),
    ('xyz:EWY', 'Ishares Msci South Korea ETF (Derivatives)'),
    ('xyz:KORU', 'Direxion Daily MSCI South Korea Bull 3X ETF (Derivatives)'),
    ('xyz:TSLA', 'Tesla (Derivatives)'),
    ('xyz:SOXS', 'Direxion Daily Semiconductor Bear 3X Shares (Derivatives)'),
    ('PUMP', 'Pump.fun'),
    ('xyz:INTC', 'Intel Corp (Derivatives)'),
    ('xyz:META', 'Meta Platforms Inc (Derivatives)'),
    ('xyz:MSTR', 'MicroStrategy Inc (Derivatives)'),
    ('xyz:CXMT', 'ChangXin Memory Technologies (Derivatives)'),
    ('xyz:CRCL', 'Circle Internet Group (Derivatives)'),
    ('xyz:UNITREE', 'Yushu Technology Co (Derivatives)'),
    ('ENA', 'Ethena'),
    ('LIT', 'Lighter'),
    ('xyz:COPPER', 'Copper (Derivatives)'),
    ('xyz:MSFT', 'Microsoft Corporation (Derivatives)'),
    ('kPEPE', 'Pepe'),
    ('xyz:CRWV', 'CoreWeave Inc (Derivatives)'),
    ('xyz:KIOXIA', 'Kioxia Holdings Corp (Derivatives)'),
    ('AAVE', 'Aave'),
    ('xyz:PLATINUM', 'Platinum (Derivatives)'),
    ('xyz:SNXX', 'Tradr 2X Long SNDK Daily ETF (Derivatives)'),
    ('ZRO', 'LayerZero'),
    ('xyz:AMZN', 'Amazon.com Inc (Derivatives)'),
    ('xyz:MRVL', 'Marvell Technology (Derivatives)'),
    ('TRUMP', 'OFFICIAL TRUMP'),
    ('MON', 'Monad'),
    ('xyz:ZHIPU', 'Knowledge Atlas Technology JSC Ltd (Derivatives)'),
    ('BNB', 'BNB'),
    ('xyz:RKLB', 'Rocket Lab Corp (Derivatives)'),
    ('ADA', 'Cardano'),
    ('xyz:DELL', 'Dell Technologies (Derivatives)'),
    ('xyz:HOOD', 'Robinhood Markets (Derivatives)'),
    ('xyz:IREN', 'IREN Ltd (Derivatives)'),
    ('LINK', 'Chainlink'),
    ('xyz:TSM', 'Taiwan Semiconductor Manufacturing (Derivatives)'),
    ('xyz:ORCL', 'Oracle Corp (Derivatives)'),
    ('xyz:COIN', 'Coinbase Global Inc (Derivatives)'),
    ('UNI', 'Uniswap'),
    ('SUI', 'Sui'),
    ('xyz:ARM', 'Arm Holdings PLC - ADR (Derivatives)'),
    ('xyz:STRC', 'Strategy Variable Rate Perpetual Stretch (Derivatives)'),
    ('xyz:BE', 'Bloom Energy Corp (Derivatives)'),
    ('xyz:PURRDAT', 'Hyperliquid Strategies Inc (Derivatives)'),
    ('DOGE', 'Dogecoin'),
    ('xyz:CBRS', 'Cerebras Systems (Derivatives)'),
    ('xyz:NATGAS', 'Natural Gas (Derivatives)'),
    ('BIGTIME', 'Big Time'),
    ('xyz:LITE', 'Lumentum Holdings (Derivatives)'),
    ('XPL', 'Plasma'),
    ('xyz:IBM', 'IBM (Derivatives)'),
    ('PONS', 'Pons'),
    ('xyz:JP225', 'Nikkei 225 (Derivatives)'),
    ('xyz:AVGO', 'Broadcom Inc (Derivatives)'),
    ('WLD', 'Worldcoin'),
    ('INIT', 'Initia'),
    ('xyz:MRNA', 'Moderna Inc (Derivatives)'),
    ('FARTCOIN', 'Fartcoin'),
    ('LTC', 'Litecoin'),
    ('MOVE', 'Movement'),
    ('xyz:PLTR', 'Palantir Technologies Inc (Derivatives)'),
    ('xyz:MINIMAX', 'MiniMax Group (Derivatives)'),
    ('xyz:NFLX', 'Netflix (Derivatives)'),
    ('CRV', 'Curve DAO Token'),
    ('TRX', 'TRON'),
    ('xyz:HYUNDAI', 'Hyundai Motor Co (Derivatives)'),
    ('PAXG', 'PAX Gold'),
    ('INJ', 'Injective'),
    ('TAO', 'Bittensor'),
    ('JUP', 'Jupiter'),
    ('xyz:COST', 'Costco Wholesale Corporation (Derivatives)'),
    ('xyz:BABA', 'Alibaba Group Holding Limited (Derivatives)'),
    ('DOT', 'Polkadot'),
    ('SKY', 'Sky'),
    ('xyz:AAOI', 'Applied Optoelectronics Inc (Derivatives)'),
    ('ONDO', 'Ondo'),
    ('AERO', 'Aero'),
    ('GRAM', 'Gram (prev. Toncoin)'),
    ('xyz:LLY', 'Eli Lilly and Company (Derivatives)'),
    ('xyz:EWZ', 'Ishares Msci Brazil ETF (Derivatives)'),
    ('AVAX', 'Avalanche'),
    ('xyz:WDC', 'Western Digital Corp (Derivatives)'),
    ('xyz:SHAZ', 'SharonAI Holdings Inc (Derivatives)'),
    ('xyz:USAR', 'USA Rare Earth Inc (Derivatives)'),
    ('BLUR', 'Blur'),
    ('xyz:BB', 'BlackBerry Ltd (Derivatives)'),
    ('xyz:GME', 'GameStop Corp (Derivatives)'),
    ('xyz:ASML', 'ASML Holding NV (Derivatives)'),
    ('kSHIB', 'Shiba Inu'),
    ('STBL', 'STBL'),
    ('ARB', 'Arbitrum'),
    ('xyz:SOFTBANK', 'SoftBank Group Corp (Derivatives)'),
    ('CASHCAT', 'Cash Cat'),
    ('xyz:MUU', 'Direxion Daily MU Bull 2X ETF (Derivatives)'),
    ('xyz:SMH', 'VanEck Semiconductor ETF (Derivatives)'),
    ('FET', 'Artificial Superintelligence Alliance'),
    ('PURR', 'Purr'),
    ('ETHFI', 'ether.fi'),
    ('xyz:KR200', 'KOSPI 200 Index (Derivatives)'),
    ('ME', 'Magic Eden'),
    ('xyz:PALLADIUM', 'Palladium (Derivatives)'),
    ('xyz:AMAT', 'Applied Materials Inc (Derivatives)'),
    ('xyz:CRWD', 'CrowdStrike Holdings Inc (Derivatives)'),
    ('BCH', 'Bitcoin Cash'),
    ('XLM', 'Stellar'),
    ('xyz:BMNR', 'Bitmine Immersion Technologies (Derivatives)'),
    ('MOODENG', 'Moo Deng (moodengsol.com)'),
    ('CHIP', 'USD.AI'),
    ('STRK', 'Starknet'),
    ('ASTER', 'Aster'),
    ('HBAR', 'Hedera'),
    ('USELESS', 'Useless Coin'),
    ('MELANIA', 'Official Melania Meme'),
    ('WLFI', 'World Liberty Financial'),
    ('BABY', 'Babylon'),
    ('RUNE', 'THORChain'),
    ('XTEN', 'Extended'),
    ('RENDER', 'Render'),
    ('APT', 'Aptos'),
    ('xyz:TLT', 'iShares 20+ Year Treasury Bond ETF (Derivatives)'),
    ('para:UNITREE', 'Yushu Technology Co (Derivatives)'),
    ('CC', 'Canton'),
    ('xyz:HIMS', 'Hims & Hers Health (Derivatives)'),
    ('SAGA', 'Saga'),
    ('TIA', 'Celestia'),
    ('xyz:EWT', 'iShares MSCI Taiwan ETF (Derivatives)'),
    ('WIF', 'dogwifhat'),
    ('MEGA', 'MegaETH'),
    ('kLUNC', 'Terra Classic'),
    ('SEI', 'Sei'),
    ('SYRUP', 'Maple Finance'),
    ('GRASS', 'Grass'),
    ('xyz:EWJ', 'iShares MSCI Japan ETF (Derivatives)'),
    ('xyz:QCOM', 'Qualcomm (Derivatives)'),
    ('ICP', 'Internet Computer'),
    ('2Z', 'DoubleZero'),
    ('ATOM', 'Cosmos'),
    ('USUAL', 'Usual'),
    ('xyz:QNT', 'Quantinuum Inc (Derivatives)'),
    ('FIL', 'Filecoin'),
    ('STX', 'Stacks'),
    ('PENDLE', 'Pendle'),
    ('xyz:BOT', 'RoboStrategy Inc (Derivatives)'),
    ('MORPHO', 'Morpho'),
    ('VIRTUAL', 'Virtuals Protocol'),
    ('LDO', 'Lido DAO'),
    ('CAKE', 'Pancake'),
    ('xyz:TQQQ', 'ProShares UltraPro QQQ (Derivatives)'),
    ('MNT', 'Mantle'),
    ('kBONK', 'Bonk'),
    ('POPCAT', 'Popcat (SOL)'),
    ('JTO', 'Jito'),
    ('W', 'Wormhole'),
    ('xyz:NET', 'Cloudflare, Inc. Class A Common Stock (Derivatives)'),
    ('ALGO', 'Algorand'),
    ('LAYER', 'Solayer'),
    ('SPX', 'SPX6900'),
    ('xyz:BX', 'Blackstone (Derivatives)'),
    ('S', 'Sonic'),
    ('BERA', 'Berachain'),
    ('KAS', 'Kaspa'),
    ('PENGU', 'Pudgy Penguins'),
    ('xyz:EBAY', 'eBay (Derivatives)'),
    ('OP', 'Optimism'),
    ('0G', '0G'),
    ('xyz:LRCX', 'Lam Research Corp (Derivatives)'),
    ('DASH', 'Dash'),
    ('POL', 'Polygon (prev. MATIC)'),
    ('MINA', 'Mina'),
    ('MET', 'Meteora'),
    ('SKR', 'Seeker'),
    ('xyz:NOK', 'Nokia Oyj (Derivatives)'),
    ('ETC', 'Ethereum Classic'),
    ('RSR', 'Reserve Rights'),
    ('xyz:XLE', 'State Street Energy Select Sector SPDR ETF (Derivatives)'),
    ('xyz:GEV', 'GE Vernova Inc (Derivatives)'),
    ('AVNT', 'Veranta'),
    ('GALA', 'Gala'),
    ('SUPER', 'SuperVerse'),
    ('GOAT', 'Goatseus Maximus'),
    ('ZETA', 'ZetaChain'),
    ('xyz:LYTE', 'Roundhill Photonics & Optics ETF (Derivatives)'),
    ('KAITO', 'KAITO'),
    ('xyz:NCLD', 'Roundhill Neocloud ETF (Derivatives)'),
    ('xyz:ZM', 'Zoom (Derivatives)'),
    ('PNUT', 'Peanut the Squirrel'),
    ('AR', 'Arweave'),
    ('ANIME', 'Animecoin'),
    ('NIL', 'Nillion'),
    ('AIXBT', 'aixbt'),
    ('EIGEN', 'EigenCloud'),
    ('PYTH', 'Pyth Network'),
    ('IOTA', 'IOTA'),
    ('xyz:RIVN', 'Rivian Automotive Inc (Derivatives)'),
    ('xyz:UMC', 'United Microelectronics Corporation (Derivatives)'),
    ('ENS', 'Ethereum Name Service'),
    ('xyz:KSTR', 'KraneShares SSE STAR Market 50 Index ETF (Derivatives)'),
    ('GMX', 'GMX'),
    ('ZK', 'ZKsync'),
    ('APE', 'ApeCoin'),
    ('xyz:PANW', 'Palo Alto Networks Inc (Derivatives)'),
    ('IO', 'io.net'),
    ('xyz:NOW', 'ServiceNow Inc (Derivatives)'),
    ('MERL', 'Merlin Chain'),
    ('REZ', 'Renzo'),
    ('RESOLV', 'Resolv'),
    ('CFX', 'Conflux'),
    ('HMSTR', 'Hamster Kombat'),
    ('BRETT', 'Brett (Based)'),
    ('SAND', 'The Sandbox'),
    ('xyz:TWST', 'Twist Bioscience Corp (Derivatives)'),
    ('SUSHI', 'SushiSwap'),
    ('FOGO', 'Fogo'),
    ('xyz:URNM', 'Sprott Uranium Miners ETF (Derivatives)'),
    ('xyz:SHEIN', 'SHEIN Global Holdings Limited (Derivatives)'),
    ('COMP', 'Compound'),
    ('POLYX', 'Polymesh'),
    ('ALT', 'Altlayer'),
    ('MEME', 'Memecoin'),
    ('xyz:JIO', 'Jio Platforms Ltd. (Derivatives)'),
    ('DYDX', 'dYdX'),
    ('YGG', 'Yield Guild Games'),
    ('xyz:GLW', 'Corning Inc (Derivatives)'),
    ('SNX', 'Synthetix'),
    ('STABLE', 'Stable'),
    ('DYM', 'Dymension'),
    ('ZORA', 'ZORA'),
    ('HYPER', 'Hyperlane'),
    ('MANTA', 'Manta Network'),
    ('BIO', 'Bio Protocol'),
    ('HEMI', 'Hemi'),
    ('AXS', 'Axie Infinity'),
    ('GAS', 'Gas'),
    ('AZTEC', 'Aztec'),
    ('NEO', 'Neo'),
    ('LINEA', 'Linea'),
    ('IMX', 'Immutable'),
    ('GRIFFAIN', 'GRIFFAIN'),
    ('NOT', 'Notcoin'),
    ('ZEN', 'Horizen'),
    ('APEX', 'ApeX Protocol'),
    ('NXPC', 'NEXPACE'),
    ('ORDI', 'ORDI'),
    ('xyz:NIFTY', 'Nifty 50 (Derivatives)'),
    ('BSV', 'Bitcoin SV'),
    ('PEOPLE', 'ConstitutionDAO'),
    ('TRB', 'Tellor'),
    ('GMT', 'GMT'),
    ('xyz:CVX', 'Chevron Corporation (Derivatives)'),
    ('kNEIRO', 'Neiro'),
    ('kFLOKI', 'FLOKI'),
    ('xyz:ICE', 'Intercontinental Exchange Inc (Derivatives)'),
    ('BANANA', 'Banana Gun'),
    ('UMA', 'UMA'),
    ('CELO', 'Celo'),
    ('BOME', 'BOOK OF MEME'),
    ('WCT', 'WalletConnect Token'),
    ('ACE', 'Fusionist'),
    ('PROVE', 'Succinct'),
    ('TURBO', 'Turbo'),
    ('TNSR', 'Tensor'),
    ('xyz:XBI', 'State Street SPDR S&P Biotech ETF (Derivatives)'),
    ('XAI', 'Xai'),
    ('xyz:BIRD', 'Allbirds Inc (Derivatives)'),
    ('xyz:CAMBRICON', 'Cambricon Technologies Corp Ltd (Derivatives)'),
    ('SOPH', 'Sophon'),
    ('xyz:RELIANCE', 'Reliance Industries Ltd (Derivatives)'),
    ('xyz:OURA', 'Oura Inc (Derivatives)'),
    ('MEW', 'cat in a dogs world'),
    ('LISTA', 'Lista DAO'),
    ('BLAST', 'Blast'),
    ('OMNI', 'Omni Network'),
    ('PIXEL', 'Pixels'),
)


def dex_of(coin: str) -> str:
    """``xyz:XYZ100`` -> ``xyz``; ``""`` for the validator-operated dex."""
    head, sep, _ = coin.partition(":")
    return head if sep else ""


#: Builder dexes the platform reads, in first-seen order. The main dex ("") is
#: implicit everywhere and is never listed here.
BUILDER_DEXES: tuple[str, ...] = tuple(
    dict.fromkeys(dex for dex in (dex_of(coin) for coin, _ in MARKETS) if dex)
)

#: ``{platform symbol: (coin, label)}`` — ``XYZ:XYZ100USDC`` -> the row.
BY_SYMBOL: dict[str, tuple[str, str]] = {
    f"{coin.upper()}{QUOTE}": (coin, label) for coin, label in MARKETS
}

#: Picker order: the platform symbol's position in ``MARKETS``.
RANK: dict[str, int] = {symbol: index for index, symbol in enumerate(BY_SYMBOL)}

#: ``NVDA`` -> every listed platform symbol whose coin, dex prefix aside, is
#: ``NVDA``. What lets a pair typed without its dex still find the market.
_BY_BASE: dict[str, tuple[str, ...]] = {}
for _coin, _ in MARKETS:
    _base = _coin.partition(":")[2] or _coin
    _BY_BASE[_base.upper()] = (*_BY_BASE.get(_base.upper(), ()), f"{_coin.upper()}{QUOTE}")
del _coin, _base


def complete_symbol(symbol: str) -> str:
    """Complete an upper-cased, separator-free pair to the listed market it names.

    ``NVDA`` / ``NVDAUSDC`` -> ``XYZ:NVDAUSDC``; ``XYZ:NVDA`` -> ``XYZ:NVDAUSDC``;
    ``BTC`` -> ``BTCUSDC``.

    A builder-dex market exists on Hyperliquid alone, and Hyperliquid has no
    USDT: ``NVDAUSDT``, ``NVDAUSD`` and ``XYZ:NVDAUSDT`` can only mean
    ``XYZ:NVDAUSDC``, so they complete too. Left as ``NVDAUSDT`` they asked the
    pinned venue for a coin it does not list and the chart said "no price feed"
    for every one of the HIP-3 markets. A **main-dex** coin keeps the quote it
    was given (``BTCUSDT`` stays ``BTCUSDT``): that is the cross-venue name the
    other exchanges route, and the feed already resolves it by base.

    A base naming more than one market is returned unchanged — guessing
    between two dexes would quote one instrument under another's name.
    """
    if symbol in BY_SYMBOL:
        return symbol
    if f"{symbol}{QUOTE}" in BY_SYMBOL:
        return f"{symbol}{QUOTE}"
    base = symbol
    for quote in _ALIAS_QUOTES:
        if symbol.endswith(quote) and len(symbol) > len(quote):
            base = symbol[: -len(quote)]
            break
    if ":" in symbol:
        listed = f"{base}{QUOTE}"
        return listed if listed in BY_SYMBOL else symbol
    matches = _BY_BASE.get(base, ())
    if len(matches) != 1:
        return symbol
    (match,) = matches
    if base == symbol or symbol.endswith(QUOTE) or ":" in match:
        return match
    return symbol


#: Quotes a typed pair may carry for a Hyperliquid market, longest first so
#: ``USDC``/``USDT`` are not read as ``USD`` plus a stray letter.
_ALIAS_QUOTES: tuple[str, ...] = (QUOTE, "USDT", "USD")
