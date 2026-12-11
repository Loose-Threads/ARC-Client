export type NotificationKind =
  | 'panel-connection'
  | 'panel-disconnection'
  | 'panel-visitor'
  | 'avatar-change'
  | 'server-notice'
  | 'info'
  | 'error'

export interface NotificationEvent {
  title: string
  body: string
  kind: NotificationKind
  /** Seconds the popup should stay visible. */
  timeout?: number
}

export interface NotificationLogEntry {
  id: number
  title: string
  content: string
  timestamp: number
  type: NotificationKind
  /** Which targets actually accepted the delivery. */
  delivered: string[]
}

export interface BatteryReport {
  key: string
  /** 0..1 */
  value: number
  /** 0 disconnected, 1 connected, 2 charging, 3 unknown */
  state: number
  /** 0 HMD, 1 left controller, 2 right controller, 3 tracker, 4 custom */
  iconType: number
}

export interface TargetStatus {
  enabled: boolean
  connected: boolean
}

export interface NotificationTarget {
  readonly id: 'xsOverlay' | 'ovrToolkit'
  setEnabled(enabled: boolean): void
  /** Called when the target's port changes so it can reconnect. */
  refresh(): void
  isConnected(): boolean
  notify(event: NotificationEvent): boolean
  destroy(): void
}
