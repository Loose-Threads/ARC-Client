// ====
// SettingsPage state factory — sibling script module for SettingsPage.vue.
// Owns the custom-server URL draft, pending log level, debug/memory stats
// display state, and their load/apply handlers.
// Shared state lives in composables/useSettings.ts.
// Call createSettingsPageState() once from <script setup>.
// ====
import { ref, watch } from 'vue'
import {
  useSettings,
  type ThemePreset,
  type Density,
  type FontScale
} from '../composables/useSettings'
import { useUpdater, type UpdateChannel } from '../composables/useUpdater'
import { useNotifications } from '../composables/useNotifications'
import { useOscStatus } from '../composables/useOscStatus'
import { useElectronAPI } from '../composables/useElectronAPI'

const PRESET_OPTIONS: Array<{ value: ThemePreset; label: string; description: string }> = [
  { value: 'original', label: 'Original', description: 'Flat slate with classic blue accent' },
  { value: 'aurora', label: 'Aurora Soft', description: 'Clean, friendly, modern flat' },
  { value: 'gothic', label: 'Gothic Crimson', description: 'Velvet blacks with deep crimson accents' },
  { value: 'gothic-purple', label: 'Gothic Purple', description: 'Deep violet, glossy, dark cathedral' },
  { value: 'terminal', label: 'Terminal Mono', description: 'Amber HUD / monospace' }
]

const DENSITY_OPTIONS: Array<{ value: Density; label: string }> = [
  { value: 'compact', label: 'Compact' },
  { value: 'default', label: 'Default' },
  { value: 'comfortable', label: 'Comfortable' }
]

const FONT_SCALE_OPTIONS: Array<{ value: FontScale; label: string }> = [
  { value: 'compact', label: 'Small' },
  { value: 'default', label: 'Default' },
  { value: 'large', label: 'Large' }
]

export function createSettingsPageState() {
  const {
    serverUrl, activeServer, logLevel,
    switchToServer,
    updateCustomServerUrl, updateLogLevel,
    getDebugStats, getMemoryStats, forceMemoryCleanup, clearDebugLogs,
    appearance,
    setPreset, setDensity, setFontScale,
    setAccent, setRadiusScale, setReducedMotion
  } = useSettings()
  const customUrl = ref('')
  const pendingLogLevel = ref<'info' | 'warn' | 'error'>('info')
  const debugStats = ref<any>(null)
  const memoryStats = ref<any>(null)
  const accentInput = ref(appearance.value.accent || '#3498db')
  const radiusInput = ref(appearance.value.radiusScale ?? 1)
  const {
    status: updaterStatus,
    isBusy: updaterBusy,
    hasUpdate: updaterHasUpdate,
    canCheck: updaterCanCheck,
    progressLabel: updaterProgressLabel,
    releaseHistory,
    releaseHistoryLoading,
    releaseHistoryError,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    setChannel: setUpdateChannel,
    openReleaseNotes,
    loadReleaseHistory
  } = useUpdater()
  const {
    status: notificationsStatus,
    autostart: notificationsAutostart,
    logs: notificationLogs,
    testMessage: notificationTestMessage,
    toggle: toggleNotifications,
    toggleAutostart: toggleNotificationsAutostart,
    updateConfig: updateNotificationsConfig,
    sendTest: sendNotificationTest
  } = useNotifications()
  // Forced OSC Mode lives here rather than on the OSC page: it is a diagnostic
  // escape hatch for when OSCQuery discovery misbehaves, not part of normal
  // configuration. The composable is shared, so mounting it here does not
  // duplicate any IPC listeners.
  const { forcedOscMode, forcedOscModeError, setForcedOscMode } = useOscStatus()
  const notificationLogOpen = ref(false)
  const dataDir = ref('')
  const dataDirBusy = ref(false)
  const dataDirMessage = ref('')
  const api = useElectronAPI()
  void api.dataDirGet().then((dir: string) => {
    dataDir.value = dir ?? ''
  }).catch(() => { /* non-fatal: the card just shows an empty path */ })
  async function handleChooseDataDir() {
    if (dataDirBusy.value) return
    dataDirBusy.value = true
    dataDirMessage.value = ''
    try {
      const result = await api.dataDirChoose()
      if (!result?.ok || !result.path) return
      const confirmed = window.confirm(
        `Move your ARC-OSC Client data to:\n\n${result.path}\n\n` +
        'Your settings, database and models will be copied there and the client will restart. ' +
        'The old folder is left untouched.'
      )
      if (!confirmed) return
      dataDirMessage.value = 'Copying your data…'
      const moved = await api.dataDirRelocate(result.path)
      if (moved?.ok) {
        dataDirMessage.value = 'Data copied. Restarting…'
      } else {
        dataDirMessage.value = moved?.error || 'Could not move the data folder.'
      }
    } catch (err) {
      dataDirMessage.value = `Could not move the data folder: ${String(err)}`
    } finally {
      dataDirBusy.value = false
    }
  }
  async function handleOpenDataDir() {
    try {
      await api.dataDirOpen()
    } catch { /* opening the folder is best-effort */ }
  }
  async function handleUpdateChannelChange(e: Event) {
    await setUpdateChannel((e.target as HTMLSelectElement).value as UpdateChannel)
  }

  /* ── Patch notes ──────────────────────────────────────────────
     Collapsed by default and loaded lazily: the history is a GitHub API
     call, so a user who never opens it should not pay for it on every
     visit to Settings. */
  const patchNotesOpen = ref(false)
  async function togglePatchNotes() {
    patchNotesOpen.value = !patchNotesOpen.value
    if (patchNotesOpen.value) await loadReleaseHistory()
  }
  function formatReleaseDate(iso: string): string {
    const when = new Date(iso)
    if (Number.isNaN(when.getTime())) return ''
    return when.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  }
  watch(serverUrl, (value) => {
    customUrl.value = value
  }, { immediate: true })
  watch(logLevel, (value) => {
    pendingLogLevel.value = value === 'warning' ? 'warn' : (value as 'info' | 'warn' | 'error')
  }, { immediate: true })
  watch(appearance, (value) => {
    accentInput.value = value.accent || '#3498db'
    radiusInput.value = value.radiusScale ?? 1
  }, { deep: true })
  async function handleCustomServer() {
    const url = customUrl.value.trim()
    if (!url) return
    await updateCustomServerUrl(url)
  }
  async function handleUpdateApplicationSettings() {
    await updateLogLevel(pendingLogLevel.value)
  }
  async function loadDebugStats() {
    debugStats.value = await getDebugStats()
  }
  async function loadMemoryStats() {
    memoryStats.value = await getMemoryStats()
  }
  async function handlePresetChange(e: Event) {
    await setPreset((e.target as HTMLSelectElement).value as ThemePreset)
  }
  async function handleDensityChange(e: Event) {
    await setDensity((e.target as HTMLSelectElement).value as Density)
  }
  async function handleFontScaleChange(e: Event) {
    await setFontScale((e.target as HTMLSelectElement).value as FontScale)
  }
  async function handleAccentChange(e: Event) {
    const v = (e.target as HTMLInputElement).value
    accentInput.value = v
    await setAccent(v)
  }
  async function handleResetAccent() {
    accentInput.value = ''
    await setAccent('')
  }
  async function handleRadiusChange(e: Event) {
    const v = Number((e.target as HTMLInputElement).value)
    radiusInput.value = v
    await setRadiusScale(v)
  }
  async function handleReducedMotionChange(e: Event) {
    await setReducedMotion((e.target as HTMLInputElement).checked)
  }
  type SourceKey = 'panelConnections' | 'avatarChanges' | 'serverNotices'
  async function toggleNotificationSource(key: SourceKey) {
    const sources = notificationsStatus.value.config.sources
    await updateNotificationsConfig({ sources: { ...sources, [key]: !sources[key] } })
  }
  async function toggleNotificationTarget(target: 'xsOverlay' | 'ovrToolkit') {
    const current = notificationsStatus.value.config[target]
    await updateNotificationsConfig({ [target]: { ...current, enabled: !current.enabled } })
  }
  async function toggleOvrOption(key: 'wristNotification' | 'batteryReports') {
    const current = notificationsStatus.value.config.ovrToolkit
    await updateNotificationsConfig({ ovrToolkit: { ...current, [key]: !current[key] } })
  }
  async function handleNotificationSlider(key: 'timeout' | 'opacity' | 'volume', e: Event) {
    await updateNotificationsConfig({ [key]: Number((e.target as HTMLInputElement).value) })
  }
  async function handleNotificationPort(target: 'xsOverlay' | 'ovrToolkit', e: Event) {
    const port = Number((e.target as HTMLInputElement).value)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return
    const current = notificationsStatus.value.config[target]
    if (port === current.port) return
    await updateNotificationsConfig({ [target]: { ...current, port } })
  }
  function notificationTargetLabel(target: 'xsOverlay' | 'ovrToolkit'): string {
    const t = notificationsStatus.value.targets[target]
    const name = target === 'xsOverlay' ? 'XSOverlay' : 'OVR Toolkit'
    if (!t.enabled) return `${name} — off`
    return t.connected ? `${name} — connected` : `${name} — waiting for app`
  }
  function notificationStatusText(): string {
    const s = notificationsStatus.value
    if (!s.enabled) return 'Stopped'
    const { xsOverlay, ovrToolkit } = s.targets
    if (!xsOverlay.enabled && !ovrToolkit.enabled) return 'Running — no target enabled'
    const connected = [xsOverlay, ovrToolkit].filter(t => t.enabled && t.connected).length
    const enabled = [xsOverlay, ovrToolkit].filter(t => t.enabled).length
    if (connected === 0) return 'Running — waiting for overlay app'
    return `Running — ${connected}/${enabled} target(s) connected`
  }
  function notificationStatusClass(): string {
    const s = notificationsStatus.value
    if (!s.enabled) return 'status-disconnected'
    const anyConnected = s.targets.xsOverlay.connected || s.targets.ovrToolkit.connected
    return anyConnected ? 'status-connected' : 'status-connecting'
  }
  function notificationIcon(type: string): string {
    switch (type) {
      case 'panel-connection': return '\uD83D\uDD17'
      case 'panel-disconnection': return '\uD83D\uDD13'
      case 'avatar-change': return '\uD83D\uDC64'
      case 'server-notice': return '\uD83D\uDCE3'
      case 'error': return '\u26A0\uFE0F'
      default: return '\u2139\uFE0F'
    }
  }
  function notificationTime(entry: { recordedAt?: string; timestamp?: number }): string {
    if (entry.recordedAt) return entry.recordedAt
    return entry.timestamp ? new Date(entry.timestamp).toLocaleString() : ''
  }
  return {
    serverUrl,
    activeServer,
    logLevel,
    switchToServer,
    forceMemoryCleanup,
    clearDebugLogs,
    customUrl,
    pendingLogLevel,
    debugStats,
    memoryStats,
    handleCustomServer,
    handleUpdateApplicationSettings,
    loadDebugStats,
    loadMemoryStats,
    /* Diagnostics — Forced OSC Mode */
    forcedOscMode,
    forcedOscModeError,
    setForcedOscMode,
    /* Updater */
    updaterStatus,
    updaterBusy,
    updaterHasUpdate,
    updaterCanCheck,
    updaterProgressLabel,
    releaseHistory,
    releaseHistoryLoading,
    releaseHistoryError,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    openReleaseNotes,
    loadReleaseHistory,
    patchNotesOpen,
    togglePatchNotes,
    formatReleaseDate,
    handleUpdateChannelChange,
    /* Data directory */
    dataDir,
    dataDirBusy,
    dataDirMessage,
    handleChooseDataDir,
    handleOpenDataDir,
    /* Notifications */
    notificationsStatus,
    notificationsAutostart,
    notificationLogs,
    notificationLogOpen,
    notificationTestMessage,
    toggleNotifications,
    toggleNotificationsAutostart,
    toggleNotificationSource,
    toggleNotificationTarget,
    toggleOvrOption,
    handleNotificationSlider,
    handleNotificationPort,
    sendNotificationTest,
    notificationTargetLabel,
    notificationStatusText,
    notificationStatusClass,
    notificationIcon,
    notificationTime,
    /* Appearance additions */
    appearance,
    PRESET_OPTIONS,
    DENSITY_OPTIONS,
    FONT_SCALE_OPTIONS,
    accentInput,
    radiusInput,
    handlePresetChange,
    handleDensityChange,
    handleFontScaleChange,
    handleAccentChange,
    handleResetAccent,
    handleRadiusChange,
    handleReducedMotionChange
  }
}
