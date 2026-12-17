import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import debug from './debugger'
import { encryptData, decryptData, decryptDataWithMigration } from './encryption'

interface AppSettings {
  enableWebSocketForwarding: boolean
  forcedOscMode: boolean
  selectedVRChatIp?: string | null
  hyperateAutostart: boolean
  whisperAutostart: boolean
  oscleashAutostart: boolean
  ogbAutostart: boolean
  oscAutostart: boolean
  notificationsAutostart: boolean
  autoInviterAutostart: boolean
  autoStatusAutostart: boolean
  theme: string
  lastUsername: string
  savedPassword: string
  snowEnabled: boolean
  savedOpenShockToken: string
  savedOpenShockSessionCookie: string
  savedOpenShockPassword: string
  openShockSessionUsername: string
  savedHyperateApiKey: string
  updateChannel?: 'stable' | 'beta'
  // Theme preset, density, font scale, accent and motion preference. Owned by
  // the renderer, which is the only side that knows the shape; the main
  // process stores it opaquely so adding a theme needs no change here.
  appearance?: Record<string, unknown>
  [key: string]: unknown
}

interface WindowState {
  width: number
  height: number
  x: number | undefined
  y: number | undefined
  maximized: boolean
}

interface HyperateConfig {
  primaryTracker: string | null
  trackers: string[]
  trackerNames: Record<string, string>
  trackerStates: Record<string, boolean>
  // -1 means keep heart-rate history forever. Heart-rate samples are tiny
  // (three integers per row), so unlimited is the sane default.
  retentionDays: number
  captureRateMs: number
  [key: string]: unknown
}

export interface WhisperCommandParam {
  address: string
  type: 'f' | 'i' | 'bool' | 's'
  value: string | number | boolean
  reverseValue?: string | number | boolean | null
  // 'normal' sends the value in one step. 'gradual' ramps a numeric parameter
  // from the opposite value to the target over `durationMs`, so a light or
  // blend shape eases instead of snapping.
  mode?: 'normal' | 'gradual'
  // Ramp length for 'gradual'. Clamped to GRADUAL_MAX_MS when fired.
  durationMs?: number
  // Offset into the command timeline (ms) before this parameter fires. Lets a
  // command stagger a float ramp and a bool switch across one utterance.
  startMs?: number
  // When the command extracts a value from the transcript, this parameter
  // takes the extracted value instead of its configured one.
  useExtractedValue?: boolean
}

export interface WhisperSpokenValue {
  // What the user says after the phrase, e.g. "big" or "five".
  key: string
  // The number to send when that key is heard.
  value: number
}

export interface WhisperCommand {
  id: string
  name: string
  phrase: string
  reversePhrase?: string
  matchType: 'exact' | 'contains'
  enabled: boolean
  category?: string
  // Capture a number (digits or spoken words) from the utterance and use it
  // as the value for parameters flagged with useExtractedValue.
  extractValue?: boolean
  // Legacy per-command spoken keys. New configs store them globally on
  // WhisperConfig.spokenValues; this stays readable so old configs migrate.
  spokenValues?: WhisperSpokenValue[]
  // When true the command is timeline-based: parameters fire at their own
  // startMs within durationMs (the dope-sheet view). When false the command is
  // normal and every parameter fires immediately.
  timeline?: boolean
  // Total timeline length (ms) for a timeline command.
  durationMs?: number
  parameters: WhisperCommandParam[]
}

export interface WhisperConfig {
  modelPath: string | null
  inputDeviceId: string | null
  minInputLevel: number
  inputGain: number
  minUtteranceMs: number
  categories: string[]
  // Global spoken keys shared by every command. The phrase comes first, then
  // the key, so "set my scale big" maps "big" to whatever number is configured.
  spokenValues?: WhisperSpokenValue[]
  commands: WhisperCommand[]
  [key: string]: unknown
}

interface DirectionalParameters {
  Z_Positive_Param: string
  Z_Negative_Param: string
  X_Positive_Param: string
  X_Negative_Param: string
  Y_Positive_Param: string
  Y_Negative_Param: string
}

interface OscLeashConfig {
  RunDeadzone: number
  WalkDeadzone: number
  StrengthMultiplier: number
  UpDownCompensation: number
  UpDownDeadzone: number
  ActiveDelay: number
  InactiveDelay: number
  Logging: boolean
  PhysboneParameters: string[]
  DirectionalParameters: DirectionalParameters
  [key: string]: unknown
}

interface VRChatAPIConfig {
  enabled: boolean
  authToken: string | null
  twoFactorToken: string | null
  [key: string]: unknown
}

interface OscGoesbrrrConfig {
  enabled: boolean
  intifaceAddress: string
  intifacePort: number
  intifaceWss: boolean
  devices: unknown[]
  audioEnabled: boolean
  audioMultiplier: number
  maxLevelParam: string | null
  [key: string]: unknown
}

interface AutoStatusSettings {
  cooldownSeconds: number
  timeFormat: string
  alwaysAllowOverride?: boolean
  returnToInitial?: boolean
  prioritySource?: 'schedule' | 'manual'
}

interface AutoStatusConfig {
  presets: unknown[]
  schedule: unknown[]
  settings: AutoStatusSettings
  [key: string]: unknown
}

interface AutoInviterConfig {
  enabled: boolean
  onInviteRequest: 'off' | 'invite' | 'decline'
  onInvite: 'off' | 'decline'
  listMode: 'whitelist' | 'blacklist'
  playerIds: string[]
  onlyWhenJoinMe: boolean
  requireConfirmedLocation: boolean
  cooldownSeconds: number
  /** Send a VRChat invite message when accepting a request. */
  acceptMessageEnabled: boolean
  acceptInviteRequestMessage: string
  /** Send a VRChat response message when declining. */
  declineMessageEnabled: boolean
  declineInviteRequestMessage: string
  declineInviteMessage: string
  /** Only answer while the instance has fewer than this many players. */
  onlyBelowPlayerCountEnabled: boolean
  onlyBelowPlayerCount: number
  [key: string]: unknown
}

export interface NotificationTargetConfig {
  enabled: boolean
  port: number
}
export interface OvrToolkitConfig extends NotificationTargetConfig {
  wristNotification: boolean
  batteryReports: boolean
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
  xsOverlay: NotificationTargetConfig
  ovrToolkit: OvrToolkitConfig
  [key: string]: unknown
}
interface OpenShockConfig {
  [key: string]: unknown
}
interface AppConfig {
  legacyOscPort: number
  targetOscPort: number
  targetOscAddress: string
  oscQueryBindAddress: string
  additionalOscConnections: unknown[]
  websocketServerUrl: string
  logLevel: string
  appSettings: AppSettings
  oscQueryUnsubscriptions: string[]
  windowState: WindowState
  hyperate: HyperateConfig
  whisper: WhisperConfig
  oscleash: OscLeashConfig
  vrchatapi: VRChatAPIConfig
  oscgoesbrrr: OscGoesbrrrConfig
  autostatus: AutoStatusConfig
  autoinviter: AutoInviterConfig
  notifications: NotificationsConfig
  /**
   * Per-callsign visitor notification opt-in.
   *
   * Keyed by callsign and defaulting to absent (off). Deliberately NOT part of
   * `NotificationsConfig`: that object is the overlay transport settings, while
   * this is per-connection consent, and it is written far more often.
   */
  panelVisitorNotify: Record<string, boolean>
  openshock: OpenShockConfig
  configVersion: number
  [key: string]: unknown
}

class ConfigManager {
  configFile: string
  defaultConfig: AppConfig
  config: AppConfig
  private relocating = false
  /**
   * Freeze config writes while the profile is being copied to a new data
   * folder. The cached configFile still names the old path, so any write
   * during the move would be lost.
   */
  setRelocating(value: boolean): void {
    this.relocating = value
  }
  constructor() {
    this.configFile = path.join(app.getPath('userData'), 'config.json')
    this.defaultConfig = {
      legacyOscPort: 9001,
      targetOscPort: 9000,
      targetOscAddress: '127.0.0.1',
      oscQueryBindAddress: '0.0.0.0',
      additionalOscConnections: [],
      websocketServerUrl: 'wss://arcosc.app:48255',
      logLevel: 'info',
      appSettings: {
        enableWebSocketForwarding: false,
        forcedOscMode: false,
        hyperateAutostart: false,
        whisperAutostart: false,
        oscleashAutostart: false,
        ogbAutostart: false,
        oscAutostart: false,
        notificationsAutostart: false,
        autoInviterAutostart: false,
        autoStatusAutostart: false,
        theme: 'light',
        lastUsername: '',
        savedPassword: '',
        snowEnabled: false,
        savedOpenShockToken: '',
        savedOpenShockSessionCookie: '',
        savedOpenShockPassword: '',
        openShockSessionUsername: '',
        savedHyperateApiKey: ''
      },
      oscQueryUnsubscriptions: [],
      windowState: {
        width: 1200,
        height: 800,
        x: undefined,
        y: undefined,
        maximized: false
      },
      // HypeRate configuration
      hyperate: {
        primaryTracker: null,
        trackers: [],
        trackerNames: {},
        trackerStates: {},
        retentionDays: -1,
        captureRateMs: 2000
      },
      // Whisper configuration
      whisper: {
        modelPath: null,
        inputDeviceId: null,
        minInputLevel: 1,
        inputGain: 1,
        minUtteranceMs: 350,
        categories: [],
        commands: []
      },
      // OSCLeash configuration
      oscleash: {
        RunDeadzone: 0.70,
        WalkDeadzone: 0.15,
        StrengthMultiplier: 1.2,
        UpDownCompensation: 1.0,
        UpDownDeadzone: 0.5,
        ActiveDelay: 20,
        InactiveDelay: 500,
        Logging: false,
        PhysboneParameters: ["Leash"],
        DirectionalParameters: {
          Z_Positive_Param: "Leash_Z+",
          Z_Negative_Param: "Leash_Z-",
          X_Positive_Param: "Leash_X+",
          X_Negative_Param: "Leash_X-",
          Y_Positive_Param: "Leash_Y+",
          Y_Negative_Param: "Leash_Y-"
        }
      },
      // VRChat API configuration
      vrchatapi: {
        enabled: false,
        authToken: null,
        twoFactorToken: null
      },
      // OscGoesBrrr configuration
      oscgoesbrrr: {
        enabled: false,
        intifaceAddress: '127.0.0.1',
        intifacePort: 12345,
        intifaceWss: false,
        devices: [],
        audioEnabled: false,
        audioMultiplier: 1.0,
        maxLevelParam: null
      },
      // AutoStatus configuration
      autostatus: {
        presets: [],
        schedule: [],
        settings: {
          cooldownSeconds: 10,
          timeFormat: '24h',
          alwaysAllowOverride: false,
          returnToInitial: false,
          prioritySource: 'schedule'
        }
      },
      // Auto-Inviter configuration
      autoinviter: {
        enabled: false,
        onInviteRequest: 'invite',
        onInvite: 'off',
        listMode: 'whitelist',
        playerIds: [],
        onlyWhenJoinMe: false,
        requireConfirmedLocation: true,
        cooldownSeconds: 60,
        acceptMessageEnabled: false,
        acceptInviteRequestMessage: '',
        declineMessageEnabled: false,
        declineInviteRequestMessage: '',
        declineInviteMessage: '',
        onlyBelowPlayerCountEnabled: false,
        onlyBelowPlayerCount: 2
      },
      notifications: {
        sources: {
          panelConnections: true,
          avatarChanges: true,
          serverNotices: true
        },
        timeout: 5,
        opacity: 1,
        volume: 0.7,
        xsOverlay: { enabled: false, port: 42070 },
        ovrToolkit: {
          enabled: false,
          port: 11450,
          wristNotification: false,
          batteryReports: false
        }
      },
      // Per-callsign visitor notification opt-in. Empty means "off for
      // everyone", which is the default the owner should get.
      panelVisitorNotify: {},
      // OpenShock configuration
      openshock: {},
      // Version for future migration support
      configVersion: 1
    }
    this.config = { ...this.defaultConfig }
    debug.info(`Config file path: ${this.configFile}`)
    this.loadConfig()
    this.migrateEncryptedSecrets()
  }
  loadConfig(): AppConfig {
    try {
      if (fs.existsSync(this.configFile)) {
        const data = fs.readFileSync(this.configFile, 'utf8')
        const loadedConfig = JSON.parse(data)
        this.config = { ...this.defaultConfig, ...loadedConfig }
        debug.info(`Config loaded from ${this.configFile}`)
        return this.config
      } else {
        debug.info('No config file found, using default config')
        this.saveConfig()
        return this.config
      }
    } catch (error) {
      debug.logError(`Error loading config: ${(error as Error).message}`)
      return this.defaultConfig
    }
  }
  saveConfig(): boolean {
    if (this.relocating) {
      // During a data-folder move the cached configFile still points at the
      // OLD directory. Writing there would land changes the new profile
      // never sees, so refuse instead of silently losing them.
      debug.warn('Config save skipped: data folder relocation in progress')
      return false
    }
    try {
      const userDataDir = path.dirname(this.configFile)
      if (!fs.existsSync(userDataDir)) {
        fs.mkdirSync(userDataDir, { recursive: true })
        debug.info(`Created directory: ${userDataDir}`)
      }
      fs.writeFileSync(this.configFile, JSON.stringify(this.config, null, 2), 'utf8')
      debug.info(`Config saved to ${this.configFile}`)
      return true
    } catch (error) {
      debug.logError(`Error saving config: ${(error as Error).message}`)
      return false
    }
  }
  /**
   * Re-encrypt any secret that was written with a legacy key material
   * (pre data-relocation builds). Runs once at startup; a value that
   * already decrypts with the current key is left untouched, so this is
   * idempotent and costs nothing after the first successful pass.
   */
  migrateEncryptedSecrets(): number {
    const settings = this.config.appSettings
    if (!settings) return 0
    const fields = [
      'savedPassword',
      'savedOpenShockToken',
      'savedOpenShockSessionCookie',
      'savedOpenShockPassword',
      'savedHyperateApiKey'
    ] as const
    let migrated = 0
    for (const field of fields) {
      const stored = settings[field]
      if (typeof stored !== 'string' || !stored) continue
      const result = decryptDataWithMigration(stored)
      if (result.migrated) {
        settings[field] = result.migrated
        migrated++
      }
    }
    if (migrated > 0) {
      debug.info(`Re-encrypted ${migrated} stored secret(s) with the current key`)
      this.saveConfig()
    }
    return migrated
  }
  getConfig(): AppConfig {
    return { ...this.config }
  }
  updateConfig(newConfig: Partial<AppConfig>): boolean {
    // Merge new config with existing config
    this.config = { ...this.config, ...newConfig }
    return this.saveConfig()
  }
  getServerConfig(): {
    legacyOscPort: number
    targetOscPort: number
    targetOscAddress: string
    oscQueryBindAddress: string
    additionalOscConnections: unknown[]
    websocketServerUrl: string
    oscQueryUnsubscriptions: string[]
    appSettings: Partial<AppSettings>
  } {
    return {
      legacyOscPort: this.config.legacyOscPort || 9001,
      targetOscPort: this.config.targetOscPort,
      targetOscAddress: this.config.targetOscAddress,
      oscQueryBindAddress: this.config.oscQueryBindAddress || '0.0.0.0',
      additionalOscConnections: this.config.additionalOscConnections || [],
      websocketServerUrl: this.config.websocketServerUrl,
      oscQueryUnsubscriptions: this.config.oscQueryUnsubscriptions || [],
      appSettings: this.config.appSettings || {}
    }
  }
  getAppSettings(): AppSettings {
    return {
      logLevel: this.config.logLevel || 'info',
      enableWebSocketForwarding: this.config.appSettings?.enableWebSocketForwarding || false,
      forcedOscMode: this.config.appSettings?.forcedOscMode || false,
      selectedVRChatIp: this.config.appSettings?.selectedVRChatIp ?? null,
      hyperateAutostart: this.config.appSettings?.hyperateAutostart || false,
      whisperAutostart: this.config.appSettings?.whisperAutostart || false,
      oscleashAutostart: this.config.appSettings?.oscleashAutostart || false,
      ogbAutostart: this.config.appSettings?.ogbAutostart || false,
      oscAutostart: this.config.appSettings?.oscAutostart || false,
      notificationsAutostart: this.config.appSettings?.notificationsAutostart || false,
      autoInviterAutostart: this.config.appSettings?.autoInviterAutostart || false,
      autoStatusAutostart: this.config.appSettings?.autoStatusAutostart || false,
      theme: this.config.appSettings?.theme || 'light',
      lastUsername: this.config.appSettings?.lastUsername || '',
      savedPassword: this.config.appSettings?.savedPassword || '',
      snowEnabled: this.config.appSettings?.snowEnabled ?? false,
      savedOpenShockToken: this.config.appSettings?.savedOpenShockToken || '',
      savedOpenShockSessionCookie: this.config.appSettings?.savedOpenShockSessionCookie || '',
      savedOpenShockPassword: this.config.appSettings?.savedOpenShockPassword || '',
      openShockSessionUsername: this.config.appSettings?.openShockSessionUsername || '',
      savedHyperateApiKey: this.config.appSettings?.savedHyperateApiKey || '',
      updateChannel: this.config.appSettings?.updateChannel === 'beta' ? 'beta' : 'stable',
      appearance: this.config.appSettings?.appearance
    }
  }
  updateAppSettings(settings: Partial<AppSettings> & { logLevel?: string }): boolean {
    this.config.logLevel = settings.logLevel ?? this.config.logLevel
    if (!this.config.appSettings) {
      this.config.appSettings = {} as AppSettings
    }
    if (settings.enableWebSocketForwarding !== undefined) {
      this.config.appSettings.enableWebSocketForwarding = settings.enableWebSocketForwarding
    }
    if (settings.forcedOscMode !== undefined) {
      this.config.appSettings.forcedOscMode = settings.forcedOscMode
    }
    if (settings.selectedVRChatIp !== undefined) {
      this.config.appSettings.selectedVRChatIp = settings.selectedVRChatIp
    }
    if (settings.hyperateAutostart !== undefined) {
      this.config.appSettings.hyperateAutostart = settings.hyperateAutostart
    }
    if (settings.whisperAutostart !== undefined) {
      this.config.appSettings.whisperAutostart = settings.whisperAutostart
    }
    if (settings.oscleashAutostart !== undefined) {
      this.config.appSettings.oscleashAutostart = settings.oscleashAutostart
    }
    if (settings.ogbAutostart !== undefined) {
      this.config.appSettings.ogbAutostart = settings.ogbAutostart
    }
    if (settings.oscAutostart !== undefined) {
      this.config.appSettings.oscAutostart = settings.oscAutostart
    }
    if (settings.notificationsAutostart !== undefined) {
      this.config.appSettings.notificationsAutostart = settings.notificationsAutostart
    }
    if (settings.autoInviterAutostart !== undefined) {
      this.config.appSettings.autoInviterAutostart = settings.autoInviterAutostart
    }
    if (settings.autoStatusAutostart !== undefined) {
      this.config.appSettings.autoStatusAutostart = settings.autoStatusAutostart
    }
    if (settings.theme !== undefined) {
      this.config.appSettings.theme = settings.theme
    }
    if (settings.lastUsername !== undefined) {
      this.config.appSettings.lastUsername = settings.lastUsername
    }
    if (settings.savedPassword !== undefined) {
      this.config.appSettings.savedPassword = settings.savedPassword
    }
    if (settings.snowEnabled !== undefined) {
      this.config.appSettings.snowEnabled = settings.snowEnabled
    }
    if (settings.updateChannel === 'stable' || settings.updateChannel === 'beta') {
      this.config.appSettings.updateChannel = settings.updateChannel
    }
    if (settings.appearance !== undefined) {
      // Stored opaquely: the renderer owns the shape, so a new theme or
      // appearance field persists without a change here.
      this.config.appSettings.appearance = settings.appearance
    }
    debug.info(`Final app settings`)
    const saveResult = this.saveConfig()
    debug.info(`Config save result: ${saveResult}`)
    return saveResult
  }
  getWindowState(): WindowState {
    return {
      width: this.config.windowState?.width || 1200,
      height: this.config.windowState?.height || 800,
      x: this.config.windowState?.x,
      y: this.config.windowState?.y,
      maximized: this.config.windowState?.maximized || false
    }
  }
  updateWindowState(windowState: Partial<WindowState>): boolean {
    if (!this.config.windowState) {
      this.config.windowState = {} as WindowState
    }
    this.config.windowState = {
      ...this.config.windowState,
      ...windowState
    }
    debug.info(`Window state updated: ${JSON.stringify(this.config.windowState)}`)
    return this.saveConfig()
  }
  getSavedPassword(): string {
    const encryptedPassword = this.config.appSettings?.savedPassword || ''
    if (!encryptedPassword) return ''
    
    const decrypted = decryptData(encryptedPassword)
    if (!decrypted) {
      debug.warn('Failed to decrypt saved password, clearing stored value')
      this.setSavedPassword('')
      return ''
    }
    
    return decrypted
  }
  setSavedPassword(password: string): boolean {
    if (!this.config.appSettings) {
      this.config.appSettings = {} as AppSettings
    }
    
    if (!password) {
      this.config.appSettings.savedPassword = ''
      debug.info('Saved password cleared in configuration')
      return this.saveConfig()
    }
    
    const encrypted = encryptData(password)
    if (!encrypted) {
      debug.error('Failed to encrypt password')
      return false
    }
    
    this.config.appSettings.savedPassword = encrypted
    debug.info('Saved password updated (encrypted) in configuration')
    return this.saveConfig()
  }
  getSavedHyperateApiKey(): string {
    const encrypted = this.config.appSettings?.savedHyperateApiKey || ''
    if (!encrypted) return ''
    const decrypted = decryptData(encrypted)
    if (!decrypted) {
      debug.warn('Failed to decrypt saved HypeRate API key, clearing stored value')
      this.setSavedHyperateApiKey('')
      return ''
    }
    return decrypted
  }
  setSavedHyperateApiKey(apiKey: string): boolean {
    if (!this.config.appSettings) {
      this.config.appSettings = {} as AppSettings
    }
    if (!apiKey) {
      this.config.appSettings.savedHyperateApiKey = ''
      debug.info('Saved HypeRate API key cleared')
      return this.saveConfig()
    }
    const encrypted = encryptData(apiKey)
    if (!encrypted) {
      debug.error('Failed to encrypt HypeRate API key')
      return false
    }
    this.config.appSettings.savedHyperateApiKey = encrypted
    debug.info('Saved HypeRate API key (encrypted)')
    return this.saveConfig()
  }
  getSavedOpenShockToken(): string {
    const encrypted = this.config.appSettings?.savedOpenShockToken || ''
    if (!encrypted) return ''
    const decrypted = decryptData(encrypted)
    if (!decrypted) {
      debug.warn('Failed to decrypt saved OpenShock token, clearing stored value')
      this.setSavedOpenShockToken('')
      return ''
    }
    return decrypted
  }
  setSavedOpenShockToken(token: string): boolean {
    if (!this.config.appSettings) {
      this.config.appSettings = {} as AppSettings
    }
    if (!token) {
      this.config.appSettings.savedOpenShockToken = ''
      debug.info('Saved OpenShock token cleared')
      return this.saveConfig()
    }
    const encrypted = encryptData(token)
    if (!encrypted) {
      debug.error('Failed to encrypt OpenShock token')
      return false
    }
    this.config.appSettings.savedOpenShockToken = encrypted
    debug.info('Saved OpenShock token (encrypted)')
    return this.saveConfig()
  }
  getSavedOpenShockSessionCookie(): string {
    const encrypted = this.config.appSettings?.savedOpenShockSessionCookie || ''
    if (!encrypted) return ''
    const decrypted = decryptData(encrypted)
    if (!decrypted) {
      debug.warn('Failed to decrypt saved OpenShock session cookie, clearing stored value')
      this.setSavedOpenShockSessionCookie('')
      return ''
    }
    return decrypted
  }
  setSavedOpenShockSessionCookie(cookie: string): boolean {
    if (!this.config.appSettings) { this.config.appSettings = {} as AppSettings }
    if (!cookie) {
      this.config.appSettings.savedOpenShockSessionCookie = ''
      debug.info('Saved OpenShock session cookie cleared')
      return this.saveConfig()
    }
    const encrypted = encryptData(cookie)
    if (!encrypted) { debug.error('Failed to encrypt OpenShock session cookie'); return false }
    this.config.appSettings.savedOpenShockSessionCookie = encrypted
    debug.info('Saved OpenShock session cookie (encrypted)')
    return this.saveConfig()
  }
  getSavedOpenShockPassword(): string {
    const encrypted = this.config.appSettings?.savedOpenShockPassword || ''
    if (!encrypted) return ''
    const decrypted = decryptData(encrypted)
    if (!decrypted) {
      debug.warn('Failed to decrypt saved OpenShock password, clearing stored value')
      this.setSavedOpenShockPassword('')
      return ''
    }
    return decrypted
  }
  setSavedOpenShockPassword(password: string): boolean {
    if (!this.config.appSettings) { this.config.appSettings = {} as AppSettings }
    if (!password) {
      this.config.appSettings.savedOpenShockPassword = ''
      debug.info('Saved OpenShock password cleared')
      return this.saveConfig()
    }
    const encrypted = encryptData(password)
    if (!encrypted) { debug.error('Failed to encrypt OpenShock password'); return false }
    this.config.appSettings.savedOpenShockPassword = encrypted
    debug.info('Saved OpenShock password (encrypted)')
    return this.saveConfig()
  }
  getOpenShockSessionUsername(): string {
    return this.config.appSettings?.openShockSessionUsername || ''
  }
  setOpenShockSessionUsername(username: string): boolean {
    if (!this.config.appSettings) { this.config.appSettings = {} as AppSettings }
    this.config.appSettings.openShockSessionUsername = username
    return this.saveConfig()
  }
  getHyperateConfig(): HyperateConfig {
    if (!this.config.hyperate) {
      this.config.hyperate = {
        primaryTracker: null,
        trackers: [],
        trackerNames: {},
        trackerStates: {},
        retentionDays: -1,
        captureRateMs: 2000
      }
    }
    return { ...this.config.hyperate }
  }
  updateHyperateConfig(hyperateConfig: Partial<HyperateConfig>): boolean {
    if (!this.config.hyperate) {
      this.config.hyperate = {} as HyperateConfig
    }
    this.config.hyperate = {
      ...this.config.hyperate,
      ...hyperateConfig
    }
    debug.info('HypeRate config updated in configuration manager')
    return this.saveConfig()
  }
  // Vosk removed — legacy vosk config keys in userdata/config.json are
  // silently ignored (no getter/setter needed). They won't be re-saved and
  // will fall off naturally on the next config write.
  getWhisperConfig(): WhisperConfig {
    const stored = (this.config.whisper || {}) as Partial<WhisperConfig>
    this.config.whisper = {
      modelPath: stored.modelPath ?? null,
      inputDeviceId: stored.inputDeviceId ?? null,
      // 0 used to mean "gate disabled", which left the gate permanently
      // open and delayed transcription to the 30s max-utterance cap.
      // Clamp legacy 0 values up to the 1% floor on read.
      minInputLevel: typeof stored.minInputLevel === 'number' ? Math.max(1, stored.minInputLevel) : 1,
      inputGain: typeof stored.inputGain === 'number' ? stored.inputGain : 1,
      minUtteranceMs: typeof stored.minUtteranceMs === 'number' ? stored.minUtteranceMs : 350,
      categories: Array.isArray(stored.categories) ? stored.categories : [],
      spokenValues: Array.isArray(stored.spokenValues) ? stored.spokenValues : [],
      commands: Array.isArray(stored.commands) ? stored.commands : []
    }
    return { ...this.config.whisper }
  }
  updateWhisperConfig(whisperConfig: Partial<WhisperConfig>): boolean {
    if (!this.config.whisper) {
      this.config.whisper = {} as WhisperConfig
    }
    this.config.whisper = {
      ...this.config.whisper,
      ...whisperConfig
    }
    debug.info('Whisper config updated in configuration manager')
    return this.saveConfig()
  }
  getOSCLeashConfig(): OscLeashConfig {
    if (!this.config.oscleash) {
      this.config.oscleash = {
        RunDeadzone: 0.70,
        WalkDeadzone: 0.15,
        StrengthMultiplier: 1.2,
        UpDownCompensation: 1.0,
        UpDownDeadzone: 0.5,
        ActiveDelay: 20,
        InactiveDelay: 500,
        Logging: false,
        PhysboneParameters: ["Leash"],
        DirectionalParameters: {
          Z_Positive_Param: "Leash_Z+",
          Z_Negative_Param: "Leash_Z-",
          X_Positive_Param: "Leash_X+",
          X_Negative_Param: "Leash_X-",
          Y_Positive_Param: "Leash_Y+",
          Y_Negative_Param: "Leash_Y-"
        }
      }
    }
    return { ...this.config.oscleash }
  }
  updateOSCLeashConfig(oscLeashConfig: Partial<OscLeashConfig>): boolean {
    if (!this.config.oscleash) {
      this.config.oscleash = {} as OscLeashConfig
    }
    this.config.oscleash = {
      ...this.config.oscleash,
      ...oscLeashConfig
    }
    debug.info('OSCLeash config updated in configuration manager')
    return this.saveConfig()
  }
  getVRChatAPIConfig(): VRChatAPIConfig {
    if (!this.config.vrchatapi) {
      this.config.vrchatapi = {
        enabled: false,
        authToken: null,
        twoFactorToken: null
      }
    }
    return { ...this.config.vrchatapi }
  }
  updateVRChatAPIConfig(vrchatApiConfig: Partial<VRChatAPIConfig>): boolean {
    if (!this.config.vrchatapi) {
      this.config.vrchatapi = {} as VRChatAPIConfig
    }
    this.config.vrchatapi = {
      ...this.config.vrchatapi,
      ...vrchatApiConfig
    }
    debug.info('VRChat API config updated in configuration manager')
    return this.saveConfig()
  }
  getAutoStatusConfig(): AutoStatusConfig {
    if (!this.config.autostatus) {
      this.config.autostatus = {
        presets: [],
        schedule: [],
        settings: {
          cooldownSeconds: 10,
          timeFormat: '24h'
        }
      }
    }
    return JSON.parse(JSON.stringify(this.config.autostatus))
  }
  updateAutoStatusConfig(autoStatusConfig: Partial<AutoStatusConfig>): boolean {
    if (!this.config.autostatus) {
      this.config.autostatus = {} as AutoStatusConfig
    }
    this.config.autostatus = {
      ...this.config.autostatus,
      ...autoStatusConfig
    }
    debug.info('AutoStatus config updated in configuration manager')
    return this.saveConfig()
  }

  getAutoInviterConfig(): AutoInviterConfig {
    if (!this.config.autoinviter) {
      this.config.autoinviter = JSON.parse(
        JSON.stringify(this.defaultConfig.autoinviter)
      ) as AutoInviterConfig
    }
    return JSON.parse(JSON.stringify(this.config.autoinviter)) as AutoInviterConfig
  }

  updateAutoInviterConfig(patch: Partial<AutoInviterConfig>): boolean {
    this.config.autoinviter = {
      ...this.getAutoInviterConfig(),
      ...patch
    }
    debug.info('Auto-Inviter config updated in configuration manager')
    return this.saveConfig()
  }

  getNotificationsConfig(): NotificationsConfig {
    const stored = (this.config.notifications || {}) as Partial<NotificationsConfig>
    const defaults = this.defaultConfig.notifications
    this.config.notifications = {
      ...defaults,
      ...stored,
      sources: { ...defaults.sources, ...(stored.sources || {}) },
      xsOverlay: { ...defaults.xsOverlay, ...(stored.xsOverlay || {}) },
      ovrToolkit: { ...defaults.ovrToolkit, ...(stored.ovrToolkit || {}) }
    }
    return JSON.parse(JSON.stringify(this.config.notifications))
  }
  updateNotificationsConfig(patch: Partial<NotificationsConfig>): boolean {
    const current = this.getNotificationsConfig()
    this.config.notifications = {
      ...current,
      ...patch,
      sources: { ...current.sources, ...(patch.sources || {}) },
      xsOverlay: { ...current.xsOverlay, ...(patch.xsOverlay || {}) },
      ovrToolkit: { ...current.ovrToolkit, ...(patch.ovrToolkit || {}) }
    }
    return this.saveConfig()
  }
  /**
   * The per-panel visitor notification opt-in map.
   *
   * Keyed by PANEL id, not callsign. A callsign identifies one connection and
   * disappears with it, so a per-callsign opt-in could never apply to the next
   * visitor. Absent means off.
   */
  getPanelVisitorNotify(): Record<string, boolean> {
    const stored = this.config.panelVisitorNotify
    if (!stored || typeof stored !== 'object') return {}
    const out: Record<string, boolean> = {}
    for (const [panelId, value] of Object.entries(stored)) {
      if (value === true) out[panelId] = true
    }
    return out
  }
  /** Set or clear the notification opt-in for one panel. */
  setPanelVisitorNotify(panelId: string, enabled: boolean): boolean {
    if (!panelId || typeof panelId !== 'string') return false
    const current = this.getPanelVisitorNotify()
    if (enabled) {
      current[panelId] = true
    } else {
      delete current[panelId]
    }
    this.config.panelVisitorNotify = current
    return this.saveConfig()
  }
  getOgbConfig(): OscGoesbrrrConfig {
    if (!this.config.oscgoesbrrr) {
      this.config.oscgoesbrrr = {
        enabled: false,
        intifaceAddress: '127.0.0.1',
        intifacePort: 12345,
        intifaceWss: false,
        devices: [],
        audioEnabled: false,
        audioMultiplier: 1.0,
        maxLevelParam: null
      }
    }
    return { ...this.config.oscgoesbrrr }
  }
  updateOgbConfig(ogbConfig: Partial<OscGoesbrrrConfig>): boolean {
    if (!this.config.oscgoesbrrr) {
      this.config.oscgoesbrrr = {} as OscGoesbrrrConfig
    }
    this.config.oscgoesbrrr = {
      ...this.config.oscgoesbrrr,
      ...ogbConfig
    }
    debug.info('OscGoesBrrr config updated in configuration manager')
    return this.saveConfig()
  }
}
export default new ConfigManager()