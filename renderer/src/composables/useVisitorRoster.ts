import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useElectronAPI } from './useElectronAPI'
import { debugLog } from './useDebugLog'

/**
 * One row of the visitor roster, as the server sends it.
 *
 * Mirrors `PanelVisitor` in the main process. Every field is non-identifying by
 * construction — there is no IP, user agent, or account name to render even if a
 * component wanted to.
 */
export interface VisitorEntry {
  callsign: string
  panelId: string
  panelName: string
  connectedAt: number
  active: boolean
  durationSeconds: number
  interactions: number
  /** The owner's own verdict on this connection, when they gave one. */
  verdict: 'good' | 'abusive' | null
}

/** One entry in the owner's ban list. */
export interface VisitorBan {
  id: number
  callsign: string | null
  createdAt: number
  expiresAt: number | null
  reason: string | null
}

/**
 * The owner-facing ban window, as configured by staff.
 *
 * The server is the authority: it clamps every request to `maxHours`
 * regardless of what the client asks for. These values exist so the UI can
 * label the confirm step honestly instead of hardcoding a duration that may
 * disagree with the server.
 */
export interface VisitorBanLimits {
  maxHours: number
  defaultHours: number
}

/** Seconds → `1h 04m` / `4m 12s` / `38s`. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (seconds < 3600) {
    return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  }
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** `24h` / `3d` / `Permanent`. */
export function formatBanExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Permanent'
  const remainingMs = expiresAt - Date.now()
  if (remainingMs <= 0) return 'Expired'
  const hours = Math.ceil(remainingMs / 3_600_000)
  return hours <= 48 ? `${hours}h` : `${Math.ceil(hours / 24)}d`
}

/**
 * Panel visitor roster.
 *
 * EVERY CALLER OWNS ITS OWN SUBSCRIPTION. An earlier version guarded the
 * `visitor-roster-update` listener behind a module-level `initialized` flag, so
 * only the first component to mount ever received pushes — every other instance
 * (and the same instance after a remount) showed whatever it loaded once and
 * never updated again. The flag is gone: each instance subscribes on mount and
 * unsubscribes on unmount.
 *
 * Notify opt-in is PER PANEL, not per callsign. A callsign belongs to a single
 * connection and is gone the moment that visitor leaves, so opting in to one was
 * a decision about a handle that was about to disappear — which is why the toggle
 * felt like it did nothing.
 */
/**
 * Roster state is SHARED across every component that asks for it.
 *
 * The roster is a property of the signed-in user, not of a component. When each
 * `PanelVisitors` instance owned its own copy, a dashboard with N panels ran N
 * independent poll timers against the same endpoint and each instance rendered
 * whatever its own last fetch happened to return — so two cards could disagree
 * about the same visitor, and a push that landed between two instances' polls
 * made the list flicker. One copy, one poll, one truth.
 */
const visitors = ref<VisitorEntry[]>([])
const bans = ref<VisitorBan[]>([])
/** Staff-configured ban window. Defaults match the server's own default. */
const banLimits = ref<VisitorBanLimits>({ maxHours: 1, defaultHours: 1 })
/** Panel id → whether new connections on that panel raise a notification. */
const notifyMap = ref<Record<string, boolean>>({})
const loading = ref(false)
/**
 * Whether a roster has ever been received.
 *
 * `loading` used to be set on EVERY refresh, including the 2-second poll, so a
 * panel with no visitors alternated between "Nobody is connected right now."
 * and "Loading…" for the whole time it was open. The empty state is a real
 * answer, not a pending one — once the server has told us the roster, the panel
 * should sit on that answer and only change when the answer changes.
 *
 * So `loading` now means "the first load has not finished yet". Background
 * polls never touch it.
 */
const hasLoaded = ref(false)
/** Guards against overlapping polls applying their responses out of order. */
let refreshInFlight = false
const lastError = ref<string | null>(null)
/** Callsigns with an in-flight action, so buttons disable individually. */
const pending = ref<Set<string>>(new Set())

/**
 * `serverNow - clientNow`, in ms.
 *
 * A live row's age is `serverNow - connectedAt`, but `connectedAt` is a
 * SERVER timestamp and the renderer only has its own clock. If the client
 * clock runs even a few seconds behind, the subtraction goes negative, the
 * duration clamps to 0, and the row sits at "0s" until enough real time
 * passes to cover the skew — which is exactly the "timer doesn't start for
 * ten seconds" symptom. Every roster payload carries `serverTime`, so the
 * offset is recomputed on each push and applied when rendering.
 */
const clockOffsetMs = ref(0)

/** The server's clock, as best we can tell from the last payload. */
function serverNow(): number {
  return Date.now() + clockOffsetMs.value
}

function applyServerTime(serverTime: unknown): void {
  const value = Number(serverTime)
  if (!Number.isFinite(value) || value <= 0) return
  clockOffsetMs.value = value - Date.now()
}

/**
 * How many components are currently using the roster.
 *
 * The subscription and the poll belong to the SHARED state, so they must
 * outlive any single component but still stop when the last one unmounts.
 */
let subscribers = 0
let unsubscribe: (() => void) | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

/**
 * How often the roster is re-fetched while the app is open.
 *
 * The server pushes on connect/disconnect, but the INTERACTION COUNTER only
 * moves when a parameter is set — and a visitor who is idle produces no
 * pushes at all. Without a poll the row's interaction count freezes until
 * something else happens to trigger a push, which is why it looked like the
 * numbers only changed when a menu opened.
 *
 * Two seconds rather than five: the roster is a small read on the server, and
 * the poll is the fallback that covers a missed push. At five seconds a
 * dropped push left a new visitor invisible long enough to look like the
 * timer had stalled.
 */
const ROSTER_POLL_MS = 2000

export function useVisitorRoster() {
  const api = useElectronAPI()

  const activeVisitors = computed(() =>
    visitors.value.filter((v) => v.active).slice().sort((a, b) => b.connectedAt - a.connectedAt)
  )
  const recentVisitors = computed(() =>
    visitors.value.filter((v) => !v.active).slice().sort((a, b) => b.connectedAt - a.connectedAt)
  )
  const activeCount = computed(() => activeVisitors.value.length)

  /** Live visitors for one panel, newest first. */
  function visitorsForPanel(panelId: string): VisitorEntry[] {
    return activeVisitors.value.filter((v) => v.panelId === panelId)
  }

  /** Ended sessions for one panel inside the 48-hour window. */
  function historyForPanel(panelId: string): VisitorEntry[] {
    return recentVisitors.value.filter((v) => v.panelId === panelId)
  }

  function isNotifyEnabled(panelId: string): boolean {
    return notifyMap.value[panelId] === true
  }

  function isPending(callsign: string): boolean {
    return pending.value.has(callsign)
  }

  function markPending(callsign: string, value: boolean): void {
    if (value) pending.value.add(callsign)
    else pending.value.delete(callsign)
  }

  async function loadNotifyMap(): Promise<void> {
    try {
      const result = await api.getVisitorNotify()
      if (result?.success && result.notify) {
        notifyMap.value = result.notify as Record<string, boolean>
      }
    } catch (error: any) {
      // Opt-in state is cosmetic — never block on it — but a silent failure
      // here is what made the toggle look inert, so it is at least recorded.
      debugLog(`Could not load visitor notify settings: ${error?.message ?? error}`, 'warn')
    }
  }

  async function refresh(): Promise<void> {
    // A poll that lands while the previous one is still in flight would let two
    // responses race: the older one can resolve last and overwrite the newer
    // roster with stale data. Skipping is correct here — the next tick is two
    // seconds away and the push channel covers anything urgent.
    if (refreshInFlight) return
    refreshInFlight = true
    // Only the first load shows a pending state. A background poll must not
    // blank out an answer the server already gave us.
    if (!hasLoaded.value) loading.value = true
    try {
      const result = await api.getVisitorRoster()
      if (result?.success && Array.isArray(result.visitors)) {
        visitors.value = result.visitors as VisitorEntry[]
        applyServerTime(result.serverTime)
        lastError.value = null
        hasLoaded.value = true
      } else if (result?.error) {
        lastError.value = String(result.error)
      }
      if (result?.banLimits) {
        const limits = result.banLimits as Partial<VisitorBanLimits>
        const maxHours = Number(limits.maxHours)
        const defaultHours = Number(limits.defaultHours)
        if (Number.isFinite(maxHours) && maxHours > 0) {
          banLimits.value = {
            maxHours,
            defaultHours: Number.isFinite(defaultHours) && defaultHours > 0
              ? Math.min(defaultHours, maxHours)
              : maxHours
          }
        }
      }
      const banResult = await api.getVisitorBans()
      if (banResult?.success && Array.isArray(banResult.bans)) {
        bans.value = banResult.bans as VisitorBan[]
      }
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not load visitors'
      debugLog(`Visitor roster refresh failed: ${lastError.value}`, 'error')
    } finally {
      loading.value = false
      refreshInFlight = false
    }
  }

  async function disconnectVisitor(callsign: string): Promise<boolean> {
    if (pending.value.has(callsign)) return false
    markPending(callsign, true)
    try {
      const result = await api.disconnectVisitor(callsign)
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not disconnect that visitor'
        debugLog(`Disconnect of ${callsign} failed: ${lastError.value}`, 'warn')
        return false
      }
      debugLog(`Disconnected visitor ${callsign}`)
      await refresh()
      return true
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not disconnect that visitor'
      debugLog(`Disconnect of ${callsign} threw: ${lastError.value}`, 'error')
      return false
    } finally {
      markPending(callsign, false)
    }
  }

  /**
   * Ban a visitor.
   *
   * The caller passes only the callsign; the server resolves who that is
   * against its own live socket map or the owner's own history rows.
   * Deliberately not wired to a bare one-click button — the UI funnels it
   * through a confirm step.
   *
   * The duration is a REQUEST. The server clamps it to the staff-configured
   * `panel_abuse.visitor_ban_max_hours` and measures the window from the
   * visitor's last connection, so a request for more than the policy allows
   * simply gets the policy.
   */
  async function banVisitor(callsign: string, durationHours?: number): Promise<boolean> {
    if (pending.value.has(callsign)) return false
    markPending(callsign, true)
    try {
      const hours = Number.isFinite(durationHours) ? Number(durationHours) : banLimits.value.defaultHours
      const result = await api.banVisitor(callsign, { durationHours: hours })
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not ban that visitor'
        debugLog(`Ban of ${callsign} failed: ${lastError.value}`, 'warn')
        return false
      }
      debugLog(`Banned visitor ${callsign} for ${hours}h`)
      await refresh()
      return true
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not ban that visitor'
      debugLog(`Ban of ${callsign} threw: ${lastError.value}`, 'error')
      return false
    } finally {
      markPending(callsign, false)
    }
  }

  async function unbanVisitor(banId: number): Promise<boolean> {
    try {
      const result = await api.unbanVisitor(banId)
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not lift that ban'
        debugLog(`Unban of ${banId} failed: ${lastError.value}`, 'warn')
        return false
      }
      debugLog(`Lifted visitor ban ${banId}`)
      await refresh()
      return true
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not lift that ban'
      debugLog(`Unban of ${banId} threw: ${lastError.value}`, 'error')
      return false
    }
  }

  /**
   * Turn notifications on or off for one panel.
   *
   * Reads the saved map back after writing rather than keeping an optimistic
   * local copy: the main process decides whether to notify, so a local guess that
   * disagrees with disk is exactly the "toggle does nothing" bug.
   */
  async function setNotify(panelId: string, enabled: boolean): Promise<void> {
    try {
      const result = await api.setVisitorNotify(panelId, enabled)
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not save the notification setting'
        debugLog(`Saving notify=${enabled} for ${panelId} failed: ${lastError.value}`, 'warn')
        return
      }
      debugLog(`Notify for panel ${panelId} set to ${enabled}`)
      await loadNotifyMap()
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not save the notification setting'
      debugLog(`Saving notify for ${panelId} threw: ${lastError.value}`, 'error')
    }
  }

  /**
   * Record the owner's verdict on one connection.
   *
   * A LABEL, not a moderation action — it never disconnects or bans anyone. The
   * server snapshots the connection's shape at verdict time, so the label stays
   * useful after the history row ages out.
   *
   * The roster is refreshed afterwards because the verdict is rendered on the
   * row, and the server is the authority on what was stored.
   */
  async function submitFeedback(
    callsign: string,
    verdict: 'good' | 'abusive',
    note?: string
  ): Promise<boolean> {
    if (pending.value.has(callsign)) return false
    markPending(callsign, true)
    // Light the button immediately. The round trip is a websocket hop plus a
    // roster rebuild, and waiting for it made the click look like it did
    // nothing. `refresh()` below reconciles with whatever the server stored,
    // so a rejected verdict corrects itself rather than sticking.
    const previous = visitors.value.find((v) => v.callsign === callsign)?.verdict ?? null
    visitors.value = visitors.value.map((v) =>
      v.callsign === callsign ? { ...v, verdict } : v
    )
    try {
      const result = await api.submitVisitorFeedback(callsign, verdict, note)
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not save the feedback'
        debugLog(`Feedback (${verdict}) for ${callsign} failed: ${lastError.value}`, 'warn')
        visitors.value = visitors.value.map((v) =>
          v.callsign === callsign ? { ...v, verdict: previous } : v
        )
        return false
      }
      debugLog(`Marked connection ${callsign} as ${verdict}`)
      await refresh()
      return true
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not save the feedback'
      debugLog(`Feedback (${verdict}) for ${callsign} threw: ${lastError.value}`, 'error')
      visitors.value = visitors.value.map((v) =>
        v.callsign === callsign ? { ...v, verdict: previous } : v
      )
      return false
    } finally {
      markPending(callsign, false)
    }
  }

  onMounted(async () => {
    subscribers += 1
    // The subscription and the poll are started once, by the first component
    // that needs them, and shared by every later one.
    if (subscribers === 1) {
      unsubscribe = api.onVisitorRosterUpdate((data: any) => {
        if (Array.isArray(data?.visitors)) {
          visitors.value = data.visitors as VisitorEntry[]
          applyServerTime(data?.serverTime)
        }
      })
      await loadNotifyMap()
      await refresh()
      pollTimer = setInterval(() => { void refresh() }, ROSTER_POLL_MS)
    }
  })

  onUnmounted(() => {
    subscribers = Math.max(0, subscribers - 1)
    if (subscribers > 0) return
    if (unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  })

  return {
    visitors,
    activeVisitors,
    recentVisitors,
    activeCount,
    visitorsForPanel,
    historyForPanel,
    bans,
    banLimits,
    notifyMap,
    loading,
    hasLoaded,
    lastError,
    isNotifyEnabled,
    isPending,
    serverNow,
    refresh,
    disconnectVisitor,
    banVisitor,
    unbanVisitor,
    setNotify,
    submitFeedback
  }
}
