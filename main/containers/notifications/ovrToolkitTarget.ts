import { NotificationTransport } from './transport'
import type { BatteryReport, NotificationEvent, NotificationTarget } from './types'
import type { NotificationsConfig } from '../../services/configManager'

const DEFAULT_PORT = 11450
const WRIST_MAX_CHARS = 120

/**
 * OVR Toolkit WebSocket API — https://wiki.ovrtoolkit.co.uk/#/Websocket
 *
 * Envelope is `{messageType, json}` where `json` is a JSON *string*
 * (the wiki shows single quotes in its examples, but the C# side
 * deserializes it, so standard JSON is what it expects).
 *
 * Unlike XSOverlay there is no timeout/opacity/volume: the HUD popup
 * lifetime is owned by OVR Toolkit itself.
 */
export class OvrToolkitTarget implements NotificationTarget {
  readonly id = 'ovrToolkit' as const
  private readonly transport: NotificationTransport
  constructor(
    private readonly getConfig: () => NotificationsConfig,
    onConnectedChange: (connected: boolean) => void
  ) {
    this.transport = new NotificationTransport({
      id: 'ovrToolkit',
      url: () => `ws://127.0.0.1:${this.getConfig().ovrToolkit.port || DEFAULT_PORT}/api`,
      onConnectedChange
    })
  }
  setEnabled(enabled: boolean): void {
    if (enabled) this.transport.start()
    else this.transport.stop()
  }
  refresh(): void {
    this.transport.restart()
  }
  isConnected(): boolean {
    return this.transport.isOpen()
  }
  notify(event: NotificationEvent): boolean {
    const cfg = this.getConfig().ovrToolkit
    const sent = this.transport.send({
      messageType: 'SendNotification',
      json: JSON.stringify({ title: event.title, body: event.body, icon: null })
    })
    if (cfg.wristNotification) {
      // Wrist text persists until the user dismisses it, so keep it short.
      const body = `${event.title}: ${event.body}`.slice(0, WRIST_MAX_CHARS)
      this.transport.send({
        messageType: 'SendWristNotification',
        json: JSON.stringify({ body })
      })
    }
    return sent
  }
  /** Mirror a device battery onto the wristwatch. No-op when disabled. */
  reportBattery(report: BatteryReport): boolean {
    if (!this.getConfig().ovrToolkit.batteryReports) return false
    return this.transport.send({
      messageType: 'SetBatteryValue',
      json: JSON.stringify({
        key: report.key,
        value: report.value,
        state: report.state,
        iconType: report.iconType,
        icon: null
      })
    })
  }
  destroy(): void {
    this.transport.destroy()
  }
}
