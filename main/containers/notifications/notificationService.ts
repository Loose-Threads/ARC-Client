import debug from '../../services/debugger'
import configManager from '../../services/configManager'
import type { NotificationsConfig } from '../../services/configManager'
import { getDb, isReady } from '../../services/sqlDbService'
import { XSOverlayTarget } from './xsOverlayTarget'
import { OvrToolkitTarget } from './ovrToolkitTarget'
import { TARGET_LABELS } from './transport'
import type {
  BatteryReport,
  NotificationEvent,
  NotificationKind,
  NotificationLogEntry,
  NotificationTarget,
  TargetStatus
} from './types'

const MAX_LOG_ENTRIES = 50
const MAX_DB_ROWS = 500
const AVATAR_DEBOUNCE_MS = 2000
const DEFAULT_NOTICE_TIMEOUT = 8
const MIN_TIMEOUT = 3

interface PanelInfo {
  panelName: string
  connectionCount: number
}

/**
 * One row of the visitor roster, as it arrives from the main process.
 *
 * Only `callsign` and `panelName` are used for notifications — the same
 * fields the owner sees in the side panel. Nothing identifying is ever
 * forwarded to an overlay target.
 */
interface VisitorRosterEntry {
  callsign: string
  panelId: string
  panelName: string
  active: boolean
  connectedAt: number
}

export interface NotificationsStatus {
  enabled: boolean
  config: NotificationsConfig
  targets: { xsOverlay: TargetStatus; ovrToolkit: TargetStatus }
  notificationLog: NotificationLogEntry[]
}

/**
 * Generic app notifications. Owns the event sources (panel connections,
 * avatar changes, server notices), the persisted log, and fan-out to
 * whichever VR overlay targets are enabled. Targets are independent —
 * both can run at once, or neither.
 */
class NotificationService {
  private config: NotificationsConfig
  private readonly xsOverlay: XSOverlayTarget
  private readonly ovrToolkit: OvrToolkitTarget
  private readonly targets: NotificationTarget[]
  private enabled = false
  private previousPanelCounts = new Map<string, number>()
  private previousPanelNames = new Map<string, string>()
  /**
   * Callsigns already announced, so a roster re-push does not repeat a
   * notification for a connection the owner has already been told about.
   */
  private announcedVisitors = new Set<string>()
  private lastAvatarNotificationTime = 0
  private notificationLog: NotificationLogEntry[] = []
  private notificationIdCounter = 0
  private onStatusChange: ((status: NotificationsStatus) => void) | null = null
  private onNotificationLog: ((entry: NotificationLogEntry) => void) | null = null
  constructor() {
    this.config = configManager.getNotificationsConfig()
    const changed = (): void => this.notifyStatusChange()
    this.xsOverlay = new XSOverlayTarget(() => this.config, changed)
    this.ovrToolkit = new OvrToolkitTarget(() => this.config, changed)
    this.targets = [this.xsOverlay, this.ovrToolkit]
    debug.info('Notification service initialized')
  }
  setStatusChangeCallback(cb: ((status: NotificationsStatus) => void) | null): void {
    this.onStatusChange = cb
  }
  setNotificationLogCallback(cb: ((entry: NotificationLogEntry) => void) | null): void {
    this.onNotificationLog = cb
  }
  private notifyStatusChange(): void {
    this.onStatusChange?.(this.getStatus())
  }
  getConfig(): NotificationsConfig {
    return JSON.parse(JSON.stringify(this.config))
  }
  getStatus(): NotificationsStatus {
    return {
      enabled: this.enabled,
      config: this.getConfig(),
      targets: {
        xsOverlay: { enabled: this.config.xsOverlay.enabled, connected: this.xsOverlay.isConnected() },
        ovrToolkit: { enabled: this.config.ovrToolkit.enabled, connected: this.ovrToolkit.isConnected() }
      },
      notificationLog: [...this.notificationLog]
    }
  }
  isEnabled(): boolean {
    return this.enabled
  }
  /** True when at least one target is switched on. */
  private anyTargetEnabled(): boolean {
    return this.config.xsOverlay.enabled || this.config.ovrToolkit.enabled
  }
  start(): boolean {
    this.enabled = true
    this.applyTargetStates()
    this.notifyStatusChange()
    debug.info('Notification service started')
    return true
  }
  stop(): void {
    this.enabled = false
    for (const target of this.targets) target.setEnabled(false)
    this.notifyStatusChange()
    debug.info('Notification service stopped')
  }
  private applyTargetStates(): void {
    for (const target of this.targets) {
      target.setEnabled(this.enabled && this.config[target.id].enabled)
    }
  }
  /**
   * Coerce an untrusted IPC patch into a valid config delta. The renderer
   * is not the trust boundary: without this, arbitrary keys would persist
   * to disk and a bad port would break the socket URL.
   */
  private sanitizePatch(raw: unknown): Partial<NotificationsConfig> {
    if (typeof raw !== 'object' || raw === null) return {}
    const input = raw as Record<string, unknown>
    const patch: Partial<NotificationsConfig> = {}
    const bool = (v: unknown): boolean | undefined => typeof v === 'boolean' ? v : undefined
    const num = (v: unknown, min: number, max: number): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined
    const port = (v: unknown): number | undefined => {
      const n = num(v, 1, 65535)
      return n !== undefined && Number.isInteger(n) ? n : undefined
    }
    const sources = input.sources as Record<string, unknown> | undefined
    if (sources && typeof sources === 'object') {
      const next: Partial<NotificationsConfig['sources']> = {}
      for (const key of ['panelConnections', 'avatarChanges', 'serverNotices'] as const) {
        const v = bool(sources[key])
        if (v !== undefined) next[key] = v
      }
      if (Object.keys(next).length) patch.sources = next as NotificationsConfig['sources']
    }
    const timeout = num(input.timeout, 1, 15)
    if (timeout !== undefined) patch.timeout = timeout
    const opacity = num(input.opacity, 0.1, 1)
    if (opacity !== undefined) patch.opacity = opacity
    const volume = num(input.volume, 0, 1)
    if (volume !== undefined) patch.volume = volume
    const xs = input.xsOverlay as Record<string, unknown> | undefined
    if (xs && typeof xs === 'object') {
      const next: Partial<NotificationsConfig['xsOverlay']> = {}
      const enabled = bool(xs.enabled)
      if (enabled !== undefined) next.enabled = enabled
      const p = port(xs.port)
      if (p !== undefined) next.port = p
      if (Object.keys(next).length) patch.xsOverlay = next as NotificationsConfig['xsOverlay']
    }
    const ovr = input.ovrToolkit as Record<string, unknown> | undefined
    if (ovr && typeof ovr === 'object') {
      const next: Partial<NotificationsConfig['ovrToolkit']> = {}
      for (const key of ['enabled', 'wristNotification', 'batteryReports'] as const) {
        const v = bool(ovr[key])
        if (v !== undefined) next[key] = v
      }
      const p = port(ovr.port)
      if (p !== undefined) next.port = p
      if (Object.keys(next).length) patch.ovrToolkit = next as NotificationsConfig['ovrToolkit']
    }
    return patch
  }
  updateConfig(rawPatch: unknown): boolean {
    const patch = this.sanitizePatch(rawPatch)
    if (Object.keys(patch).length === 0) return false
    const previousPorts = {
      xsOverlay: this.config.xsOverlay.port,
      ovrToolkit: this.config.ovrToolkit.port
    }
    // saveConfig() returns false during a data-folder move; report that
    // rather than telling the UI a lost write succeeded.
    const saved = configManager.updateNotificationsConfig(patch)
    this.config = configManager.getNotificationsConfig()
    this.applyTargetStates()
    for (const target of this.targets) {
      if (this.config[target.id].port !== previousPorts[target.id]) target.refresh()
    }
    this.notifyStatusChange()
    return saved
  }
  /** Fan out to every enabled, connected target. Returns who accepted it. */
  private dispatch(event: NotificationEvent): string[] {
    if (!this.enabled) return []
    const delivered: string[] = []
    for (const target of this.targets) {
      if (!this.config[target.id].enabled) continue
      try {
        if (target.notify(event)) delivered.push(TARGET_LABELS[target.id])
      } catch (error) {
        debug.warn(`Notification dispatch to ${target.id} failed: ${(error as Error).message}`)
      }
    }
    return delivered
  }
  /** Send an arbitrary notification and record it. */
  send(title: string, body: string, kind: NotificationKind = 'info', timeout?: number): boolean {
    const delivered = this.dispatch({ title, body, kind, timeout })
    this.addLogEntry(title, body, kind, delivered)
    return delivered.length > 0
  }
  /** Send to one target only, so the user can verify each overlay separately. */
  sendTest(targetId: 'xsOverlay' | 'ovrToolkit'): boolean {
    const target = targetId === 'xsOverlay' ? this.xsOverlay : this.ovrToolkit
    const event: NotificationEvent = {
      title: 'ARC Client',
      body: `Test notification from ARC-OSC Client`,
      kind: 'info'
    }
    let delivered: string[] = []
    try {
      if (target.notify(event)) delivered = [TARGET_LABELS[targetId]]
    } catch (error) {
      debug.warn(`Test notification to ${targetId} failed: ${(error as Error).message}`)
    }
    this.addLogEntry(event.title, event.body, 'info', delivered)
    return delivered.length > 0
  }
  private addLogEntry(title: string, content: string, type: NotificationKind, delivered: string[]): void {
    const entry: NotificationLogEntry = {
      id: ++this.notificationIdCounter,
      title,
      content,
      timestamp: Date.now(),
      type,
      delivered
    }
    this.notificationLog.unshift(entry)
    if (this.notificationLog.length > MAX_LOG_ENTRIES) this.notificationLog.length = MAX_LOG_ENTRIES
    if (isReady()) {
      try {
        const db = getDb()
        db.prepare('INSERT INTO notification_log (title, content, type, delivered) VALUES (?, ?, ?, ?)')
          .run(title, content, type, delivered.join(','))
        // Panel connects can be frequent; keep the table bounded.
        db.prepare(
          'DELETE FROM notification_log WHERE id NOT IN (SELECT id FROM notification_log ORDER BY id DESC LIMIT ?)'
        ).run(MAX_DB_ROWS)
      } catch (error) {
        debug.warn(`Failed to persist notification: ${(error as Error).message}`)
      }
    }
    this.onNotificationLog?.(entry)
  }
  handlePanelConnectionsUpdate(data: Record<string, PanelInfo>): void {
    if (!this.enabled) return
    const notify = this.config.sources.panelConnections
    for (const [panelId, info] of Object.entries(data)) {
      const previous = this.previousPanelCounts.get(panelId) ?? 0
      const current = info.connectionCount
      const panelName = info.panelName || panelId
      if (notify && current > previous) {
        const diff = current - previous
        const suffix = diff > 1 ? ` (+${diff})` : ''
        this.send('ARC Client', `Panel: ${panelName}\nNew connection${suffix} (${current} active)`, 'panel-connection')
      } else if (notify && current < previous && previous > 0) {
        const diff = previous - current
        const suffix = diff > 1 ? ` (-${diff})` : ''
        this.send('ARC Client', `Panel: ${panelName}\nDisconnected${suffix} (${current} active)`, 'panel-disconnection')
      }
      this.previousPanelCounts.set(panelId, current)
      this.previousPanelNames.set(panelId, panelName)
    }
    // Panels deleted while connections were active.
    for (const [panelId, count] of this.previousPanelCounts) {
      if (panelId in data) continue
      if (notify && count > 0) {
        const panelName = this.previousPanelNames.get(panelId) || panelId
        this.send('ARC Client', `Panel: ${panelName}\nPanel removed (${count} connections lost)`, 'panel-disconnection')
      }
      this.previousPanelCounts.delete(panelId)
      this.previousPanelNames.delete(panelId)
    }
  }
  /**
   * Announce a newly-connected visitor, but only for panels the owner opted in
   * on.
   *
   * Opt-in is PER PANEL and defaults to off. It used to be per callsign, which
   * meant opting in to a handle that belonged to a single connection and vanished
   * with it — the toggle looked broken because the thing it named was gone before
   * the next visitor arrived.
   */
  handleVisitorRosterUpdate(visitors: VisitorRosterEntry[] | undefined): void {
    if (!this.enabled || !Array.isArray(visitors)) return
    const optIn = configManager.getPanelVisitorNotify()
    for (const visitor of visitors) {
      if (!visitor?.callsign) continue
      if (this.announcedVisitors.has(visitor.callsign)) continue
      this.announcedVisitors.add(visitor.callsign)
      if (!visitor.active) continue
      if (optIn[visitor.panelId] !== true) continue
      debug.info(`Visitor ${visitor.callsign} connected to panel ${visitor.panelId} — notifying`)
      this.send(
        'ARC Client',
        `Panel: ${visitor.panelName || 'Unnamed Panel'}\nVisitor connected: ${visitor.callsign}`,
        'panel-visitor'
      )
    }
    // Forget callsigns that have aged out of the roster so the set cannot grow
    // without bound over a long session.
    if (this.announcedVisitors.size > 500) {
      const live = new Set(visitors.map((v) => v.callsign))
      for (const callsign of this.announcedVisitors) {
        if (!live.has(callsign)) this.announcedVisitors.delete(callsign)
      }
    }
  }
  handleAvatarChange(data: { id?: string; name?: string; username?: string }): void {
    if (!this.enabled || !this.config.sources.avatarChanges) return
    const now = Date.now()
    if (now - this.lastAvatarNotificationTime < AVATAR_DEBOUNCE_MS) return
    this.lastAvatarNotificationTime = now
    const identity = data.name || data.id || 'Unknown ID'
    const body = `Avatar Changed\n${identity}${data.username ? ` (${data.username})` : ''}`
    this.send('ARC Client', body, 'avatar-change')
  }
  handleServerNotice(data: { title?: string; body?: string; ttlMs?: number }): void {
    if (!this.enabled || !this.config.sources.serverNotices) return
    if (!data?.title || !data?.body) return
    const ttl = typeof data.ttlMs === 'number' ? data.ttlMs : DEFAULT_NOTICE_TIMEOUT * 1000
    const timeout = Math.max(MIN_TIMEOUT, Math.ceil(ttl / 1000))
    this.send(String(data.title), String(data.body), 'server-notice', timeout)
  }
  /** Mirror device batteries onto the OVR Toolkit wristwatch. */
  reportBatteries(reports: BatteryReport[]): void {
    if (!this.enabled || !this.config.ovrToolkit.enabled) return
    for (const report of reports) {
      try {
        this.ovrToolkit.reportBattery(report)
      } catch (error) {
        debug.warn(`Battery report failed: ${(error as Error).message}`)
      }
    }
  }
  destroy(): void {
    this.stop()
    for (const target of this.targets) target.destroy()
    this.notificationLog = []
    this.previousPanelCounts.clear()
    this.previousPanelNames.clear()
    this.onStatusChange = null
    this.onNotificationLog = null
  }
}

export default NotificationService
export type { NotificationLogEntry, NotificationKind, BatteryReport }
