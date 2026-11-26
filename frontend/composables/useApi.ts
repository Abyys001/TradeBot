/**
 * API client. Same-origin: requests go to the panel's own /api, which the Nuxt
 * server proxies to Django (see server/api/[...path].ts).
 */
function readCookie(name: string): string {
  if (import.meta.server) return ''
  const match = document.cookie.match(new RegExp(`(^|;\\s*)${name}=([^;]*)`))
  return match ? decodeURIComponent(match[2] ?? '') : ''
}

/**
 * Record whether the link is up, without needing a setup context.
 *
 * `useApi()` is called from store actions as well as components, so this
 * resolves Pinia lazily and stays silent if it is called before the app is
 * ready — a connectivity note is never worth throwing over.
 */
function noteReachable(ok: boolean) {
  if (import.meta.server) return
  try {
    const connection = useConnectionStore()
    ok ? connection.noteSuccess() : connection.noteFailure()
  } catch {
    // Before Pinia is installed. Nothing to record yet.
  }
}

/** The one sentence, in the reader's language, that replaces every fetch error. */
function offlineMessage(): string {
  try {
    return useNuxtApp().$i18n.t('connection.offlineDetail') as string
  } catch {
    return 'No connection to the server — check your internet connection.'
  }
}

export function useApi() {
  const base = useRuntimeConfig().public.apiBase

  const request = async <T>(path: string, options: Record<string, any> = {}) => {
    const method = (options.method ?? 'GET').toUpperCase()
    const headers: Record<string, string> = { ...(options.headers ?? {}) }

    // Django rejects unsafe methods without the CSRF token. It rides in a
    // cookie the server set; we echo it back in the header it expects.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      const token = readCookie('csrftoken')
      if (token) headers['X-CSRFToken'] = token
    }

    try {
      const answer = await $fetch<T>(`${base}${path}`, {
        credentials: 'include',
        ...options,
        headers,
      })
      noteReachable(true)
      return answer
    } catch (e: any) {
      // A *status* of any kind means the server answered — a 400, a 409, even a
      // 500 is a working connection. Only a failure with no status at all is
      // the link itself, and that is the one the panel renames.
      if (!isNetworkError(e)) {
        noteReachable(true)
        throw e
      }
      noteReachable(false)
      // Rethrown with a sentence instead of "Failed to fetch". Every call site
      // already runs the result through `errorMessage`, so this reaches all of
      // them at once rather than being patched into thirty catch blocks.
      throw Object.assign(new Error(offlineMessage()), {
        statusCode: null,
        data: { detail: offlineMessage(), code: 'offline' },
        cause: e,
      })
    }
  }

  return {
    // --- session ---
    csrf: () => request<{ csrf_token: string }>('/accounts/auth/csrf/'),
    /**
     * May not sign you in. With the second factor armed the server answers
     * `{ mfa_required: true, challenge }` with a 200 and no session — the
     * password was right and the sign-in is half done. `remember` is the
     * "don't ask on this browser again" box, and is ignored unless both the
     * second factor and trusted devices are switched on.
     */
    login: (username: string, password: string, remember = false) =>
      request<LoginResult>('/accounts/auth/login/', {
        method: 'POST',
        body: { username, password, remember },
      }),
    /** The second half of a challenged sign-in. The challenge identifies it,
        not the username — the password is not held in the browser meanwhile. */
    mfa: (challenge: string, code: string, remember = false) =>
      request<LoginResult>('/accounts/auth/mfa/', {
        method: 'POST',
        body: { challenge, code, remember },
      }),
    logout: () => request<SessionUser>('/accounts/auth/logout/', { method: 'POST' }),
    me: () => request<SessionUser>('/accounts/auth/me/'),
    /** Who is signed in — everybody shares one login, so this lists sessions. */
    sessions: () => request<{ sessions: PanelSession[]; count: number }>('/accounts/auth/sessions/'),
    /** End another browser's session. Refuses this one — sign out does that. */
    revokeSession: (id: number) =>
      request<{ revoked: number }>(`/accounts/auth/sessions/${id}/revoke/`, { method: 'POST' }),

    // --- config ---
    policy: () => request<Policy>('/trading/policy/'),
    // Spec §7 emergency halt.
    stopAllState: () => request<StopAllState>('/trading/stop-all/'),
    /**
     * `closePositions` makes the halt a flatten as well: stopping new routing
     * does nothing about the leveraged position already running, which is what
     * the admin means by "stop all". Off for every other caller (Q14).
     */
    setStopAll: (on: boolean, reason = '', closePositions = false) =>
      request<StopAllState>('/trading/stop-all/', {
        method: 'POST',
        body: { on, reason, close_positions: closePositions },
      }),
    exchanges: () => request<{ exchanges: ExchangeInfo[] }>('/trading/exchanges/'),
    riskPreview: (body: Record<string, unknown>) =>
      request<RiskPreview>('/trading/risk-preview/', { method: 'POST', body }),

    // --- accounts (spec §6) ---
    accounts: () => request<Account[]>('/accounts/accounts/'),
    balances: () => request<BalancesResponse>('/accounts/accounts/balances/'),
    createAccount: (body: Record<string, unknown>) =>
      request<Account>('/accounts/accounts/', { method: 'POST', body }),
    verifyAccount: (id: number) =>
      request<Account>(`/accounts/accounts/${id}/verify/`, { method: 'POST' }),
    pause: (id: number) => request<Account>(`/accounts/accounts/${id}/pause/`, { method: 'POST' }),
    resume: (id: number) =>
      request<Account>(`/accounts/accounts/${id}/resume/`, { method: 'POST' }),
    /**
     * Hand an account to a bot (or back to manual with `bot: null`). An account
     * answers to at most one. 409 `account_has_position` means it holds a
     * position and nothing moved; repeat with `close_position` to close that
     * one account's leg and switch.
     */
    assignAccount: (id: number, bot: number | null, closePosition = false) =>
      request<Account>(`/accounts/accounts/${id}/assign/`, {
        method: 'POST',
        body: closePosition ? { bot, close_position: true } : { bot },
      }),
    remove: (id: number) => request<void>(`/accounts/accounts/${id}/`, { method: 'DELETE' }),
    /**
     * One account's whole record — connection, money, every leg it was given.
     * One request rather than six, so the page cannot render its balance
     * before its trades and be wrong twice on the way to being right.
     */
    accountReport: (id: number) => request<AccountReport>(`/accounts/accounts/${id}/report/`),
    /**
     * The same record as a printable PDF statement, for one period.
     *
     * `$fetch.raw` rather than `request` because the server names the file —
     * it is the only side that knows the period, the account and the issue
     * time — and a statement whose filename does not say what it covers is one
     * more thing for whoever receives it to get wrong. `start`/`end` are
     * inclusive `YYYY-MM-DD` days; either may be empty for an open side, and
     * `lang` is the language the *recipient* reads — not the panel's own.
     */
    accountStatement: async (id: number, start = '', end = '', lang = 'en') => {
      const query = new URLSearchParams()
      if (start) query.set('start', start)
      if (end) query.set('end', end)
      query.set('lang', lang)
      const suffix = query.toString() ? `?${query}` : ''
      const response = await $fetch.raw<Blob>(
        `${base}/accounts/accounts/${id}/statement/${suffix}`,
        { credentials: 'include', responseType: 'blob' },
      )
      const disposition = response.headers.get('content-disposition') ?? ''
      const named = /filename="?([^"]+)"?/.exec(disposition)
      return {
        blob: response._data as Blob,
        filename: named?.[1] ?? `tradebot-statement-${id}.pdf`,
      }
    },
    /**
     * `force` is what the button sends: a human asking for fresh numbers gets
     * them. The background poll leaves it off and is rate-limited server-side,
     * so N open tabs do not mean N fan-outs to every exchange.
     */
    refreshBalances: (force = false) =>
      request<{ accounts: unknown[] }>('/trading/balances/refresh/', {
        method: 'POST',
        body: { force },
      }),

    // --- notifications (spec §4) ---
    notifications: () => request<ApiNotification[]>('/accounts/notifications/?active=true'),
    dismiss: (id: number) =>
      request<ApiNotification>(`/accounts/notifications/${id}/dismiss/`, { method: 'POST' }),

    // --- order routing (spec §3, §4) ---
    openOrder: (body: Record<string, unknown>) =>
      request<FanOutResult>('/trading/orders/open/', { method: 'POST', body }),
    amendOrder: (id: number, body: Record<string, unknown>) =>
      request<FanOutResult>(`/trading/orders/${id}/amend/`, { method: 'POST', body }),
    /** Every open trade at once — what the panel's close button sends. */
    closeAll: () => request<FanOutResult>('/trading/orders/close-all/', { method: 'POST' }),

    // --- external signal sources (Q37) ---
    signalSources: () => request<SignalSource[]>('/signals/sources/'),
    /**
     * The secret comes back **once**, in this response, and is never readable
     * again. The panel shows it, the operator copies it into their sender, and
     * after that only the fingerprint exists.
     */
    createSignalSource: (body: Record<string, unknown>) =>
      request<SignalSource & { secret_shown_once: string }>('/signals/sources/', {
        method: 'POST',
        body,
      }),
    updateSignalSource: (id: number, body: Record<string, unknown>) =>
      request<SignalSource>(`/signals/sources/${id}/`, { method: 'PATCH', body }),
    deleteSignalSource: (id: number) =>
      request<void>(`/signals/sources/${id}/`, { method: 'DELETE' }),
    /** A new secret. The old one stops working the instant this returns. */
    rotateSignalSecret: (id: number) =>
      request<SignalSource & { secret_shown_once: string }>(
        `/signals/sources/${id}/rotate/`,
        { method: 'POST' },
      ),
    /** The delivery log, newest first. Capped server-side; no pagination. */
    signalEvents: (params: { source?: number; bot?: number } = {}) => {
      const search = new URLSearchParams()
      if (params.source !== undefined) search.set('source', String(params.source))
      if (params.bot !== undefined) search.set('bot', String(params.bot))
      const suffix = search.toString() ? `?${search}` : ''
      return request<SignalEvent[]>(`/signals/events/${suffix}`)
    },

    // --- market data (spec §3) ---
    /**
     * OHLCV for the chart. `end` (UNIX seconds) asks for the window *before*
     * that moment, which is how scrolling back pages into the stored archive —
     * the backend has accepted it all along and nothing ever sent it.
     */
    candles: (params: {
      symbol: string
      interval: string
      market: string
      limit?: number
      end?: number
    }) =>
      request<CandleFeed>(
        `/trading/market/candles/?symbol=${encodeURIComponent(params.symbol)}&interval=${params.interval}` +
          `&market=${params.market}&limit=${params.limit ?? 300}` +
          (params.end ? `&end=${params.end}` : ''),
      ),
    ticker: (symbol: string, market: string) =>
      request<TickerQuote>(
        `/trading/market/ticker/?symbol=${encodeURIComponent(symbol)}&market=${market}`,
      ),
    /** One round trip for the whole watchlist; each quote is cached server-side. */
    tickers: (symbols: string[], market: string) =>
      request<{ tickers: TickerQuote[]; unavailable: string[] }>(
        `/trading/market/tickers/?symbols=${encodeURIComponent(symbols.join(','))}&market=${market}`,
      ),
    symbols: () => request<{ symbols: SymbolInfo[]; intervals: string[] }>('/trading/market/symbols/'),
    /** The open trade marked to market — PnL is computed server-side in Decimal. */
    positions: () => request<PositionSnapshot>('/trading/positions/'),

    // --- history (spec §8) ---
    trades: (accountId?: number | null) =>
      request<Trade[]>(`/trading/trades/${accountId ? `?account=${accountId}` : ''}`),

    // --- financial management (the ledger) ---
    /** Deposits, withdrawals, per-account PnL and the profit split in one shot. */
    ledger: () => request<LedgerSnapshot>('/accounts/ledger/'),
    movements: (accountId?: number | null) =>
      request<FundMovement[]>(`/accounts/ledger/movements/${accountId ? `?account=${accountId}` : ''}`),
    createMovement: (body: Record<string, unknown>) =>
      request<FundMovement>('/accounts/ledger/movements/', { method: 'POST', body }),
    editMovement: (id: number, body: Record<string, unknown>) =>
      request<FundMovement>(`/accounts/ledger/movements/${id}/`, { method: 'PATCH', body }),
    deleteMovement: (id: number) =>
      request<void>(`/accounts/ledger/movements/${id}/`, { method: 'DELETE' }),
    detections: (status: 'pending' | 'resolved' | 'all' = 'pending') =>
      request<DetectedMovement[]>(`/accounts/ledger/detections/?status=${status}`),
    /** Book it as an investor cash flow — invested capital moves. */
    acceptDetection: (id: number, body: Record<string, unknown> = {}) =>
      request<FundMovement>(`/accounts/ledger/detections/${id}/accept/`, {
        method: 'POST',
        body,
      }),
    /** Book nothing — capital is untouched, so the change stays in PnL. */
    attributeDetection: (id: number, note = '') =>
      request<DetectedMovement>(`/accounts/ledger/detections/${id}/attribute/`, {
        method: 'POST',
        body: { note },
      }),
    /** Undo a decision, the classifier's own included, and requeue the row. */
    reopenDetection: (id: number, note = '') =>
      request<DetectedMovement>(`/accounts/ledger/detections/${id}/reopen/`, {
        method: 'POST',
        body: { note },
      }),
    dismissDetection: (id: number, note = '') =>
      request<DetectedMovement>(`/accounts/ledger/detections/${id}/dismiss/`, {
        method: 'POST',
        body: { note },
      }),
    ledgerEvents: (accountId?: number | null) =>
      request<LedgerEvent[]>(
        `/accounts/ledger/events/${accountId ? `?account=${accountId}` : ''}`,
      ),
    ledgerSplit: () => request<ProfitSplit>('/accounts/ledger/split/'),
    saveLedgerSplit: (body: Record<string, unknown>) =>
      request<ProfitSplit>('/accounts/ledger/split/', { method: 'POST', body }),

    // --- bot mode (docs/bots.md) ---
    /** `settings.BOT` as the panel renders it, including the two stops with no number. */
    botPolicy: () => request<BotPolicy>('/bots/policy/'),
    /**
     * What the editor underlines. Never throws on a bad script — every fault
     * comes back as data, so four mistakes underline four rather than sending
     * the author round the loop four times.
     */
    validatePine: (source: string) =>
      request<PineValidation>('/bots/validate/', { method: 'POST', body: { source } }),
    /**
     * `compact` omits every version's source and validation report. The bots
     * list and the backtest form need a name and an id; the editor needs the
     * lot, and asks without it.
     */
    strategies: (compact = false) =>
      request<Strategy[]>(`/bots/strategies/${compact ? '?compact=1' : ''}`),
    /** One version by id, source included — what the bot detail page reads. */
    strategyVersion: (id: number) => request<StrategyVersion>(`/bots/versions/${id}/`),
    createStrategy: (body: Record<string, unknown>) =>
      request<Strategy>('/bots/strategies/', { method: 'POST', body }),
    /** Rename, or re-describe. The *source* is never patched — that is `saveVersion`. */
    updateStrategy: (id: number, body: Record<string, unknown>) =>
      request<Strategy>(`/bots/strategies/${id}/`, { method: 'PATCH', body }),
    deleteStrategy: (id: number) => request<void>(`/bots/strategies/${id}/`, { method: 'DELETE' }),
    /** Immutable: saving never rewrites a version, so a running bot cannot change under it. */
    saveVersion: (strategyId: number, source: string) =>
      request<StrategyVersion>(`/bots/strategies/${strategyId}/versions/`, {
        method: 'POST',
        body: { source },
      }),
    bots: () => request<BotSummary[]>('/bots/bots/'),
    bot: (id: number) => request<BotSummary>(`/bots/bots/${id}/`),
    createBot: (body: Record<string, unknown>) =>
      request<BotSummary>('/bots/bots/', { method: 'POST', body }),
    updateBot: (id: number, body: Record<string, unknown>) =>
      request<BotSummary>(`/bots/bots/${id}/`, { method: 'PATCH', body }),
    deleteBot: (id: number) => request<void>(`/bots/bots/${id}/`, { method: 'DELETE' }),
    botRuns: (id: number) => request<BotRun[]>(`/bots/bots/${id}/runs/`),
    /** The action log with its fan-out legs — the one bot surface naming accounts. */
    botActions: (id: number) => request<BotAction[]>(`/bots/bots/${id}/actions/`),
    /** The Phase 7 gate with this bot's own measurements filled in. */
    botPromotion: (id: number) => request<PromotionGate>(`/bots/bots/${id}/promotion/`),
    /** TradingView's Properties tab for this bot, already resolved server-side. */
    botProperties: (id: number) => request<BotProperties>(`/bots/bots/${id}/properties/`),
    /**
     * The same tab for a strategy *version*, with no bot in the picture — what
     * the backtest form edits before a run and posts with it.
     */
    versionProperties: (id: number) =>
      request<VersionProperties>(`/bots/versions/${id}/properties/`),
    /** The author's half of the same dialog: this bot's inputs, already resolved. */
    botInputs: (id: number) => request<InputsPayload>(`/bots/bots/${id}/inputs/`),
    /** And for a version with no bot behind it — what the backtest form draws. */
    versionInputs: (id: number) => request<InputsPayload>(`/bots/versions/${id}/inputs/`),
    /** Saved input sets for one strategy. A preset carries values and nothing else. */
    presets: (strategyId: number) =>
      request<InputPreset[]>(`/bots/presets/?strategy=${strategyId}`),
    createPreset: (body: { strategy: number; name: string; values: Record<string, unknown> }) =>
      request<InputPreset>('/bots/presets/', { method: 'POST', body }),
    updatePreset: (id: number, body: { values: Record<string, unknown> }) =>
      request<InputPreset>(`/bots/presets/${id}/`, { method: 'PATCH', body }),
    deletePreset: (id: number) => request<void>(`/bots/presets/${id}/`, { method: 'DELETE' }),
    startBot: (id: number, state: 'paper' | 'live') =>
      request<{ bot_id: number; state: string; run_id: number }>(
        `/bots/bots/${id}/start/`,
        { method: 'POST', body: { state } },
      ),
    stopBot: (id: number, reason = '') =>
      request<{ bot_id: number; state: string }>(`/bots/bots/${id}/stop/`, {
        method: 'POST',
        body: { reason },
      }),
    /** Realised PnL, win rate, the equity curve and the open position of one bot. */
    botPerformance: (id: number) => request<BotPerformance>(`/bots/bots/${id}/performance/`),
    /**
     * The control tab's single read (Q41): what the strategy last said, what
     * the platform is holding, the money behind an entry, and the difference
     * between the first two — in one request, because the question is a
     * comparison and six requests would compare six different moments.
     */
    botDesk: (id: number) => request<BotDesk>(`/bots/bots/${id}/desk/`),
    /**
     * Do by hand what the chart and the bot disagree about. Same order path as
     * a bar: the verb becomes the intent a Pine bar would have produced.
     */
    interveneBot: (id: number, verb: 'open_long' | 'open_short' | 'close') =>
      request<BotIntervention>(`/bots/bots/${id}/intervene/`, {
        method: 'POST',
        body: { verb },
      }),
    /**
     * Start a replay. Answers with a **job**, not a report — the first run on a
     * pair the archive has never seen spends most of its wall clock downloading
     * history, and a spinner over that is indistinguishable from a hang. Poll
     * `backtestJob` for the bar.
     */
    startBacktest: (body: Record<string, unknown>) =>
      request<BacktestJobState & { job_id: number }>('/bots/backtest/', {
        method: 'POST',
        body,
      }),
    /** One job's progress. Polled about once a second while a run is in flight. */
    backtestJob: (id: number) => request<BacktestJobState>(`/bots/backtest/jobs/${id}/`),
    /** How much of a window the archive already holds, before anything is run. */
    backtestCoverage: (query: {
      symbol: string
      interval: string
      market: string
      from_time: number
      to_time: number
    }) =>
      request<BacktestCoverage>(
        `/bots/backtest/coverage/?${new URLSearchParams(
          Object.entries(query).map(([k, v]) => [k, String(v)]),
        ).toString()}`,
      ),
    /** The synchronous shape, kept for anything that would rather wait. */
    runBacktest: (body: Record<string, unknown>) =>
      request<BacktestResult>('/bots/backtest/', { method: 'POST', body: { ...body, wait: true } }),
    /** Stored runs, newest first. `strategy` or `strategy_version` narrows it. */
    backtests: (filter: { strategy?: number; strategy_version?: number } = {}) => {
      const query = new URLSearchParams(
        Object.entries(filter).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])),
      ).toString()
      return request<BacktestRun[]>(`/bots/backtests/${query ? `?${query}` : ''}`)
    },
    /** One stored run, whole — the curve and the trade log the list omits. */
    backtestRun: (id: number) => request<StoredBacktest>(`/bots/backtests/${id}/`),
    /**
     * Delete one stored report. A backtest is a working note, not an audit
     * record — the archived candles behind it are never touched, so a tidy-up
     * costs nothing the next run has to download again.
     */
    deleteBacktest: (id: number) =>
      request<void>(`/bots/backtests/${id}/`, { method: 'DELETE' }),
    /** Delete a whole history — everything, or one version's. */
    clearBacktests: (filter: { strategy?: number; strategy_version?: number } = {}) => {
      const query = new URLSearchParams(
        Object.entries(filter).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])),
      ).toString()
      return request<{ deleted: number }>(`/bots/backtests/clear/${query ? `?${query}` : ''}`, {
        method: 'DELETE',
      })
    },

    // --- one bot, in detail ---
    /** What the bot was thinking, bar by bar. Codes and params, rendered by i18n. */
    botJournal: (id: number, limit = 300) =>
      request<{ run: BotRun | null; events: JournalEvent[] }>(
        `/bots/bots/${id}/journal/?limit=${limit}`,
      ),
    /** What makes this strategy trade, read back out of its own source. */
    botLogic: (id: number) => request<BotLogic>(`/bots/bots/${id}/logic/`),
    /**
     * One page of the bot's chart: the venue's own candles, the script's
     * plotted series, and where the strategy **would** have traded over that
     * window — plus what the bot really routed, drawn separately.
     *
     * `before` is the oldest bar already on screen, which is what makes
     * dragging the chart back a request for the page before this one. An
     * `interval` other than the bot's own replays that timeframe for display
     * and never touches the running bot.
     */
    botChart: (id: number, interval?: string, limit = 400, before?: number) =>
      request<BotChart>(
        `/bots/bots/${id}/chart/?limit=${limit}` +
          `${interval ? `&interval=${interval}` : ''}` +
          `${before ? `&before=${before}` : ''}`,
      ),
    /** Which connected accounts this bot would actually reach. */
    botAccounts: (id: number) =>
      request<{ accounts: BotAccountRow[] }>(`/bots/bots/${id}/accounts/`),
    /**
     * Turn the promotion gate off for this bot, or waive one of its rows. Both
     * are recorded on the bot — the rows keep being measured either way.
     */
    setBotGate: (id: number, body: { enforced?: boolean; waive?: string; on?: boolean }) =>
      request<{ gate: PromotionGate }>(`/bots/bots/${id}/gate/`, { method: 'POST', body }),
    /** Tick the one gate row nothing can measure from inside. */
    acknowledgeAdapters: (id: number, acknowledged: boolean) =>
      request<{ risk_config: Record<string, unknown>; gate: PromotionGate }>(
        `/bots/bots/${id}/acknowledge-adapters/`,
        { method: 'POST', body: { acknowledged } },
      ),

    // --- security (docs/security-plan.md) ---
    /**
     * Every switch, its tunables, and whether the environment has pinned the
     * whole layer off. One request: the Settings card renders nothing until it
     * knows all of it, and two requests would let it render half a policy.
     */
    securityPolicy: () => request<SecurityState>('/security/policy/'),
    /** Only what changed. The server adds the caller's own address when the
        allowlist is being armed, so a save cannot lock its author out. */
    saveSecurityPolicy: (changes: Partial<SecurityPolicy>) =>
      request<SecurityState>('/security/policy/', { method: 'POST', body: changes }),
    securityEvents: (limit = 50) =>
      request<{ events: SecurityEvent[] }>(`/security/events/?limit=${limit}`),

    /** Whether the password has been re-entered recently enough to write. */
    stepUpState: () =>
      request<{ required: boolean; seconds_left: number }>('/security/step-up/'),
    stepUp: (password: string) =>
      request<{ required: boolean; seconds_left: number }>('/security/step-up/', {
        method: 'POST',
        body: { password },
      }),

    totpState: () => request<TotpState>('/security/totp/'),
    /** Start enrolment. Arms nothing — the switch stays refused until the
        code is confirmed and the recovery codes acknowledged. */
    totpBegin: () =>
      request<{ secret: string; uri: string; qr_svg: string }>('/security/totp/begin/', {
        method: 'POST',
      }),
    /** Returns the recovery codes, once. They are not recoverable afterwards. */
    totpConfirm: (code: string) =>
      request<TotpState & { recovery_codes: string[] }>('/security/totp/confirm/', {
        method: 'POST',
        body: { code },
      }),
    totpAcknowledge: () => request<TotpState>('/security/totp/acknowledge/', { method: 'POST' }),
    /** Removing the device also disarms the switch — leaving it on with
        nobody enrolled would demand a code nobody can produce. */
    totpDisable: (password: string) =>
      request<SecurityState>('/security/totp/disable/', { method: 'POST', body: { password } }),
    forgetTrustedDevices: () =>
      request<TotpState & { forgotten: number }>('/security/trusted/forget/', { method: 'POST' }),

    // --- telegram notifications ---
    telegramState: () => request<TelegramState>('/telegram/'),
    /** Only what changed — `enabled` cannot be turned on with no token, and the
        server refuses that rather than the client guessing. */
    saveTelegram: (changes: Partial<Pick<TelegramState, 'enabled' | 'recipient_username' | 'language' | 'groups'>>) =>
      request<TelegramState>('/telegram/', { method: 'POST', body: changes }),
    /** An empty string removes the stored token. The token itself is never
        returned by any endpoint — only its fingerprint. */
    saveTelegramToken: (token: string) =>
      request<TelegramState>('/telegram/token/', { method: 'POST', body: { token } }),
    /** Issues a fresh deep link; the caller opens `link_url` and polls
        `telegramState` until `linked` flips or `link_expires_at` passes. */
    telegramLink: () => request<TelegramLinkResult>('/telegram/link/', { method: 'POST' }),
    telegramUnlink: () => request<TelegramState>('/telegram/unlink/', { method: 'POST' }),
    telegramTest: () => request<{ ok: true }>('/telegram/test/', { method: 'POST' }),

    // --- system log ---
    logs: (params?: Record<string, string>) => {
      const qs = params ? '?' + new URLSearchParams(params).toString() : ''
      return request<LogEntry[]>(`/logging/logs/${qs}`)
    },
    /** The level/category values the backend writes — the filter dropdowns are
     * built from these rather than a second hardcoded copy. */
    logFacets: () => request<LogFacets>('/logging/logs/facets/'),
    pruneLogs: (days = 30) =>
      request<{ pruned: number }>('/logging/logs/prune/', { method: 'POST', body: { days } }),
  }
}

export interface StopAllState {
  stop_all: boolean
  runtime: boolean
  /** True when the environment pinned the halt on — the panel cannot clear it. */
  locked: boolean
  source: 'env' | 'panel' | 'off'
  reason: string
  updated_at: string | null
  updated_by: string
  /** Present when the halt also flattened: which trades, and whether all legs went. */
  flattened?: {
    trade_ids: number[]
    closed: boolean
    failed: { account_id: number; error: string; code: string }[]
  }
}

export interface ApiCandle {
  t: number
  o: string
  h: string
  l: string
  c: string
  v: string
}

export interface HistoryStatus {
  /**
   * Where the pair's own chart-driven download stands:
   *
   *   - `none` — history is off (no public feed configured).
   *   - `ready` — stored bars already span the configured window.
   *   - `downloading` — a download is queued or running; `percent` is how far.
   *   - `failed` — the last attempt failed and is inside its retry cooldown.
   */
  state: 'none' | 'downloading' | 'ready' | 'failed'
  /** The timeframe the chart currently has on screen (fetched first). */
  interval: string
  days: number
  intervals: string[]
  series_done: number
  series_total: number
  percent: number
  /** How many other pairs are waiting behind this one. */
  queued: number
  error: string
}

export interface CandleFeed {
  symbol: string
  interval: string
  market: string
  source: string
  /**
   * Always true on a 200: every candle came from an exchange. There is no
   * synthetic series any more — a feed outage is a 503, not a chart.
   */
  live: boolean
  /**
   * True when the bars came from downloaded history rather than the live feed
   * (`live` is then false too): stored exchange data, merely old.
   */
  stored?: boolean
  /**
   * How many of `candles` came out of the stored archive rather than this
   * call's response from the venue. Real exchange data either way — it was
   * downloaded from a venue and stamped with which one — but older than the
   * live bars beside it, and the depth a chart can scroll into.
   */
  stored_bars?: number
  /**
   * The venue the feed is locked to (`MARKET_DATA_PIN`), or '' when it follows
   * the connected accounts. Named separately from `source` so the chart can say
   * which venue is *allowed* to answer, not just which one did.
   */
  pinned: string
  /** Measured engine→exchange round trip in ms, null when nothing was timed. */
  provider_ms: number | null
  candles: ApiCandle[]
  /**
   * Present when the live feed was down and the chart turned to the pair's own
   * download: the reason the real-time price is missing.
   */
  feed_error?: string
  /**
   * The pair's on-demand history download. Attached to every success (state
   * `ready` when stored bars cover the window) and to the 202 the endpoint
   * answers while the download is running (state `downloading`).
   */
  history?: HistoryStatus
}

export interface TickerQuote {
  symbol: string
  price: string
  change_pct: string | null
  at: number
  market: string
  source: string
  live: boolean
  /**
   * True when the venue stopped answering and this is the last real quote it
   * gave, inside the server's grace window. `age_s` is how old it is — the
   * panel ages the tick by it rather than treating it as having just arrived.
   */
  stale?: boolean
  age_s?: number
  feed_error?: string
  pinned: string
  provider_ms: number | null
}

export interface SymbolInfo {
  symbol: string
  base: string
  quote: string
  /** The venue's exact spelling, for listed Hyperliquid markets (Q43). */
  display?: string
  /** The instrument's name, for listed Hyperliquid markets. */
  name?: string
}

export interface PositionLeg {
  account: number
  account_label: string
  exchange: string
  ok: boolean
  error: string
  error_code: string
  sltp_attached: boolean
  /** True only when a read-back showed the SL/TP resting on the exchange. */
  sltp_verified: boolean
  /**
   * The protection resting on this exchange no longer matches the trade's SL/TP
   * percentages — an amend that did not land here. Computed on the server
   * against the same anchor and basis the amend uses.
   */
  sltp_stale: boolean
  qty: string | null
  entry_price: string | null
  margin: string | null
  notional: string | null
  stop_loss: string | null
  take_profit: string | null
  liquidation_price: string | null
  pnl: string | null
  pnl_pct: string | null
  roe_pct: string | null
}

/**
 * Q37. How a trade is allowed to end.
 *
 * `protected` is the rule as it always was: a stop and a target, both
 * required, both resolved into trigger prices and resting at the exchange.
 * `strategy_managed` says the exit arrives as a decision rather than a level
 * — from a bot's script or an external strategy — so the percentages are
 * optional and whatever is supplied is still sent. Absent on any row written
 * before Q37, which is why every reader treats a missing value as `protected`.
 */
export type ExitPolicy = 'protected' | 'strategy_managed'

export interface PositionSnapshot {
  trade: {
    id: number
    symbol: string
    side: string
    market: string
    leverage: number
    sl_pct: string | null
    tp_pct: string | null
    sltp_basis: string
    exit_policy: ExitPolicy
    safety_net_pct: string | null
    admin_entry_price: string | null
    opened_at: string
  } | null
  mark: TickerQuote | null
  /** Non-empty when no exchange could be reached: PnL is null, not zero. */
  feed_error?: string
  /**
   * Open trades this panel is *not* drawing. It renders one trade — one symbol,
   * one side — so a second one running elsewhere would otherwise be invisible.
   */
  other_open_trades?: number
  /** Open trades a bot placed — `trade` above is the newest manual one. */
  bot_open_trades?: number
  legs: PositionLeg[]
  totals: {
    accounts: number
    failed: number
    qty: string | null
    margin: string | null
    notional: string | null
    pnl: string | null
    roe_pct: string | null
  } | null
}

export interface PanelSession {
  id: number
  username: string
  ip_address: string | null
  user_agent: string
  /** Coarse "Chrome · Windows"; the raw agent string stays in `user_agent`. */
  device: string
  started_at: string
  last_seen_at: string
  online: boolean
  /** The browser making this request, flagged rather than hidden. */
  current: boolean
}

/**
 * What a sign-in POST comes back with. Two shapes behind one status code: a
 * session, or a challenge. `authenticated` is absent on the challenge, which is
 * how the store tells them apart — a 200 here does not mean you are in.
 */
export type LoginResult = SessionUser & {
  mfa_required?: boolean
  challenge?: string
  recovery_available?: boolean
}

/** `docs/security-plan.md` §2 — the switches, all default off. */
export interface SecurityPolicy {
  two_factor: boolean
  trusted_devices: boolean
  login_rate_limit: boolean
  new_device_notice: boolean
  idle_timeout: boolean
  single_session: boolean
  ip_allowlist: boolean
  step_up: boolean
  audit_log: boolean
  admin_write_rate_limit: boolean
  csp_mode: 'off' | 'report' | 'enforce'
  login_max_attempts: number
  login_window_seconds: number
  login_lockout_seconds: number
  idle_timeout_minutes: number
  session_max_hours: number
  trusted_device_days: number
  step_up_grace_seconds: number
  admin_write_max_per_minute: number
  allowed_ips: string
}

export type SecuritySwitch = keyof Pick<
  SecurityPolicy,
  | 'two_factor'
  | 'trusted_devices'
  | 'login_rate_limit'
  | 'new_device_notice'
  | 'idle_timeout'
  | 'single_session'
  | 'ip_allowlist'
  | 'step_up'
  | 'audit_log'
  | 'admin_write_rate_limit'
>

export type SecurityState = SecurityPolicy & {
  updated_at: string | null
  updated_by: string
  /**
   * False when `SECURITY_FEATURES=false` pins the layer off in the
   * environment. Every row renders locked — no API call will change it, and a
   * switch that appears to move without moving is worse than one that cannot.
   */
  available: boolean
  /** The switch names, in the order the card renders them. Server-owned so a
      new control appears here without a second list to keep in step. */
  switches: SecuritySwitch[]
  totp: TotpState
  step_up_seconds_left: number
}

export interface TotpState {
  enrolled: boolean
  confirmed: boolean
  /** Confirmed *and* the recovery codes acknowledged. The switch needs this. */
  ready: boolean
  recovery_remaining: number
  trusted_devices: number
}

export interface SecurityEvent {
  id: number
  kind: string
  /** The server's own wording for `kind`; the panel never maps codes to prose. */
  label: string
  at: string
  username: string
  ip_address: string | null
  user_agent: string
  detail: Record<string, unknown>
}

/** `docs/decisions.md` — Telegram delivery for the notifications the panel
    already raises. One chat, one bot token, held encrypted server-side and
    never sent back down — only its 8-hex-char fingerprint is. */
export interface TelegramState {
  enabled: boolean
  /** A token is stored, whatever `enabled` says. */
  configured: boolean
  bot_username: string
  token_fingerprint: string
  /** Stored without the leading '@'. */
  recipient_username: string
  /** The chat id is known — the recipient has pressed Start on the link. */
  linked: boolean
  /** A link code was issued and has not expired yet. */
  link_pending: boolean
  language: 'en' | 'fa'
  groups: string[]
  all_groups: string[]
  health: {
    /** A heartbeat inside the last 30s — a dead notifier delivers nothing and
        looks exactly like calm, so the card watches this rather than assuming. */
    notifier_running: boolean
    last_heartbeat_at: string | null
    last_sent_at: string | null
    last_error: string
  }
  updated_at: string | null
  updated_by: string
}

export type TelegramLinkResult = TelegramState & { link_url: string; link_expires_at: string }

export interface SessionUser {
  username?: string
  is_staff?: boolean
  /**
   * Whether this operator may see hidden accounts. Drives the hidden toggle and
   * the hidden badge, and nothing else — the server filters every payload
   * regardless, so a client that flips this to true still receives no hidden
   * account to render.
   */
  can_see_hidden?: boolean
  authenticated: boolean
}

export interface ExchangeInfo {
  exchange: string
  label: string
  has_testnet: boolean
  note: string
  markets: string[]
  native_sltp_amend: boolean
  per_key_rate_limits: boolean
  wallet_based_auth: boolean
}

export interface RiskLine {
  basis: 'price' | 'margin'
  stop_price: string | null
  take_profit_price: string | null
  loss_at_stop: string
  loss_pct_of_account: string
  profit_at_tp: string
  price_move_pct: string
  reachable: boolean
  note: string
}

export interface RiskPreview {
  inputs: Record<string, unknown>
  position: {
    balance_fraction: string
    margin: string
    notional: string
    qty: string
    liquidation_price: string
    liquidation_distance_pct: string
  }
  readings: { price: RiskLine; margin: RiskLine }
  active_basis: 'price' | 'margin'
}

export interface Policy {
  balance_fraction: string
  sltp_basis: string
  sltp_reference: string
  sltp_amend_strategy: string
  sltp_failure_policy: string
  reject_sl_beyond_liquidation: boolean
  fanout_timeout_seconds: number
  leverage_range: [number, number]
  stop_all: boolean
  stop_all_locked: boolean
  stop_all_source: 'env' | 'panel' | 'off'
  stop_all_reason: string
}

export interface Account {
  id: number
  label: string
  exchange: string
  exchange_label: string
  status: 'active' | 'paused' | 'error'
  testnet: boolean
  /**
   * Trades like any other account; visible only to the one operator allowed to
   * see it. Never true on a row anyone else receives — the server strips those
   * rows out entirely rather than sending them with a flag to respect.
   */
  hidden?: boolean
  /** The bot that drives this account; null means the admin trades it by hand. */
  bot: number | null
  bot_name: string | null
  wallet_address?: string
  key_fingerprint?: string
  last_balance: string | null
  last_balance_asset: string
  last_balance_at?: string | null
  balance_is_usdt: boolean
  is_tradeable: boolean
  withdrawal_check_passed: boolean
  /** When the spec §7 check last ran — null means never. Separate from the
   * verdict: five exchanges publish no permission endpoint, so "checked but
   * unprovable" is a real state. */
  withdrawal_checked_at: string | null
  credential_expires_at: string | null
  /** Whole days until `credential_expires_at`; null when no date is recorded.
   * Negative once it has passed, so the panel can say how long an account has
   * been dead rather than clamping at zero. */
  credential_days_left: number | null
  /** '' | 'expiring' | 'expired'. Reported, never enforced — an expiring
   * credential still trades. */
  credential_state: CredentialState
  last_error: string
  created_at?: string
}

export type CredentialState = '' | 'expiring' | 'expired'

/** One account's credential countdown, as the server computed it. */
export interface ExpiringCredential {
  id: number
  label: string
  exchange: string
  expires_at: string
  days_left: number
  state: CredentialState
}

export interface BalancesResponse {
  accounts: Account[]
  non_usdt: { id: number; label: string; asset: string }[]
  /** Spec §7: a Hyperliquid agent approval is pruned at expiry with no error
   * from the exchange, so the countdown is the only warning there is. */
  expiring_credentials: ExpiringCredential[]
}

/** The wire shape. The store enriches it with the account's label. */
export interface ApiNotification {
  id: number
  account: number | null
  message: string
  code: string
  created_at: string
  dismissed_at: string | null
  is_active: boolean
}

export interface TradeLeg {
  id: number
  account: number
  account_label: string
  exchange: string
  ok: boolean
  error: string
  error_code: string
  dispatch_ms: number | null
  qty: string | null
  entry_price: string | null
  exit_price: string | null
  margin: string | null
  stop_loss: string | null
  take_profit: string | null
  sltp_attached: boolean
  /** True only when a read-back showed the SL/TP resting on the exchange. */
  sltp_verified: boolean
  pnl: string | null
  opened_at: string | null
  closed_at: string | null
}

export interface Trade {
  id: number
  symbol: string
  side: string
  market: string
  leverage: number
  sl_pct: string | null
  tp_pct: string | null
  sltp_basis: string
  /**
   * Q37: what this trade was allowed to end by. Recorded per trade, not read
   * off today's setting — a bot's policy can change tomorrow and the trade log
   * has to keep describing what was actually true of each row.
   */
  exit_policy: ExitPolicy
  safety_net_pct: string | null
  admin_entry_price: string | null
  status: string
  opened_at: string
  closed_at: string | null
  fanout_ms: number | null
  /** Which bot run placed this, when a bot did. Null is the manual path. */
  bot_run: number | null
  /** The bot's own name, for the chart marker label. Null on the manual path. */
  bot_name: string | null
  legs: TradeLeg[]
}

// --- the financial ledger ---------------------------------------------------

/** A cash flow. Typed in by hand, or accepted from a detection — never guessed. */
export interface FundMovement {
  id: number
  account: number
  account_label: string
  kind: 'deposit' | 'withdrawal'
  amount: string
  asset: string
  occurred_at: string
  note: string
  source: 'manual' | 'detected'
  created_at: string
  created_by: string
  updated_at: string
  updated_by: string
}

/** Which rule in `apps/accounts/classify.py` decided what this change was. */
export type ClassificationReason =
  | 'emptied'
  | 'funded_from_empty'
  | 'no_trade'
  | 'isolated'
  | 'portfolio_wide'
  | 'trade_residual'
  | 'unclear'
  | ''

/**
 * A balance change the closed trades do not explain, and what it probably was.
 *
 * `delta = trade_pnl + manual_net + unexplained`, so the whole subtraction is
 * on the row: what the exchange's equity did, what the platform's own legs
 * account for, what was already written down, and what is left over.
 *
 * `suggested_class` is the server's answer to the question that follows —
 * trade result, or somebody's cash — with the evidence beside it, because a
 * verdict without its reasoning is something to click past rather than check.
 */
export interface DetectedMovement {
  id: number
  account: number
  account_label: string
  exchange: string
  exchange_label: string
  previous_equity: string
  current_equity: string
  delta: string
  trade_pnl: string
  manual_net: string
  unexplained: string
  /** The proposal as a positive number; the direction is `suggested_kind`. */
  amount: string
  suggested_kind: 'deposit' | 'withdrawal'
  /** Trade result, or an investor moving their own money. */
  suggested_class: 'trade' | 'investor'
  classification_reason: ClassificationReason
  /** Whether the rule that fired is one the platform acts on by itself. */
  confident: boolean
  /** How many other accounts were readable and flat in the same sweep… */
  peers_observed: number
  /** …and how many of those moved the same way. A fan-out moves all of them. */
  peers_moved: number
  traded_in_window: boolean
  /** Decided by the classifier, not by a person. Reopen to overturn it. */
  auto_resolved: boolean
  asset: string
  window_start: string | null
  observed_at: string
  status: 'pending' | 'accepted' | 'trade' | 'dismissed'
  resolved_at: string | null
  resolved_by: string
  movement: number | null
}

/** One entry in the audit trail. `actor` is blank when the platform acted. */
export interface LedgerEvent {
  id: number
  actor: string
  action: 'detected' | 'created' | 'edited' | 'deleted' | 'accepted' | 'dismissed' | 'split'
  account: number | null
  account_label: string
  movement_id: number | null
  detection_id: number | null
  kind: string
  amount: string | null
  before: Record<string, string> | null
  after: Record<string, string> | null
  note: string
  created_at: string
}

/** The three roles the profit is split between. Percentages, not dollars. */
export interface SplitPercents {
  investor: string
  trader: string
  programmer: string
}

/** One account's row: what went in, what came out, what it is worth now. */
export interface LedgerRow {
  account: number
  label: string
  exchange: string
  exchange_label: string
  status: string
  testnet: boolean
  hidden: boolean
  asset: string
  balance_is_usdt: boolean
  deposits: string
  withdrawals: string
  net_invested: string
  current_balance: string | null
  pnl: string | null
  pnl_pct: string | null
  shares: SplitPercents
}

/** An exchange's aggregate, or the grand total — same shape, one more key. */
export interface LedgerGroup extends SplitPercents {
  accounts: number
  net_invested: string
  current_balance: string
  pnl: string
  pnl_pct: string | null
  shares: SplitPercents
}

export interface LedgerExchange extends LedgerGroup {
  exchange: string
  label: string
}

export interface LedgerSnapshot {
  accounts: LedgerRow[]
  exchanges: LedgerExchange[]
  totals: LedgerGroup
  split: SplitPercents
  non_usdt: { account: number; label: string; asset: string }[]
  /** How many detections are waiting — a count, so the dashboard can badge it. */
  pending_detections: number
}

export interface ProfitSplit extends SplitPercents {
  updated_at: string
  updated_by: string
}

// --- one account's whole record (the per-account page) ----------------------

/** One leg this account was given, with the trade it belonged to folded in. */
export interface ReportLeg {
  id: number
  trade: number
  symbol: string
  side: string
  market: string
  order_type: string
  leverage: number
  sl_pct: string | null
  tp_pct: string | null
  sltp_basis: string
  exit_policy?: ExitPolicy
  trade_status: string
  fanout_ms: number | null
  ok: boolean
  error: string
  error_code: string
  dispatch_ms: number | null
  qty: string | null
  entry_price: string | null
  exit_price: string | null
  margin: string | null
  notional: string | null
  stop_loss: string | null
  take_profit: string | null
  sltp_attached: boolean
  sltp_verified: boolean
  pnl: string | null
  /** Return on the margin this leg locked up — not on the account. */
  roe_pct: string | null
  opened_at: string
  closed_at: string | null
  open: boolean
}

/**
 * What the legs add up to. `null` is unknown, never zero: a leg the venue
 * never priced is counted in neither the wins nor the losses.
 */
export interface ReportTrading {
  legs: number
  filled: number
  failed: number
  open: number
  scored: number
  wins: number
  losses: number
  win_rate: string | null
  realised_pnl: string
  gross_profit: string
  gross_loss: string
  profit_factor: string | null
  average_pnl: string | null
  best: string | null
  worst: string | null
  volume: string
  first_trade_at: string | null
  last_trade_at: string | null
}

export interface ReportCurvePoint {
  at: string
  symbol: string
  pnl: string
  cumulative: string
}

export interface ReportSymbol {
  symbol: string
  legs: number
  wins: number
  pnl: string
}

export interface AccountReport {
  account: Account
  connected_at: string
  /** Spec §6: when this account last became eligible to join a trade. */
  eligible_from: string
  ledger: LedgerRow
  split: SplitPercents
  trading: ReportTrading
  legs: ReportLeg[]
  curve: ReportCurvePoint[]
  symbols: ReportSymbol[]
  movements: FundMovement[]
  detections: DetectedMovement[]
  notifications: ApiNotification[]
  /** How many legs the payload caps at, so the page can say when it is a page. */
  leg_limit: number
}

export interface LogEntry {
  id: number
  timestamp: string
  level: 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL'
  category: string
  source: string
  message: string
  account_id: number | null
  trade_id: number | null
  exchange: string | null
  error_code: string | null
  context: Record<string, unknown> | null
  /** Ties every row written while serving one request together. */
  request_id: string | null
}

export interface LogFacets {
  levels: string[]
  categories: string[]
}

// --- bot mode (docs/bots.md) ------------------------------------------------

/** One located fault or warning from the validator. Never an exception. */
export interface PineDiagnostic {
  kind: 'error' | 'warning'
  code: string
  message: string
  span: { line: number; col: number; end_line: number; end_col: number } | null
}

/** One `input.*` in the script — what the parameter form is built from. */
export interface PineInput {
  name: string
  kind: string
  default: unknown
  title: string
  minval: unknown
  maxval: unknown
  options: unknown[]
  /** The layout half. A form that drops these turns thirty labelled, grouped
   *  controls into thirty rows in declaration order — the same settings, and
   *  unusable. */
  step: unknown
  group: string
  inline: string
  tooltip: string
  /** Declaration order. TradingView's panel is in source order and so is this one. */
  order: number
  /** The control that edits it — the server decides, the form only draws. */
  widget:
    | 'toggle'
    | 'number'
    | 'text'
    | 'textarea'
    | 'select'
    | 'source'
    | 'color'
    | 'datetime'
    | 'session'
    | 'timeframe'
  category: 'risk' | 'execution' | 'backtest' | 'logic' | 'visual'
  /** The sink that decided the category — evidence for a claim, on the row. */
  reason: string
  /** Advisory. A gated input is dimmed and still submitted; see `apps/pine/inputs.py`. */
  depends_on: { controller: string; values: unknown[] }[]
  used: boolean
  /** What a dropdown offers: the script's `options=`, or the source list. */
  choices: unknown[]
}

export interface PineInputGroup {
  key: string
  title: string
  order: number
  names: string[]
  /** The `inline=` runs, each drawn as one line. */
  rows: string[][]
}

export interface PineInputSchema {
  fields: PineInput[]
  groups: PineInputGroup[]
  categories: { key: string; label: string }[]
  defaults: Record<string, unknown>
}

/** A saved set of input values, per strategy — outlives the version it was saved from. */
export interface InputPreset {
  id: number
  strategy: number
  strategy_name: string
  name: string
  values: Record<string, unknown>
  created_at: string
  updated_at: string
  created_by: string
}

/**
 * The settings panel, resolved. `resolved` is every input's effective value —
 * the script's default under the override — because the merge rule lives on the
 * server and a browser recomputing it is a second place for "the script chose
 * 65" to become "the operator chose 65".
 */
export interface InputsPayload {
  bot?: number
  strategy_version: number
  /** The strategy behind that version — what a preset is saved against. */
  strategy: number
  schema: PineInputSchema
  resolved: Record<string, unknown>
  overrides: Record<string, unknown>
  presets: InputPreset[]
}

/**
 * TradingView's Properties tab, resolved: platform default → what `strategy()`
 * declared → what the panel overrode. `declared` is which keys the *script*
 * set, which is what lets a field say "from the script" instead of pretending
 * the author chose the default.
 */
export interface PineProperties {
  initial_capital: string
  currency: string
  default_qty_type: 'platform' | 'fixed' | 'cash' | 'percent_of_equity'
  default_qty_value: string
  pyramiding: number
  commission_type: 'percent' | 'cash_per_contract' | 'cash_per_order'
  commission_value: string
  slippage: number | null
  margin_long: string
  margin_short: string
  process_orders_on_close: boolean
  calc_on_every_tick: boolean
  calc_on_order_fills: boolean
  use_bar_magnifier: boolean
  fill_orders_on_standard_ohlc: boolean
  backtest_fill_limits_assumption: number
  declared: string[]
  overridden: string[]
}

/**
 * The two lists that keep a property from being honoured silently:
 * `live_departures` is what the *backtest* will do that live will not, and
 * `inert` is what nothing here does at all.
 */
export interface PinePropertyNotes {
  live_departures: string[]
  inert: string[]
}

/**
 * One row of the Properties form, described by the server.
 *
 * The labels are translated in the panel, but everything that decides *whether
 * a field is honoured* — the kind, the floor, and the two sentences — is a fact
 * about the property and ships from `apps/pine/properties.py`. Restating it in
 * TypeScript would give the platform two answers to "does this reach live", and
 * the wrong one would be the one on screen.
 */
export interface PropertyFieldSpec {
  key: keyof PineProperties & string
  category: 'capital' | 'sizing' | 'costs' | 'execution'
  kind: 'decimal' | 'int' | 'bool' | 'choice' | 'currency'
  choices: string[]
  unit: string
  minimum: string | null
  /** Non-empty when the field only ever describes the simulated account. */
  backtest_only: string
  /** Non-empty when the field does nothing here at all. */
  inert: string
  /** Read only while another field holds one of these values. */
  enabled_when: { key: string; values: string[] } | null
}

export interface PropertySchema {
  categories: Array<{ key: string; label: string }>
  fields: PropertyFieldSpec[]
}

/** `GET /bots/bots/{id}/properties/` — the resolved tab plus the form to edit it. */
export interface BotProperties {
  bot: number
  resolved: PineProperties
  overrides: Record<string, unknown>
  schema: PropertySchema
  live_departures: string[]
  inert: string[]
}

/** The Properties tab for a version, with the third step of the merge left open. */
export interface VersionProperties {
  strategy_version: number
  resolved: PineProperties
  overrides: Record<string, unknown>
  schema: PropertySchema
  live_departures: string[]
  inert: string[]
}

export interface PineValidation {
  ok: boolean
  errors: PineDiagnostic[]
  warnings: PineDiagnostic[]
  inputs: PineInput[]
  ta_call_sites: number
  node_count: number
  properties: PineProperties
  property_notes: PinePropertyNotes
}

export interface StrategyVersion {
  id: number
  version: number
  source: string
  parsed_ok: boolean
  validation_errors: PineDiagnostic[]
  validation_warnings: PineDiagnostic[]
  inputs_schema: PineInput[]
  properties: PineProperties | Record<string, never>
  property_notes: PinePropertyNotes | Record<string, never>
  created_at: string
  created_by: string
}

export interface Strategy {
  id: number
  name: string
  description: string
  created_at: string
  created_by: string
  versions: StrategyVersion[]
  latest_version: StrategyVersion | null
}

export type BotState = 'draft' | 'paper' | 'live' | 'stopped'

/** Where a bot's intents come from: a script here, or an external sender. */
export type SignalSourceKind = 'pine' | 'webhook'

export interface BotSummary {
  id: number
  /** Null for a `webhook` bot — it pins no script, because it has none. */
  strategy_version: number | null
  strategy_name: string | null
  version: number | null
  name: string
  symbol: string
  interval: string
  market: string
  leverage: number
  sl_pct: string | null
  tp_pct: string | null
  /** Q37: what is allowed to end this bot's trades. */
  exit_policy: ExitPolicy
  /** The disaster stop, under `strategy_managed` only. */
  safety_net_pct: string | null
  signal_source: SignalSourceKind
  input_values: Record<string, unknown>
  risk_config: Record<string, unknown>
  /**
   * TradingView's Properties tab, as *this bot* overrides it. Only the keys
   * actually overridden — everything absent falls through to the script's
   * declaration and then to the platform default, and that merge happens on
   * the server (`properties.resolve`), never here.
   */
  property_overrides: Record<string, unknown>
  state: BotState
  /** True in every state but `live`. Set by the state, never by hand. */
  dry_run: boolean
  drills_fired: string[]
  created_at: string
  updated_at: string
  latest_run: BotRun | null
  /**
   * Why this bot would place no order if it signalled one, or `''` when it
   * would. `null` on a list read: the sentence costs a full parse of the
   * script, so only the detail read asks for it, and `null` means "not asked
   * here" rather than "nothing wrong".
   */
  protection_gap: string | null
  /** Whether switching to strategy-managed exits is what closes that gap. */
  can_switch_policy: boolean | null
}

/**
 * One external strategy allowed to move this platform's positions (Q37).
 *
 * Bound to exactly one bot, which is what makes the endpoint safe to have:
 * the bot carries the symbol, the market, the leverage, the exit policy, the
 * risk gate and the stop button, and a source can name none of them.
 */
export interface SignalSource {
  id: number
  name: string
  bot: number
  bot_name: string
  symbol: string
  /** The public half — it appears in the URL. Not a secret. */
  token: string
  /** The path a sender posts to, relative to the panel's own host. */
  endpoint: string
  /** Whether a secret exists. The secret itself is never sent to the browser. */
  secret_set: boolean
  secret_fingerprint: string
  enabled: boolean
  require_signature: boolean
  allowed_ips: string[]
  replay_window_seconds: number
  created_at: string
  created_by: string
  last_seen_at: string | null
  last_accepted_at: string | null
}

export type SignalVerdict = 'accepted' | 'duplicate' | 'noop' | 'rejected'

/** One delivery, kept forever — the refused ones included. */
export interface SignalEvent {
  id: number
  source: number
  received_at: string
  remote_addr: string
  signal_id: string
  verb: string
  verdict: SignalVerdict
  code: string
  detail: string
  payload: Record<string, unknown>
  actions: Record<string, unknown>[]
  run: number | null
}

export interface BotRun {
  id: number
  bot: number
  started_at: string
  /** Who pressed start, and who pressed stop. Blank is the platform itself —
      a resume after a restart, the halt, or one of Q25's auto-stops. */
  started_by: string
  stopped_at: string | null
  stopped_by: string
  /** One of the Q25 triggers, `halt`, `manual`, or `risk_gate`. */
  stop_reason: string
  stop_detail: string
  warmup_bars: number
  feed_source: string
  /** 'stream' or 'poll' — named rather than blurred, as the chart's is. */
  feed_transport?: string
  last_bar_time: number | null
  peak_equity: string | null
  consecutive_losses: number
  recoveries: number
  unplanned_recoveries: number
  feed_gaps: number
  feed_gaps_repaired: number
  halt_drills: number
  divergences: number
  bars_evaluated: number
}

export interface BotBar {
  id: number
  bar_time: number
  open: string
  high: string
  low: string
  close: string
  volume: string
  plots: Record<string, string>
  intent: Record<string, unknown>
  evaluation_ms: number | null
  changed: boolean
}

/** One leg of a bot's fan-out. Hidden accounts are stripped server-side (Q27). */
export interface BotActionLeg {
  account_id: number
  account_label?: string
  ok: boolean
  error?: string
  code?: string
}

export interface BotAction {
  id: number
  bar_time: number
  action_type: 'open' | 'amend' | 'close' | 'reduce' | 'shadow'
  idempotency_key: string
  payload: Record<string, unknown>
  intent: Record<string, unknown>
  /** The strategy's own words for why — its `reason` string, as it wrote it. */
  reason: string
  created_at: string
  dispatched_at: string | null
  settled_at: string | null
  trade: number | null
  ok: boolean
  error: string
  legs: BotActionLeg[]
  /** From the intent: `long` | `short` | null (flat / a close). */
  side: 'long' | 'short' | null
  /** The close of the bar this was decided on. Null once retention trims it. */
  price: string | null
  /** The bot's instrument, so a dry-run row says *what* as well as *when*. */
  symbol: string
  interval: string
}

/** One account's money, as the control tab reads it. */
export interface BotDeskAccount {
  id: number
  label: string
  exchange: string
  status: string
  /** Active and assigned to this bot — the only rows an entry reaches. */
  eligible: boolean
  in_a_trade: boolean
  equity: string | null
  available: string | null
  asset: string
  at: string | null
}

/** One evaluated bar, as the control tab lists it. */
export interface BotDeskBar {
  bar_time: number
  close: string | null
  side: 'long' | 'short' | null
  /** The script called `strategy.entry` on this bar, as opposed to the
   * position simply persisting from an earlier one. */
  entry_signal: boolean
  reason: string
  exit_reason: string
}

/**
 * Everything the operator needs before pressing anything (Q41).
 *
 * Nothing here is recomputed in the browser: the PnL is the same arithmetic
 * the positions panel shows, and `divergence` is the server's answer to the
 * one question the tab exists for.
 */
export interface BotDesk {
  bot: {
    id: number
    name: string
    symbol: string
    interval: string
    market: string
    leverage: number
    state: BotState
    dry_run: boolean
    exit_policy: string
    sl_pct: string | null
    tp_pct: string | null
    safety_net_pct: string | null
    running: boolean
  }
  run: {
    id: number
    started_at: string
    stopped_at: string | null
    stop_reason: string
    last_bar_time: number | null
    bars_evaluated: number
  } | null
  strategy: {
    bar_time: number
    close: string | null
    desired_side: 'long' | 'short' | null
    entry_signal: boolean
    reason: string
    exit_reason: string
    sl_pct: string | null
    tp_pct: string | null
    position_fraction: string | null
    bars: BotDeskBar[]
  } | null
  /**
   * This bot's own trade, priced by the same server function the positions
   * panel uses (`market_views.mark_to_market`) — so the PnL the operator is
   * about to close on cannot disagree with the one on the terminal.
   */
  position: PositionSnapshot
  capital: {
    accounts: BotDeskAccount[]
    eligible: number
    equity: string | null
    available: string | null
    asset: string
  }
  mark: TickerQuote | null
  divergence: {
    /** `aligned` | `strategy_wants_in` | `strategy_wants_out` | `side_mismatch` | `unknown` */
    code: string
    wants: 'long' | 'short' | null
    holds: 'long' | 'short' | null
    bar_time: number | null
  }
  /** A side closed by hand and not yet re-signalled. Null the rest of the time. */
  hold_off: { side: string; bar_time: number | null } | null
  actions: BotAction[]
  can: { open: boolean; close: boolean; code: string }
}

/** What came back from a press. `code` is why, when nothing was sent. */
export interface BotIntervention {
  ok: boolean
  code: string
  detail: string
  actions: Record<string, any>[]
  run_id: number | null
  trade_id: number | null
}

/** One row of the Phase 7 gate, with the number behind it. */
export interface PromotionRow {
  key: string
  requirement: string
  threshold: string
  measured: string
  met: boolean
  /**
   * The numbers behind the sentence, so the panel renders `bots.gate.<key>` in
   * the reader's language instead of printing the server's English. The soak
   * row's `seconds`/`required_seconds`/`since` are what the countdown ticks on.
   */
  params: Record<string, unknown>
  /** `acknowledge_adapters` | '' — what a person can do about it beyond waiving it. */
  actionable: string
  /** The operator has said this row does not bind. Measured and shown anyway. */
  waived: boolean
}

/** One line of the bot's journal. Text lives in i18n under `bots.journal.<code>`. */
export interface JournalEvent {
  at: number
  kind: 'run' | 'bar' | 'action'
  code: string
  level: 'info' | 'signal' | 'ok' | 'warn' | 'danger'
  params: Record<string, any>
  bar_time: number | null
}

export interface StrategyIndicator {
  name: string
  func: string
  args: string
  line: number
  plotted: boolean
  label: string
}

export interface StrategyTrigger {
  kind: 'entry' | 'order' | 'close' | 'exit'
  side: 'long' | 'short' | null
  order_id: string
  line: number
  call_text: string
  conditions: string[]
  /** The same conditions with single-assignment aliases replaced by their definition. */
  expanded: string[]
  inside_function: boolean
}

export interface BotLogic {
  bot: number
  indicators: StrategyIndicator[]
  triggers: StrategyTrigger[]
  inputs: string[]
  error: string
}

export interface ChartSeries {
  name: string
  points: { time: number; value: number }[]
}

export interface ChartMarker {
  time: number
  side: string | null
  /**
   * `signal` — the strategy wanted this side on this bar.
   * `entry` / `exit` — the replay's own fills, at the fill model's price.
   * `shape` — a `plotshape`/`plotchar` the script drew on this bar.
   * `action` — what the running bot actually routed.
   */
  kind: 'signal' | 'entry' | 'exit' | 'shape' | 'action'
  reason: string
  price: string | null
  ok?: boolean
  pnl?: string
  trade?: number
  action_type?: string
  /**
   * The script's own word for this mark — a `comment=` on the order, which is
   * TradingView's Signal column ("Long TP2"), or a `plotshape`'s `text=`.
   * Preferred over the generic label so a mark here and a row in the Strategy
   * Tester can be compared by name.
   */
  label?: string
  /** `shape` only: the `plotshape` title, and the style/location the author gave it. */
  title?: string
  style?: string
  location?: string
}

/** One closed trade of the window's replay — TradingView's List of Trades. */
export interface ChartTrade {
  side: string
  entry_time: number
  entry_price: string
  exit_time: number
  exit_price: string
  qty: string
  pnl: string
  fees: string
  bars_held: number
  exit_reason: string
  entry_reason: string
}

export interface BotChart {
  interval: string
  symbol: string
  market: string
  /** The venue every bar and every tick on this chart came from. */
  source: string
  from_time: number
  to_time: number
  candles: { time: number; open: string; high: string; low: string; close: string; volume: string }[]
  series: ChartSeries[]
  markers: ChartMarker[]
  trades: ChartTrade[]
  summary: {
    bars?: number
    trades?: number
    wins?: number
    net_profit?: string
    actions?: number
    /** Replayed entries with no routed action beside them — the discrepancy. */
    unrouted?: number
  }
  warnings: string[]
  /** `no_history` at the end of the scrollback; `invalid_strategy` if it no longer parses. */
  note: string
}

export interface BotAccountRow {
  id: number
  label: string
  exchange: string
  status: string
  /** Active and assigned to this bot — the set a fan-out would actually reach. */
  eligible: boolean
  balance?: string | null
  equity?: string | null
}

/** `GET /bots/bots/{id}/performance/` — Decimal strings, drawn and never recomputed. */
export interface BotPerformance {
  realised: string
  trades: number
  wins: number
  curve: { at: string; pnl: string; total: string }[]
  position: {
    trade: PositionSnapshot['trade']
    legs: PositionSnapshot['legs']
    totals: PositionSnapshot['totals']
    mark: PositionSnapshot['mark']
  }
}

/** 409 body of the assign endpoint when the account holds an open position. */
export interface AccountHasPosition {
  code: 'account_has_position'
  detail: string
  trade_id: number
  symbol: string
  side: string
  qty: string
  entry_price: string | null
}

/** A backtest in flight. The progress bar's whole source of truth. */
export interface BacktestJobState {
  id: number
  status:
    | 'queued'
    | 'validating'
    | 'downloading'
    | 'replaying'
    | 'finishing'
    | 'done'
    | 'failed'
    | 'cancelled'
  /** `[0, 1]` across the whole job — the phases are already weighted server-side. */
  progress: number
  detail: Record<string, any>
  error: string
  backtest_id: number | null
  finished: boolean
  created_at: string
  finished_at: string | null
}

export interface BacktestCoverage {
  symbol: string
  interval: string
  expected: number
  stored: number
  oldest: number | null
  newest: number | null
  /** True when the archive already covers the window and nothing will be downloaded. */
  cached: boolean
}

export interface PromotionGate {
  /** Whether the gate binds at all. Off is the admin's recorded decision. */
  enforced: boolean
  /** May this bot go live? False only while the gate is enforced and unmet. */
  ready: boolean
  /** What `ready` would say with every switch back on — "allowed" vs "proven". */
  measured_ready: boolean
  waived: string[]
  rows: PromotionRow[]
}

/** What the backtest assumed. Rendered above the metrics, always. */
export interface BacktestAssumptions {
  slippage_bps: string
  fee_bps: string
  entry_rule: string
  ambiguous_bar: string
  balance_fraction: string
  leverage: number
  initial_equity: string
  /**
   * The sentences, stored beside the numbers. Present on a run read back out of
   * the archive and absent on a live reply, which carries them as
   * `assumption_lines` instead — a report's caption has to be the wording it was
   * read under, not whatever the code says today.
   */
  lines?: string[]
}

export interface BacktestTrade {
  side: string
  entry_time: number
  entry_price: string
  exit_time: number
  exit_price: string
  qty: string
  pnl: string
  fees: string
  bars_held: number
  exit_reason: string
  entry_reason: string
  /** Which line asked for this trade — the chart marker links back to it. */
  entry_span: { line: number; col: number } | null
}

export interface BacktestResult {
  symbol: string
  interval: string
  from_time: number
  to_time: number
  bars: number
  assumptions: BacktestAssumptions
  /** The same assumptions as sentences, so the panel prints one list, not two. */
  assumption_lines: string[]
  metrics: Record<string, string | number | null>
  equity_curve: [number, string][]
  trades: BacktestTrade[]
  /** SHA-256 over the decision sequence. The live loop computes it the same way. */
  intent_digest: string
  warnings: string[]
  /** Where the bars came from. `downloaded: 0` with `from_archive` set is a cache hit. */
  data_source?: { downloaded: number; from_archive: number; total?: number }
}

export interface BacktestRun {
  id: number
  strategy_version: number
  strategy_name: string
  version: number
  bars: number
  trades: number
  symbol: string
  interval: string
  market: string
  from_time: number
  to_time: number
  metrics: Record<string, string | number | null>
  intent_digest: string
  created_at: string
  created_by: string
}

/**
 * A stored run read back. Not `BacktestResult`: the server stores the report's
 * fields flat next to the row's own, and `trades` means two different things on
 * the two shapes — a count in the row, the log in the report.
 */
export interface StoredBacktest extends Omit<BacktestRun, 'trades'> {
  input_values: Record<string, unknown>
  trades: number
  trade_log: BacktestTrade[]
  equity_curve: [number, string][]
  assumptions: BacktestAssumptions
}

export interface BotPolicy {
  [key: string]: unknown
  non_configurable_stops: Record<string, string>
  decisions: Record<string, string>
}
