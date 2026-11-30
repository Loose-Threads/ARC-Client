import { NotificationTransport } from './transport'
import type { NotificationEvent, NotificationTarget } from './types'
import type { NotificationsConfig } from '../../services/configManager'

const SOURCE_APP = 'ARC-Client'
const DEFAULT_TIMEOUT = 5
const POPUP_HEIGHT = 120

/**
 * XSOverlay notification API. Envelope is
 * `{sender, target, command, jsonData, rawData}` where jsonData is a
 * JSON *string*, not a nested object.
 */
export class XSOverlayTarget implements NotificationTarget {
  readonly id = 'xsOverlay' as const
  private readonly transport: NotificationTransport
  constructor(
    private readonly getConfig: () => NotificationsConfig,
    onConnectedChange: (connected: boolean) => void
  ) {
    this.transport = new NotificationTransport({
      id: 'xsOverlay',
      url: () => `ws://localhost:${this.getConfig().xsOverlay.port || 42070}/?client=ARC-Client`,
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
    const cfg = this.getConfig()
    const notification = {
      type: 1,
      title: event.title,
      content: event.body,
      timeout: event.timeout ?? cfg.timeout ?? DEFAULT_TIMEOUT,
      height: POPUP_HEIGHT,
      opacity: cfg.opacity ?? 1,
      volume: cfg.volume ?? 0.7,
      audioPath: 'warning',
      icon: 'default',
      sourceApp: SOURCE_APP
    }
    return this.transport.send({
      sender: SOURCE_APP,
      target: 'xsoverlay',
      command: 'SendNotification',
      jsonData: JSON.stringify(notification),
      rawData: null
    })
  }
  destroy(): void {
    this.transport.destroy()
  }
}
