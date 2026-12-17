import { contextBridge, ipcRenderer } from 'electron'

// ── Whisper IPC payload types ──
//
// Subset of WhisperConfig that the renderer is allowed to update.
// Defined here (instead of imported from main/services/configManager.ts)
// because the preload script must stay runtime-only — pulling in the
// configManager pulls in electron + better-sqlite3, which would break
// the build context isolation boundary.
interface WhisperConfigUpdate {
  modelPath?: string | null
  inputDeviceId?: string | null
  inputGain?: number
  minInputLevel?: number
  minUtteranceMs?: number
  // Full command + category arrays are sent when the renderer
  // persists the Voice Commands section. Loosely typed because the
  // canonical WhisperCommand shape lives in the renderer + main
  // process, which cannot be imported here.
  commands?: unknown[]
  categories?: string[]
}

// Subscribe to a main-process channel and return an unsubscribe closure.
// Callers must use the returned function instead of removeAllListeners:
// removeAllListeners drops every subscriber on the channel, so one
// component unmounting would silently break any other component that
// listens to the same event.
function on(channel: string, callback: (data: any) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, data: any) => callback(data)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

// ── Demand-driven OSC streams ──
//
// The main process buffers osc-received / osc-forwarded / websocket-osc-data
// for the renderer. Those streams are high-frequency, so the main process
// only collects them while at least one renderer consumer is subscribed.
// Each stream is reference-counted here: the first subscriber tells main to
// start collecting, the last unsubscribe tells it to stop.
type OscStreamId = 'osc-received' | 'osc-forwarded' | 'websocket-osc-data'
const streamRefCounts = new Map<OscStreamId, number>()
function subscribeStream(stream: OscStreamId, channel: string, callback: (data: any) => void): () => void {
  const count = streamRefCounts.get(stream) ?? 0
  if (count === 0) {
    ipcRenderer.send('osc-stream:acquire', stream)
  }
  streamRefCounts.set(stream, count + 1)
  const unsubscribe = on(channel, callback)
  let released = false
  return () => {
    if (released) return
    released = true
    unsubscribe()
    const remaining = (streamRefCounts.get(stream) ?? 1) - 1
    if (remaining <= 0) {
      streamRefCounts.delete(stream)
      ipcRenderer.send('osc-stream:release', stream)
    } else {
      streamRefCounts.set(stream, remaining)
    }
  }
}

const api = {
  getConfig: () => ipcRenderer.invoke('get-config'),
  getServerConfig: () => ipcRenderer.invoke('get-server-config'),
  setConfig: (config: any) => ipcRenderer.invoke('set-config', config),
  getAppSettings: () => ipcRenderer.invoke('get-app-settings'),
  setAppSettings: (settings: any) => ipcRenderer.invoke('set-app-settings', settings),
  setForcedOscMode: (enabled: boolean) => ipcRenderer.invoke('set-forced-osc-mode', enabled),
  oscQueryGetDiscoveredVrchat: () => ipcRenderer.invoke('oscquery-get-discovered-vrchat'),
  oscQuerySelectVrchat: (ip: string | null) => ipcRenderer.invoke('oscquery-select-vrchat', ip),
  getWindowState: () => ipcRenderer.invoke('get-window-state'),
  setWindowState: (windowState: any) => ipcRenderer.invoke('set-window-state', windowState),
  enableOsc: () => ipcRenderer.invoke('enable-osc'),
  disableOsc: () => ipcRenderer.invoke('disable-osc'),
  getOscStatus: () => ipcRenderer.invoke('get-osc-status'),
  setOscForwarding: (enabled: boolean) => ipcRenderer.invoke('set-osc-forwarding', enabled),
  // WebSocket API
  connectServer: (credentials: any) => ipcRenderer.invoke('websocket-connect', credentials),
  disconnectServer: () => ipcRenderer.invoke('websocket-disconnect'),
  authenticate: (credentials: any) => ipcRenderer.invoke('websocket-connect', credentials),
  sendOsc: (data: any) => ipcRenderer.invoke('websocket-send-osc', data),
  sendOscLocal: (data: any) => ipcRenderer.invoke('osc-send-local', data),
  testWebSocketSend: () => ipcRenderer.invoke('websocket-test-send'),
  sendWebSocketMessage: (event: string, data: any) => ipcRenderer.invoke('websocket-send-message', event, data),
  getWebSocketStatus: () => ipcRenderer.invoke('websocket-get-status'),
  getWebSocketForwardingStatus: () => ipcRenderer.invoke('websocket-get-forwarding-status'),
  setWebSocketForwarding: (enabled: boolean) => ipcRenderer.invoke('websocket-set-forwarding', enabled),
  // Username storage API
  getLastUsername: () => ipcRenderer.invoke('get-last-username'),
  setLastUsername: (username: string) => ipcRenderer.invoke('set-last-username', username),
  // Password storage API
  getSavedPassword: () => ipcRenderer.invoke('get-saved-password'),
  setSavedPassword: (password: string) => ipcRenderer.invoke('set-saved-password', password),
  // OSC Query unsubscription API
  getOscQueryUnsubscriptions: () => ipcRenderer.invoke('get-oscquery-unsubscriptions'),
  addOscQueryUnsubscription: (path: string) => ipcRenderer.invoke('add-oscquery-unsubscription', path),
  removeOscQueryUnsubscription: (path: string) => ipcRenderer.invoke('remove-oscquery-unsubscription', path),
  // Server-managed blocklist/suppression query API
  getServerBlocklist: () => ipcRenderer.invoke('get-server-blocklist'),
  getServerSuppressions: () => ipcRenderer.invoke('get-server-suppressions'),
  getHardcodedUnsubscriptions: () => ipcRenderer.invoke('get-hardcoded-unsubscriptions'),
  requestUnsuppress: (address: string) => ipcRenderer.invoke('request-unsuppress', address),
  clearAllSuppressions: () => ipcRenderer.invoke('clear-all-suppressions'),
  setPanelState: (kind: string, value: boolean) => ipcRenderer.invoke('panel-state-set', kind, value),
  // Panel visitor moderation (owner-scoped)
  getVisitorRoster: () => ipcRenderer.invoke('visitor-roster-get'),
  disconnectVisitor: (callsign: string) => ipcRenderer.invoke('visitor-disconnect', callsign),
  banVisitor: (callsign: string, options?: any) => ipcRenderer.invoke('visitor-ban', callsign, options),
  getVisitorBans: () => ipcRenderer.invoke('visitor-bans-get'),
  unbanVisitor: (banId: number) => ipcRenderer.invoke('visitor-unban', banId),
  submitVisitorFeedback: (callsign: string, verdict: 'good' | 'abusive', note?: string) => ipcRenderer.invoke('visitor-feedback', callsign, verdict, note),
  getVisitorFeedback: () => ipcRenderer.invoke('visitor-feedback-get'),
  getVisitorNotify: () => ipcRenderer.invoke('visitor-notify-get'),
  setVisitorNotify: (callsign: string, enabled: boolean) => ipcRenderer.invoke('visitor-notify-set', callsign, enabled),
  // OSC Query status and control
  getOscQueryStatus: () => ipcRenderer.invoke('get-oscquery-status'),
  oscQueryForceReconnect: () => ipcRenderer.invoke('oscquery-force-reconnect'),
  oscQueryResetAll: () => ipcRenderer.invoke('oscquery-reset-all'),
  // HypeRate API
  hyperateGetStatus: () => ipcRenderer.invoke('hyperate-get-status'),
  hyperateStart: () => ipcRenderer.invoke('hyperate-start'),
  hyperateStop: () => ipcRenderer.invoke('hyperate-stop'),
  hyperateAddTracker: (deviceId: string, deviceName: string | null = null) => ipcRenderer.invoke('hyperate-add-tracker', deviceId, deviceName),
  hyperateRemoveTracker: (deviceId: string) => ipcRenderer.invoke('hyperate-remove-tracker', deviceId),
  hyperateGetTrackers: () => ipcRenderer.invoke('hyperate-get-trackers'),
  hyperateSetPrimary: (deviceId: string) => ipcRenderer.invoke('hyperate-set-primary', deviceId),
  hyperateUpdateTrackerName: (deviceId: string, newName: string) => ipcRenderer.invoke('hyperate-update-tracker-name', deviceId, newName),
  hyperateUpdateTrackerState: (deviceId: string, enabled: boolean) => ipcRenderer.invoke('hyperate-update-tracker-state', deviceId, enabled),
  hyperateGetAutostart: () => ipcRenderer.invoke('hyperate-get-autostart'),
  hyperateSetAutostart: (enabled: boolean) => ipcRenderer.invoke('hyperate-set-autostart', enabled),
  // HypeRate History API
  hyperateGetHistory: (trackerId: string, fromMs: number, toMs: number, maxPoints?: number) => ipcRenderer.invoke('hyperate-get-history', trackerId, fromMs, toMs, maxPoints),
  hyperateGetStats: (trackerId: string, fromMs: number, toMs: number) => ipcRenderer.invoke('hyperate-get-stats', trackerId, fromMs, toMs),
  hyperateGetHistoryConfig: () => ipcRenderer.invoke('hyperate-get-history-config'),
  hyperateSetHistoryConfig: (config: { retentionDays: number }) => ipcRenderer.invoke('hyperate-set-history-config', config),
  hyperateGetCaptureRate: () => ipcRenderer.invoke('hyperate-get-capture-rate'),
  hyperateSetCaptureRate: (config: { rateMs: number }) => ipcRenderer.invoke('hyperate-set-capture-rate', config),
  // Whisper API (Vosk removed — Whisper is the only speech-recognition engine)
  whisperGetStatus: () => ipcRenderer.invoke('whisper-get-status'),
  whisperPreflight: () => ipcRenderer.invoke('whisper-preflight'),
  whisperStart: () => ipcRenderer.invoke('whisper-start'),
  whisperStop: () => ipcRenderer.invoke('whisper-stop'),
  whisperGetConfig: () => ipcRenderer.invoke('whisper-get-config'),
  whisperDownloadModel: () => ipcRenderer.invoke('whisper-download-model'),
  whisperSetInputDevice: (deviceId: string | null) => ipcRenderer.invoke('whisper-set-input-device', deviceId),
  whisperGetAutostart: () => ipcRenderer.invoke('whisper-get-autostart'),
  whisperSetAutostart: (enabled: boolean) => ipcRenderer.invoke('whisper-set-autostart', enabled),
  whisperSendAudio: (chunk: ArrayBuffer, sampleRate: number, level: number) =>
    ipcRenderer.send('whisper-audio-chunk', chunk, sampleRate, level),
  whisperUpdateConfig: (config: WhisperConfigUpdate) => ipcRenderer.invoke('whisper-update-config', config),
  // OSCLeash API
  oscleashGetStatus: () => ipcRenderer.invoke('oscleash-get-status'),
  oscleashStart: () => ipcRenderer.invoke('oscleash-start'),
  oscleashStop: () => ipcRenderer.invoke('oscleash-stop'),
  oscleashGetConfig: () => ipcRenderer.invoke('oscleash-get-config'),
  oscleashUpdateConfig: (config: any) => ipcRenderer.invoke('oscleash-update-config', config),
  oscleashGetAutostart: () => ipcRenderer.invoke('oscleash-get-autostart'),
  oscleashSetAutostart: (enabled: boolean) => ipcRenderer.invoke('oscleash-set-autostart', enabled),
  // OscGoesBrrr API
  ogbGetStatus: () => ipcRenderer.invoke('ogb-get-status'),
  ogbStart: () => ipcRenderer.invoke('ogb-start'),
  ogbStop: () => ipcRenderer.invoke('ogb-stop'),
  ogbGetDevices: () => ipcRenderer.invoke('ogb-get-devices'),
  ogbGetConfig: () => ipcRenderer.invoke('ogb-get-config'),
  ogbUpdateConfig: (config: any) => ipcRenderer.invoke('ogb-update-config', config),
  ogbUpdateDeviceBinding: (deviceId: string, binding: any) => ipcRenderer.invoke('ogb-update-device-binding', deviceId, binding),
  ogbUpdateIntifaceConfig: (config: any) => ipcRenderer.invoke('ogb-update-intiface-config', config),
  ogbGetAutostart: () => ipcRenderer.invoke('ogb-get-autostart'),
  ogbSetAutostart: (enabled: boolean) => ipcRenderer.invoke('ogb-set-autostart', enabled),
  // Encryption API
  encryptData: (plaintext: string) => ipcRenderer.invoke('encrypt-data', plaintext),
  decryptData: (encryptedData: string) => ipcRenderer.invoke('decrypt-data', encryptedData),
  // VRChat API
  vrchatApiGetStatus: () => ipcRenderer.invoke('vrchatapi-get-status'),
  vrchatApiLogin: (credentials: any) => ipcRenderer.invoke('vrchatapi-login', credentials),
  vrchatApiVerify2FA: (data: any) => ipcRenderer.invoke('vrchatapi-verify-2fa', data),
  vrchatApiLogout: () => ipcRenderer.invoke('vrchatapi-logout'),
  vrchatApiRestoreSession: () => ipcRenderer.invoke('vrchatapi-restore-session'),
  vrchatApiGetStats: () => ipcRenderer.invoke('vrchatapi-get-stats'),
  vrchatApiSearchUsers: (query: string, limit?: number) => ipcRenderer.invoke('vrchatapi-search-users', query, limit),
  vrchatApiGetFriends: () => ipcRenderer.invoke('vrchatapi-get-friends'),
  // AutoStatus API
  autoStatusGetConfig: () => ipcRenderer.invoke('autostatus-get-config'),
  autoStatusGetStatus: () => ipcRenderer.invoke('autostatus-get-status'),
  autoStatusSetPreset: (preset: any) => ipcRenderer.invoke('autostatus-set-preset', preset),
  autoStatusDeletePreset: (id: string) => ipcRenderer.invoke('autostatus-delete-preset', id),
  autoStatusTestPreset: (id: string) => ipcRenderer.invoke('autostatus-test-preset', id),
  autoStatusAddSchedule: (entry: any) => ipcRenderer.invoke('autostatus-add-schedule', entry),
  autoStatusUpdateSchedule: (entryId: string, updates: any) => ipcRenderer.invoke('autostatus-update-schedule', entryId, updates),
  autoStatusDeleteSchedule: (entryId: string) => ipcRenderer.invoke('autostatus-delete-schedule', entryId),
  autoStatusUpdateSettings: (settings: any) => ipcRenderer.invoke('autostatus-update-settings', settings),
  autoStatusGetAutostart: () => ipcRenderer.invoke('autostatus-get-autostart'),
  autoStatusSetAutostart: (enabled: boolean) => ipcRenderer.invoke('autostatus-set-autostart', enabled),
  // Auto-Inviter API
  autoInviterGetStatus: () => ipcRenderer.invoke('autoinviter-get-status'),
  autoInviterGetLocation: () => ipcRenderer.invoke('autoinviter-get-location'),
  autoInviterUpdateConfig: (patch: any) => ipcRenderer.invoke('autoinviter-update-config', patch),
  autoInviterClearLog: () => ipcRenderer.invoke('autoinviter-clear-log'),
  autoInviterGetAutostart: () => ipcRenderer.invoke('autoinviter-get-autostart'),
  autoInviterSetAutostart: (enabled: boolean) => ipcRenderer.invoke('autoinviter-set-autostart', enabled),
  // Calendar API
  calendarFetch: () => ipcRenderer.invoke('calendar-fetch'),
  calendarGetStatus: () => ipcRenderer.invoke('calendar-get-status'),
  // OpenShock API
  openShockGetStatus: () => ipcRenderer.invoke('openshock-get-status'),
  openShockStart: (apiToken: string) => ipcRenderer.invoke('openshock-start', apiToken),
  openShockStop: () => ipcRenderer.invoke('openshock-stop'),
  openShockClearSavedToken: () => ipcRenderer.invoke('openshock-clear-saved-token'),
  openShockListShockers: () => ipcRenderer.invoke('openshock-list-shockers'),
  openShockListSharedShockers: () => ipcRenderer.invoke('openshock-list-shockers-shared'),
  openShockCreateShareLink: (shockerId: string, permissions: { shock: boolean; vibrate: boolean; sound: boolean; live: boolean }, limits: { intensity: number; duration: number }) => ipcRenderer.invoke('openshock-create-share-link', shockerId, permissions, limits),
  openShockSendControl: (shocks: Array<{ id: string; type: string; intensity?: number; duration?: number }>) => ipcRenderer.invoke('openshock-send-control', shocks),
  openShockPauseShocker: (shockerId: string, pause: boolean) => ipcRenderer.invoke('openshock-pause-shocker', shockerId, pause),
  openShockListShares: (shockerId: string) => ipcRenderer.invoke('openshock-list-shares', shockerId),
  openShockDeleteShare: (shockerId: string, sharedWithUserId: string) => ipcRenderer.invoke('openshock-delete-share', shockerId, sharedWithUserId),
  openShockPauseShare: (shockerId: string, sharedWithUserId: string, pause: boolean) => ipcRenderer.invoke('openshock-pause-share', shockerId, sharedWithUserId, pause),
  openShockListTokens: () => ipcRenderer.invoke('openshock-list-tokens'),
  openShockCreateToken: (name: string, permissions: Record<string, boolean>) => ipcRenderer.invoke('openshock-create-token', name, permissions),
  openShockDeleteToken: (tokenId: string) => ipcRenderer.invoke('openshock-delete-token', tokenId),
  openShockGetLogs: (shockerId: string, page?: number, size?: number) => ipcRenderer.invoke('openshock-get-logs', shockerId, page, size),
  openShockGetControlLogs: (limit?: number, offset?: number) => ipcRenderer.invoke('openshock-get-control-logs', limit, offset),
  openShockLogin: (email: string, password: string) => ipcRenderer.invoke('openshock-login', email, password),
  openShockLogout: () => ipcRenderer.invoke('openshock-logout'),
  openShockGetLoginStatus: () => ipcRenderer.invoke('openshock-get-login-status'),
  openShockClearSavedCredentials: () => ipcRenderer.invoke('openshock-clear-saved-credentials'),
  // XS Overlay API
  arcLinkStart: () => ipcRenderer.invoke('arclink-start'),
  arcLinkStop: () => ipcRenderer.invoke('arclink-stop'),
  arcLinkGetStatus: () => ipcRenderer.invoke('arclink-get-status'),
  // Notifications API
  notificationsGetStatus: () => ipcRenderer.invoke('notifications-get-status'),
  notificationsStart: () => ipcRenderer.invoke('notifications-start'),
  notificationsStop: () => ipcRenderer.invoke('notifications-stop'),
  notificationsUpdateConfig: (config: any) => ipcRenderer.invoke('notifications-update-config', config),
  notificationsTest: (target: 'xsOverlay' | 'ovrToolkit') => ipcRenderer.invoke('notifications-test', target),
  notificationsGetAutostart: () => ipcRenderer.invoke('notifications-get-autostart'),
  notificationsSetAutostart: (enabled: boolean) => ipcRenderer.invoke('notifications-set-autostart', enabled),
  notificationsGetLogs: (limit?: number, offset?: number) => ipcRenderer.invoke('notifications-get-logs', limit, offset),
  // VRChat account linking
  sendVRChatLink: (vrchatUserId: string, vrchatUsername: string) => ipcRenderer.invoke('send-vrchat-link', vrchatUserId, vrchatUsername),
  checkVRChatLink: () => ipcRenderer.invoke('check-vrchat-link'),
  // Feedback API
  sendFeedback: (feedbackData: any) => ipcRenderer.invoke('send-feedback', feedbackData),
  getClientVersion: () => ipcRenderer.invoke('get-client-version'),
  // Debug/Diagnostics API
  getDebugStats: () => ipcRenderer.invoke('get-debug-stats'),
  clearDebugLogs: () => ipcRenderer.invoke('clear-debug-logs'),
  getMemoryStats: () => ipcRenderer.invoke('get-memory-stats'),
  forceMemoryCleanup: () => ipcRenderer.invoke('force-memory-cleanup'),
  // Error logging
  logRendererError: (error: any, context: any) => ipcRenderer.invoke('log-renderer-error', error, context),
  logRendererConsoleError: (args: any, context: any) => ipcRenderer.invoke('log-renderer-console-error', args, context),
  // Event listeners. Every on* method returns an unsubscribe closure —
  // call it on unmount instead of removeAllListeners.
  //
  // The three high-frequency OSC streams go through subscribeStream so the
  // main process only collects them while a consumer is mounted.
  onOscReceived: (callback: (data: any) => void) => subscribeStream('osc-received', 'osc-received', callback),
  onOscForwarded: (callback: (data: any) => void) => subscribeStream('osc-forwarded', 'osc-forwarded', callback),
  onOscReceivedBatch: (callback: (data: any) => void) => subscribeStream('osc-received', 'osc-received-batch', callback),
  onOscForwardedBatch: (callback: (data: any) => void) => subscribeStream('osc-forwarded', 'osc-forwarded-batch', callback),
  onMemoryPressure: (callback: (data: any) => void) => on('memory-pressure', callback),
  onOscServerStatus: (callback: (data: any) => void) => on('osc-server-status', callback),
  onOscQueryStatus: (callback: (data: any) => void) => on('oscquery-status', callback),
  onParameterBlocklistUpdated: (callback: (data: any) => void) => on('parameter-blocklist-updated', callback),
  onParametersSuppressed: (callback: (data: any) => void) => on('parameters-suppressed', callback),
  onParametersUnsuppressed: (callback: (data: any) => void) => on('parameters-unsuppressed', callback),
  onUnsuppressDenied: (callback: (data: any) => void) => on('unsuppress-denied', callback),
  onVRChatConnectionStatus: (callback: (data: any) => void) => on('vrchat-connection-status', callback),
  onOscFlowStatus: (callback: (data: any) => void) => on('osc-flow-status', callback),
  onWebSocketStatus: (callback: (data: any) => void) => on('websocket-status', callback),
  onWebSocketError: (callback: (data: any) => void) => on('websocket-error', callback),
  onWebSocketAuthenticated: (callback: (data: any) => void) => on('websocket-authenticated', callback),
  onWebSocketOscData: (callback: (data: any) => void) => subscribeStream('websocket-osc-data', 'websocket-osc-data', callback),
  onWebSocketAvatarChange: (callback: (data: any) => void) => on('websocket-avatar-change', callback),
  onWebSocketAvatarStateConfirmed: (callback: (data: any) => void) => on('websocket-avatar-state-confirmed', callback),
  onVrchatAvatarChange: (callback: (data: any) => void) => on('vrchat-avatar-change', callback),
  onWebSocketParameterUpdate: (callback: (data: any) => void) => on('websocket-parameter-update', callback),
  onWebSocketServerMessage: (callback: (data: any) => void) => on('websocket-server-message', callback),
  onWebSocketPanelConnectionsUpdate: (callback: (data: any) => void) => on('websocket-panel-connections-update', callback),
  onVisitorRosterUpdate: (callback: (data: any) => void) => on('websocket-visitor-roster-update', callback),
  onAppSettings: (callback: (data: any) => void) => on('app-settings', callback),
  onOSCLeashMovement: (callback: (data: any) => void) => on('oscleash-movement-data', callback),
  onOSCLeashStatusUpdate: (callback: (data: any) => void) => on('oscleash-status-update', callback),
  onHyperateUpdate: (callback: (data: any) => void) => on('hyperate-update', callback),
  onWhisperUpdate: (callback: (data: any) => void) => on('whisper-update', callback),
  onWhisperCaptureControl: (callback: (data: any) => void) => on('whisper-capture-control', callback),
  onWhisperLevel: (callback: (level: number) => void) => on('whisper-level', callback),
  onOgbStatusUpdate: (callback: (data: any) => void) => on('ogb-status-update', callback),
  onAutoStatusUpdate: (callback: (data: any) => void) => on('autostatus-update', callback),
  onAutoInviterUpdate: (callback: (data: any) => void) => on('autoinviter-update', callback),
  onNotificationsStatus: (callback: (data: any) => void) => on('notifications-status', callback),
  onNotificationsNotification: (callback: (data: any) => void) => on('notifications-notification', callback),
  onVRChatPipelineEvent: (callback: (data: any) => void) => on('vrchatapi-pipeline-event', callback),
  onSplashProgress: (callback: (data: any) => void) => on('splash-progress', callback),
  onNoticeBanner: (callback: (data: any) => void) => on('notice-banner', callback),
  onTelemetryChanged: (callback: (data: any) => void) => on('telemetry-changed', callback),
  // Shell and clipboard API for VRC Timeline
  openExternal: (url: string) => ipcRenderer.invoke('shell-open-external', url),
  clipboardWriteText: (text: string) => ipcRenderer.invoke('clipboard-write-text', text),
  // Crash report — read by the in-app modal after an automatic restart
  crashReportGet: () => ipcRenderer.invoke('crash-report:get'),
  crashReportClear: () => ipcRenderer.invoke('crash-report:clear'),
  crashReportSubmit: () => ipcRenderer.invoke('crash-report:submit'),
  // Updater
  updaterGetStatus: () => ipcRenderer.invoke('updater-get-status'),
  updaterCheck: () => ipcRenderer.invoke('updater-check'),
  updaterDownload: () => ipcRenderer.invoke('updater-download'),
  updaterInstall: () => ipcRenderer.invoke('updater-install'),
  updaterSetChannel: (channel: 'stable' | 'beta') => ipcRenderer.invoke('updater-set-channel', channel),
  updaterOpenReleaseNotes: (url: string) => ipcRenderer.invoke('updater-open-release-notes', url),
  updaterReleaseHistory: (limit?: number) => ipcRenderer.invoke('updater-release-history', limit),
  onUpdaterStatus: (callback: (data: any) => void) => on('updater-status', callback),
  onUpdateAvailable: (callback: (data: any) => void) => on('update-available', callback),
  // Data directory
  dataDirGet: () => ipcRenderer.invoke('data-dir-get'),
  dataDirIsFirstRun: () => ipcRenderer.invoke('data-dir-is-first-run'),
  dataDirAcceptDefault: () => ipcRenderer.invoke('data-dir-accept-default'),
  dataDirChoose: () => ipcRenderer.invoke('data-dir-choose'),
  dataDirRelocate: (target: string) => ipcRenderer.invoke('data-dir-relocate', target),
  dataDirOpen: () => ipcRenderer.invoke('data-dir-open'),
  // Active page telemetry
  setActivePage: (page: string) => ipcRenderer.send('set-active-page', page)
}
contextBridge.exposeInMainWorld('electronAPI', api)
export type ElectronAPI = typeof api
