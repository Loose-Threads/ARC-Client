import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useElectronAPI } from './useElectronAPI'
import { debugLog } from './useDebugLog'

/**
 * One row of the visitor roster, as the server sends it.
 *
 * Mirrors `PanelVisitor` in the main process. Every field is non-identifying by
 * construction — there is no IP, user agent, or account name to render even if
 * this component wanted to.
 */
export interface VisitorEntry {
  callsign: string
  panelId: string
  panelName: string
  connectedAt: number
  active: boolean
  durationSeconds: number
  interactions: number
}

/** One entry in the owner's ban list. */
export interface VisitorBan {
  id: number
  callsign: string | null
  createdAt: number
  expiresAt: number | null
  reason: string | null
}

const visitors = ref<VisitorEntry[]>([])
const bans = ref<VisitorBan[]>([])
const notifyMap = ref<Record<string, boolean>>({})
const loading = ref(false)
const lastError = ref<string | null>(null)
/** Callsigns with an in-flight action, so buttons disable individually. */
const pending = ref<Set<string>>(new Set())
let initialized = false

/** Seconds → `1h 04m` / `4m 12s` / `38s`. */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const remainder = seconds % 60
    return `${minutes}m ${String(remainder).padStart(2, '0')}s`
  }
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  return `${hours}h ${String(remainder).padStart(2, '0')}m`
}

/** `24h` / `3d` / `Permanent`. */
export function formatBanExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Permanent'
  const remainingMs = expiresAt - Date.now()
  if (remainingMs <= 0) return 'Expired'
  const hours = Math.ceil(remainingMs / 3_600_000)
  return hours <= 48 ? `${hours}h` : `${Math.ceil(hours / 24)}d`
}

export function useVisitorRoster() {
  const api = useElectronAPI()

  /**
   * Live visitors only, newest first.
   *
   * The roster also carries ended sessions (the 48-hour window), but the side
   * panel is about acting on who is here now — history is shown separately so
   * a "Disconnect" button never appears next to someone who already left.
   */
  const activeVisitors = computed(() =>
    visitors.value
      .filter((v) => v.active)
      .slice()
      .sort((a, b) => b.connectedAt - a.connectedAt)
  )

  /** Ended sessions inside the 48-hour window, newest first. */
  const recentVisitors = computed(() =>
    visitors.value
      .filter((v) => !v.active)
      .slice()
      .sort((a, b) => b.connectedAt - a.connectedAt)
  )

  const activeCount = computed(() => activeVisitors.value.length)

  function isNotifyEnabled(callsign: string): boolean {
    return notifyMap.value[callsign] === true
  }

  function isPending(callsign: string): boolean {
    return pending.value.has(callsign)
  }

  function markPending(callsign: string, value: boolean): void {
    if (value) pending.value.add(callsign)
    else pending.value.delete(callsign)
  }

  async function refresh(): Promise<void> {
    loading.value = true
    try {
      const result = await api.getVisitorRoster()
      if (result?.success && Array.isArray(result.visitors)) {
        visitors.value = result.visitors as VisitorEntry[]
        lastError.value = null
      } else if (result?.error) {
        lastError.value = String(result.error)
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
    }
  }

  async function loadNotifyMap(): Promise<void> {
    try {
      const result = await api.getVisitorNotify()
      if (result?.success && result.notify) {
        notifyMap.value = result.notify
      }
    } catch { /* opt-in state is cosmetic, never block the panel on it */ }
  }

  async function disconnectVisitor(callsign: string): Promise<boolean> {
    if (pending.value.has(callsign)) return false
    markPending(callsign, true)
    try {
      const result = await api.disconnectVisitor(callsign)
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not disconnect that visitor'
        return false
      }
      debugLog(`Disconnected visitor ${callsign}`)
      await refresh()
      return true
    } finally {
      markPending(callsign, false)
    }
  }

  async function banVisitor(callsign: string): Promise<boolean> {
    if (pending.value.has(callsign)) return false
    markPending(callsign, true)
    try {
      // 24 hours is the default and matches what the server clamps to. The
      // client never sends an identity — only the callsign it was shown.
      const result = await api.banVisitor(callsign, { durationHours: 24 })
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not ban that visitor'
        return false
      }
      debugLog(`Banned visitor ${callsign}`)
      await refresh()
      return true
    } finally {
      markPending(callsign, false)
    }
  }

  async function unbanVisitor(banId: number): Promise<boolean> {
    try {
      const result = await api.unbanVisitor(banId)
      if (!result?.success) {
        lastError.value = result?.error ?? 'Could not lift that ban'
        return false
      }
      await refresh()
      return true
    } catch (error: any) {
      lastError.value = error?.message ?? 'Could not lift that ban'
      return false
    }
  }

  async function setNotify(callsign: string, enabled: boolean): Promise<void> {
    const previous = notifyMap.value[callsign]
    // Optimistic: the toggle is a local preference, so it should not wait on
    // disk to feel responsive.
    if (enabled) notifyMap.value = { ...notifyMap.value, [callsign]: true }
    else {
      const next = { ...notifyMap.value }
      delete next[callsign]
      notifyMap.value = next
    }
    try {
      const result = await api.setVisitorNotify(callsign, enabled)
      if (!result?.success) {
        if (previous) notifyMap.value = { ...notifyMap.value, [callsign]: true }
        else {
          const next = { ...notifyMap.value }
          delete next[callsign]
          notifyMap.value = next
        }
      }
    } catch {
      if (previous) notifyMap.value = { ...notifyMap.value, [callsign]: true }
    }
  }

  let unsubscribe: (() => void) | null = null

  onMounted(async () => {
    if (!initialized) {
      initialized = true
      unsubscribe = api.onVisitorRosterUpdate((data: any) => {
        if (Array.isArray(data?.visitors)) {
          visitors.value = data.visitors as VisitorEntry[]
        }
      })
      await loadNotifyMap()
    }
    await refresh()
  })

  onUnmounted(() => {
    if (unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
  })

  return {
    visitors,
    activeVisitors,
    recentVisitors,
    activeCount,
    bans,
    notifyMap,
    loading,
    lastError,
    isNotifyEnabled,
    isPending,
    refresh,
    disconnectVisitor,
    banVisitor,
    unbanVisitor,
    setNotify
  }
}
