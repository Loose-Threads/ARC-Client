// ====
// useUpdater — renderer-side state for the update card and sidebar badge.
//
// The main process owns the updater; this composable mirrors its status
// over the `updater-status` IPC channel and exposes the four actions the
// UI needs. State is module-scoped so the Settings card and the sidebar
// badge share one subscription instead of each opening their own.
// ====
import { computed, ref } from 'vue'
import { useElectronAPI } from './useElectronAPI'
import { debugLog } from './useDebugLog'

export type UpdateChannel = 'stable' | 'beta'

export type UpdaterState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error'
  | 'unsupported'

export interface UpdaterStatus {
  state: UpdaterState
  currentVersion: string
  channel: UpdateChannel
  availableVersion: string | null
  releaseNotes: string | null
  releaseDate: string | null
  percent: number
  bytesPerSecond: number
  transferred: number
  total: number
  message: string | null
  lastCheckedAt: string | null
}

const EMPTY_STATUS: UpdaterStatus = {
  state: 'idle',
  currentVersion: '',
  channel: 'stable',
  availableVersion: null,
  releaseNotes: null,
  releaseDate: null,
  percent: 0,
  bytesPerSecond: 0,
  transferred: 0,
  total: 0,
  message: null,
  lastCheckedAt: null
}

const status = ref<UpdaterStatus>({ ...EMPTY_STATUS })
const busy = ref(false)
// Set when the SERVER reports a newer release. The server is a nudge
// channel only — the actual download still comes from GitHub — so this is
// kept separate from `status` and used purely to prompt a check.
const serverNudge = ref<{ latestVersion: string; notesUrl: string | null } | null>(null)
let subscribed = false

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

export function useUpdater() {
  const api = useElectronAPI()

  if (!subscribed) {
    subscribed = true
    api.onUpdaterStatus((incoming: UpdaterStatus) => {
      if (!incoming || typeof incoming.state !== 'string') return
      status.value = { ...EMPTY_STATUS, ...incoming }
    })
    api.onUpdateAvailable((incoming: { latestVersion?: unknown; notesUrl?: unknown }) => {
      if (!incoming || typeof incoming.latestVersion !== 'string') return
      serverNudge.value = {
        latestVersion: incoming.latestVersion,
        notesUrl: typeof incoming.notesUrl === 'string' ? incoming.notesUrl : null
      }
      // The server only knows a version exists; the authoritative check is
      // still GitHub. Trigger one so the card shows a real download state.
      if (status.value.state === 'idle' || status.value.state === 'up-to-date') {
        void checkForUpdates()
      }
    })
    void api.updaterGetStatus().then((initial: UpdaterStatus) => {
      if (initial && typeof initial.state === 'string') {
        status.value = { ...EMPTY_STATUS, ...initial }
      }
    }).catch((err: unknown) => {
      debugLog(`Failed to read updater status: ${String(err)}`)
    })
  }

  const isBusy = computed(() => busy.value || status.value.state === 'checking' || status.value.state === 'downloading')
  const hasUpdate = computed(() => status.value.state === 'available' || status.value.state === 'downloaded')
  const canCheck = computed(() => status.value.state !== 'unsupported' && !isBusy.value)
  const progressLabel = computed(() => {
    if (status.value.state !== 'downloading') return ''
    const parts = [`${status.value.percent}%`]
    if (status.value.total > 0) {
      parts.push(`${formatBytes(status.value.transferred)} / ${formatBytes(status.value.total)}`)
    }
    if (status.value.bytesPerSecond > 0) {
      parts.push(`${formatBytes(status.value.bytesPerSecond)}/s`)
    }
    return parts.join(' · ')
  })

  async function checkForUpdates() {
    if (!canCheck.value) return
    busy.value = true
    try {
      const next = await api.updaterCheck()
      if (next) status.value = { ...EMPTY_STATUS, ...next }
    } catch (err) {
      debugLog(`Update check failed: ${String(err)}`)
    } finally {
      busy.value = false
    }
  }

  async function downloadUpdate() {
    if (isBusy.value) return
    busy.value = true
    try {
      const next = await api.updaterDownload()
      if (next) status.value = { ...EMPTY_STATUS, ...next }
    } catch (err) {
      debugLog(`Update download failed: ${String(err)}`)
    } finally {
      busy.value = false
    }
  }

  async function installUpdate() {
    try {
      await api.updaterInstall()
    } catch (err) {
      debugLog(`Update install failed: ${String(err)}`)
    }
  }

  async function setChannel(channel: UpdateChannel) {
    try {
      const next = await api.updaterSetChannel(channel)
      if (next) status.value = { ...EMPTY_STATUS, ...next }
    } catch (err) {
      debugLog(`Failed to set update channel: ${String(err)}`)
    }
  }

  async function openReleaseNotes() {
    const url = 'https://github.com/Loose-Threads/ARC-Client/releases'
    try {
      await api.updaterOpenReleaseNotes(url)
    } catch (err) {
      debugLog(`Failed to open release notes: ${String(err)}`)
    }
  }

  return {
    status,
    serverNudge,
    isBusy,
    hasUpdate,
    canCheck,
    progressLabel,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    setChannel,
    openReleaseNotes
  }
}
