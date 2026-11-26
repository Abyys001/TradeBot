<script setup lang="ts">
/**
 * The signed-in shell: rail on desktop, tab bar plus drawer on a phone.
 *
 * It also owns the app-wide side effects, because they belong to the session
 * rather than to any one page:
 *
 *  - one WebSocket, opened here and shared by every page (stores/live.ts)
 *  - the accounts list and the bots list, loaded once
 *  - spec §4 notices, reconciled from REST so a reload cannot silently clear
 *    an outstanding failure
 *
 * Every page used to do its own version of these, which meant four sockets and
 * four disagreeing copies of the same data.
 *
 * The system log is deliberately *not* preloaded here: `/logs` loads its own
 * page on mount, so an eager fetch on every navigation was pure waste — worse,
 * before the API gained a response cap it meant every page load shipped the
 * *entire* log table over the wire. Live entries still arrive on this page's
 * socket via `stores/live.ts`'s `system_log` handler regardless of route, so
 * nothing is missed between app open and a first visit to `/logs`.
 */
const live = useLiveStore()
const accounts = useAccountsStore()
const notifications = useNotificationStore()
const trading = useTradingStore()
const bots = useBotsStore()
const ui = useUiStore()
const connection = useConnectionStore()
const route = useRoute()

// The chart page wants the rail out of the way; leaving it collapses back to
// whatever the admin themselves chose. Driven from here rather than from the
// page, so the transition happens with the navigation instead of a frame later.
watch(
  () => String(route.name ?? '').split('___')[0] ?? '',
  (name) => ui.syncToRoute(name),
  { immediate: true },
)

onMounted(async () => {
  // Before anything else asks for data: the browser's own offline event is the
  // one signal that needs no request to fire.
  connection.bind()
  live.connect()
  await accounts.ensure()
  // Spec §6: balances must be current at all times, not current-when-clicked.
  accounts.startAutoRefresh()
  await notifications.hydrate()
  trading.loadPolicy()
  // The tab bar and rail badge count running bots on every page.
  bots.load()
})

onBeforeUnmount(() => {
  live.disconnect()
  accounts.stopAutoRefresh()
})
</script>

<template>
  <div class="min-h-[100dvh] flex bg-base">
    <AppSidebar />

    <div class="flex-1 flex flex-col min-w-0">
      <AppOfflineBanner />
      <AppTopbar />

      <!-- The tab bar is fixed, and it grows by the home-indicator inset on a
           notched phone. A flat 4.5rem cleared the bar but not the inset, which
           put the last row of every page under it. -->
      <main class="flex-1 min-w-0 pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-0">
        <slot />
      </main>
    </div>

    <AppToasts />
    <AppMobileNav />
  </div>
</template>
