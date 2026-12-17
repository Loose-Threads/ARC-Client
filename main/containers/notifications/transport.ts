import WebSocket from 'ws'
import debug from '../../services/debugger'

const RECONNECT_BASE_DELAY = 3000
const RECONNECT_MAX_DELAY = 30000
const RECONNECT_MAX_ATTEMPTS = 10
const HEALTH_CHECK_MS = 15000
const PING_INTERVAL_MS = 15000
// ws has no handshake timeout of its own. Without this, a server that
// accepts TCP but never upgrades leaves the socket CONNECTING forever and
// connect() keeps early-returning, so the health check never retries.
const HANDSHAKE_TIMEOUT_MS = 10000
export const TARGET_LABELS = { xsOverlay: 'XSOverlay', ovrToolkit: 'OVR Toolkit' } as const
export type TargetId = keyof typeof TARGET_LABELS

export interface TransportOptions {
  id: TargetId
  url: () => string
  onConnectedChange: (connected: boolean) => void
}

/**
 * Shared WebSocket lifecycle for notification targets. Both XSOverlay and
 * OVR Toolkit are local desktop apps that may start after us, so the
 * connection must survive them being absent and come back on its own.
 */
export class NotificationTransport {
  private ws: WebSocket | null = null
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null
  private healthCheckInterval: ReturnType<typeof setInterval> | null = null
  private pingInterval: ReturnType<typeof setInterval> | null = null
  private reconnectAttempts = 0
  private pongReceived = true
  private active = false
  /**
   * The overlay app is normally closed, so ECONNREFUSED is the expected
   * state rather than a fault. The health check retries every 15s, which
   * would print the same error forever; log it once per outage and reset
   * the flag when a connection succeeds.
   */
  private loggedOutage = false
  connected = false
  constructor(private readonly options: TransportOptions) {}
  private get label(): string {
    return TARGET_LABELS[this.options.id]
  }
  start(): void {
    if (this.active) return
    this.active = true
    this.connect()
    this.startHealthCheck()
  }
  stop(): void {
    this.active = false
    this.disconnect()
    this.stopHealthCheck()
  }
  /** Reconnect against the current URL after a port change. */
  restart(): void {
    if (!this.active) return
    this.disconnect()
    this.connect()
  }
  isOpen(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }
  send(payload: unknown): boolean {
    if (!this.isOpen()) return false
    try {
      this.ws!.send(JSON.stringify(payload))
      return true
    } catch (error) {
      debug.warn(`${this.label} send failed: ${(error as Error).message}`)
      return false
    }
  }
  private setConnected(value: boolean): void {
    if (this.connected === value) return
    this.connected = value
    this.options.onConnectedChange(value)
  }
  private connect(): void {
    if (!this.active) return
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return
    this.disposeSocket()
    const url = this.options.url()
    try {
      const ws = new WebSocket(url, undefined, { handshakeTimeout: HANDSHAKE_TIMEOUT_MS })
      this.ws = ws
      ws.on('open', () => {
        this.reconnectAttempts = 0
        this.pongReceived = true
        this.loggedOutage = false
        this.startPing()
        debug.info(`${this.label} connected`)
        this.setConnected(true)
      })
      ws.on('pong', () => { this.pongReceived = true })
      ws.on('close', () => {
        this.stopPing()
        this.setConnected(false)
        if (this.active) this.scheduleReconnect()
      })
      ws.on('error', (error: Error) => {
        // ECONNREFUSED is the normal state while the overlay app is closed.
        // Log the outage once; the health check retries every 15s and would
        // otherwise repeat the same line for as long as the app is shut.
        if (!this.loggedOutage) {
          this.loggedOutage = true
          debug.info(`${this.label} not reachable (${error.message}) — will keep retrying`)
        }
        this.setConnected(false)
      })
    } catch (error) {
      if (!this.loggedOutage) {
        this.loggedOutage = true
        debug.warn(`${this.label} connect failed: ${(error as Error).message}`)
      }
      this.setConnected(false)
      if (this.active) this.scheduleReconnect()
    }
  }
  private disposeSocket(): void {
    if (!this.ws) return
    const ws = this.ws
    this.ws = null
    try {
      ws.removeAllListeners()
      // close() on a CONNECTING socket aborts the handshake and emits
      // 'error'; with the listeners just removed that becomes an uncaught
      // exception and takes the whole app down. Keep an error sink and
      // terminate() so disposal is synchronous and silent.
      ws.on('error', () => { /* disposed socket — nothing to report */ })
      ws.terminate()
    } catch { /* already closed */ }
  }
  private disconnect(): void {
    this.stopPing()
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout)
      this.reconnectTimeout = null
    }
    this.disposeSocket()
    this.reconnectAttempts = 0
    // A deliberate stop or port change starts a fresh outage, so the next
    // failure is worth reporting again.
    this.loggedOutage = false
    this.setConnected(false)
  }
  private scheduleReconnect(): void {
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout)
    if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) return
    const delay = Math.min(RECONNECT_BASE_DELAY * Math.pow(2, this.reconnectAttempts), RECONNECT_MAX_DELAY)
    this.reconnectAttempts++
    this.reconnectTimeout = setTimeout(() => {
      this.reconnectTimeout = null
      if (this.active && !this.connected) this.connect()
    }, delay)
  }
  private startHealthCheck(): void {
    this.stopHealthCheck()
    // Backoff gives up after 10 attempts; this keeps retrying so launching
    // the overlay app an hour later still connects.
    this.healthCheckInterval = setInterval(() => {
      if (this.active && !this.connected) {
        this.reconnectAttempts = 0
        this.connect()
      }
    }, HEALTH_CHECK_MS)
  }
  private stopHealthCheck(): void {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval)
      this.healthCheckInterval = null
    }
  }
  private startPing(): void {
    this.stopPing()
    this.pongReceived = true
    this.pingInterval = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
      if (!this.pongReceived) {
        debug.warn(`${this.label} pong timeout — closing dead connection`)
        try { this.ws.terminate() } catch { /* ignore */ }
        return
      }
      this.pongReceived = false
      try { this.ws.ping() } catch { /* ignore */ }
    }, PING_INTERVAL_MS)
  }
  private stopPing(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval)
      this.pingInterval = null
    }
  }
  destroy(): void {
    this.stop()
  }
}
