import { ref, onMounted, onUnmounted } from 'vue'
import { useElectronAPI } from './useElectronAPI'

export type NotificationKind =
  | 'panel-connection'
  | 'panel-disconnection'
  | 'avatar-change'
  | 'server-notice'
  | 'info'
  | 'error'

export interface NotificationLogEntry {
  id: number
  title: string
  content: string
  timestamp?: number
  recordedAt?: string
  type: NotificationKind
  delivered?: string[]
}

export interface TargetStatus {
  enabled: boolean
  connected: boolean
}

export interface NotificationsConfig {
  sources: {
    panelConnections: boolean
    avatarChanges: boolean
    serverNotices: boolean
  }
  timeout: number
  opacity: number
  volume: number
  xsOverlay: { enabled: boolean; port: number }
  ovrToolkit: {
    enabled: boolean
    port: number
    wristNotification: boolean
    batteryReports: boolean
  }
}

export interface NotificationsStatus {
  enabled: boolean
  config: NotificationsConfig
  targets: { xsOverlay: TargetStatus; ovrToolkit: TargetStatus }
  notificationLog: NotificationLogEntry[]
}

const defaultConfig: NotificationsConfig = {
  sources: { panelConnections: true, avatarChanges: true, serverNotices: true },
  timeout: 5,
  opacity: 1,
  volume: 0.7,
  xsOverlay: { enabled: false, port: 42070 },
  ovrToolkit: { enabled: false, port: 11450, wristNotification: false, batteryReports: false }
}

const defaultStatus: NotificationsStatus = {
  enabled: false,
  config: defaultConfig,
  targets: {
    xsOverlay: { enabled: false, connected: false },
    ovrToolkit: { enabled: false, connected: false }
  },
  notificationLog: []
}

const MAX_LOG_ENTRIES = 50
const SAFETY_REFRESH_MS = 10000

export function useNotifications() {
  const api = useElectronAPI()
  const status = ref<NotificationsStatus>({ ...defaultStatus })
  const autostart = ref(false)
  const logs = ref<NotificationLogEntry[]>([])
  const testMessage = ref('')
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let unsubStatus: (() => void) | null = null
  let unsubNotification: (() => void) | null = null

  async function refreshStatus() {
    const s = await api.notificationsGetStatus()
    if (s) status.value = { ...defaultStatus, ...s }
  }
  async function refreshLogs() {
    try {
      const rows = (await api.notificationsGetLogs(MAX_LOG_ENTRIES)) || []
      logs.value = rows.map((row: any) => ({
        id: row.id,
        title: row.title,
        content: row.content,
        type: row.type,
        recordedAt: row.recorded_at,
        delivered: row.delivered ? String(row.delivered).split(',').filter(Boolean) : []
      }))
    } catch (e) {
      console.error('Failed to load notification log:', e)
    }
  }
  async function refreshAutostart() {
    const result = await api.notificationsGetAutostart()
    autostart.value = Boolean(result?.enabled)
  }
  async function toggle() {
    if (status.value.enabled) await api.notificationsStop()
    else await api.notificationsStart()
    await refreshStatus()
  }
  async function toggleAutostart() {
    await api.notificationsSetAutostart(!autostart.value)
    await refreshAutostart()
  }
  async function updateConfig(patch: Partial<NotificationsConfig>) {
    await api.notificationsUpdateConfig(patch)
    await refreshStatus()
  }
  async function sendTest(target: 'xsOverlay' | 'ovrToolkit') {
    testMessage.value = ''
    const result = await api.notificationsTest(target)
    testMessage.value = result?.success
      ? 'Test sent.'
      : `Could not send: ${result?.error || 'target not connected'}`
    await refreshLogs()
  }
  function startPolling() {
    stopPolling()
    pollTimer = setInterval(refreshStatus, SAFETY_REFRESH_MS)
  }
  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }
  onMounted(() => {
    void refreshStatus()
    void refreshAutostart()
    void refreshLogs()
    startPolling()
    unsubStatus = api.onNotificationsStatus((data: NotificationsStatus) => {
      status.value = { ...defaultStatus, ...data }
    })
    unsubNotification = api.onNotificationsNotification(() => { void refreshLogs() })
  })
  onUnmounted(() => {
    stopPolling()
    unsubStatus?.()
    unsubNotification?.()
    unsubStatus = null
    unsubNotification = null
  })
  return {
    status,
    autostart,
    logs,
    testMessage,
    toggle,
    toggleAutostart,
    updateConfig,
    sendTest,
    refreshStatus,
    refreshLogs
  }
}
