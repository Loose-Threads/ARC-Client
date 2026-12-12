import { io, Socket } from 'socket.io-client'
import { randomUUID } from 'node:crypto'
import { ClientStateChannel } from './clientStateChannel'

interface ConnectionConfig {
    serverUrl: string
    autoReconnect: boolean
    reconnectDelay: number
}

interface Credentials {
    username?: string
    password?: string
}

interface ConnectResult {
    success: boolean
    message: string
    user?: { username: string }
}

/**
 * One row of the panel owner's visitor roster.
 *
 * Deliberately carries no identifying field. The server sends a callsign, the
 * panel, timing, and an interaction count — never an IP, user agent, or account
 * name — so there is nothing here for the renderer to leak.
 */
export interface PanelVisitor {
    callsign: string
    panelId: string
    panelName: string
    connectedAt: number
    active: boolean
    durationSeconds: number
    interactions: number
    /** The owner's own verdict on this connection, when they gave one. */
    verdict: 'good' | 'abusive' | null
}

/** One entry in the owner's visitor ban list. */
export interface PanelVisitorBan {
    id: number
    callsign: string | null
    createdAt: number
    expiresAt: number | null
    reason: string | null
}

/**
 * The owner's verdict on one connection, with the connection's shape snapshotted
 * at verdict time.
 *
 * The snapshot is the point: it is what lets an operator compare "good" and
 * "abusive" connections on the numbers the owner was actually reacting to,
 * long after the history row has aged out.
 */
export interface PanelConnectionFeedback {
    id: number
    panelId: string
    verdict: 'good' | 'abusive'
    note: string | null
    durationSeconds: number
    actionCount: number
    parameterSetCount: number
    accessType: string | null
    abuseScoreAtVerdict: number
    createdAt: number
    updatedAt: number
}

type EventHandler = (data: unknown) => void

// Pending request/response correlation entry. Each request sends a UUID linkRequestId;
// the server echoes the same id in its response; the manager dispatches by id so that
// a Socket.IO reconnect (which replaces the underlying `socket`) cannot orphan an
// in-flight request.
interface PendingResponse {
    resolve: (value: unknown) => void
    reject: (reason: Error) => void
    timeoutHandle: ReturnType<typeof setTimeout>
    eventName: string
}

class WebSocketManager {
    socket: Socket | null
    isConnected: boolean
    isAuthenticated: boolean
    currentUser: { username: string } | null
    connectionConfig: ConnectionConfig
    reconnectAttempts: number
    eventHandlers: Map<string, Set<EventHandler>>
    // Latency tracking via Socket.IO engine packet events. We
        // Wall-clock of the most recent Socket.IO connect. Reset on each
    // (re)connect.
    private connectedAt: number = 0
    // Telemetry gate. When false, `clientState` emissions are suppressed
    // (snapshot buffered, sent on re-enable). Controlled locally via
    // setTelemetryEnabled() (settings persistence + IPC) and by the
    // server's `client:command:telemetry` push. Defaults to true so
    // existing installs keep emitting.
    telemetryEnabled: boolean = true
    // Active page reported by the renderer for clientState emissions.
    activePage: string = ''
    // Accessor for the set of enabled module names. Injected by
    // main/index.ts after constructing wsManager to avoid circular
    // imports (websocketManager must not import container modules).
    private moduleAccessors: { getEnabledModules: () => string[] } | null = null
    // ClientState telemetry channel — owns payload building, the
    // 2s debounce, the offline buffer, and the heartbeat. All
    // clientState state lives here instead of inline on this class.
    private clientStateChannel: ClientStateChannel
    // Session id for clientState. Set on first connect; persists
    // across reconnects as the same credential login = same session.
    private sessionId: string = ''
    // Pending request-id → pending dispatcher. Entries are added on send* and removed
    // when the matching response arrives or the timeout fires. Survives Socket.IO
    // internal reconnects because dispatch is handled by a long-lived `socket.on()`
    // registered in setupEventHandlers() — it just re-binds on each reconnect.
    private pendingResponses: Map<string, PendingResponse> = new Map()
    private nextRequestId: number = 0

    constructor() {
        this.socket = null
        this.isConnected = false
        this.isAuthenticated = false
        this.currentUser = null
        this.connectionConfig = {
            serverUrl: 'wss://arcosc.app:48255',
            autoReconnect: true,
            reconnectDelay: 5000,
        }
        this.reconnectAttempts = 0
        this.eventHandlers = new Map()
        this.clientStateChannel = new ClientStateChannel({
            isEnabled: () => this.telemetryEnabled,
            isConnected: () => this.isConnected,
            getSocket: () => this.socket,
            buildPayload: () => this.buildClientStatePayload(),
        })
        // Server → client command handlers. The envelope dispatcher in
        // setupEventHandlers() re-emits each client:command on THIS
        // manager's event bus (not the socket), so these must be
        // registered here — once, in the constructor. Registering them
        // on the socket (as previously done) was dead code: the socket
        // never receives events named 'client:command:<name>'.
        this.on('client:command:notice', (env: unknown) => this.handleNoticeCommand(env))
        this.on('client:command:request-state', (env: unknown) => this.handleRequestStateCommand(env))
        this.on('client:command:check-modules', (env: unknown) => this.handleCheckModulesCommand(env))
        this.on('client:command:config-sync', (env: unknown) => this.handleConfigSyncCommand(env))
        this.on('client:command:telemetry', (env: unknown) => this.handleTelemetryCommand(env))
        this.on('client:command:update-available', (env: unknown) => this.handleUpdateAvailableCommand(env))
    }

    /**
     * Build the current clientState snapshot payload. Single source
     * of truth for the wire shape — the channel uses this for live
     * emits, buffered snapshots, and fresh (request-state) replies.
     */
    private buildClientStatePayload(): { v: 1; ts: number; activePage: string; modules: string[]; sessionId: string; telemetryEnabled: boolean } {
        return {
            v: 1,
            ts: Date.now(),
            activePage: this.activePage,
            modules: this.collectModuleStates(),
            sessionId: this.sessionId,
            telemetryEnabled: this.telemetryEnabled,
        }
    }

    /**
     * Return the client session id, generating it on first use.
     *
     * The id identifies THIS client installation and is stable across
     * reconnects. The server uses it as one of three independent
     * auth-failure budgets (per-IP, per-account, per-session), so a
     * client that rotates addresses and targets many accounts is
     * still bounded.
     *
     * It is a CORRELATION signal, not a credential — the server never
     * trusts it for authorization, only as a rate-limit key.
     *
     * The format is deliberately constrained to what the server
     * accepts: 8-64 characters of `[A-Za-z0-9_-]`. The server
     * validates the shape and rejects anything else, so a malformed
     * value must not be produced here in the first place.
     *
     * `randomUUID` comes from `node:crypto`, so there is no new
     * dependency.
     */
    private _ensureSessionId(): string {
        if (!this.sessionId) {
            // The 'n' (node) variant without dashes still satisfies the
            // server's shape check, and the prefix keeps the value
            // recognisable in logs.
            this.sessionId = `c${randomUUID().replace(/-/g, '')}`
        }
        return this.sessionId
    }

    /**
     * Inject the module-accessor object after construction from
     * main/index.ts. This avoids circular imports between
     * websocketManager and container modules.
     */
    setModuleAccessors(accessors: { getEnabledModules: () => string[] }): void {
        this.moduleAccessors = accessors
    }

    /**
     * Collect enabled module names for clientState emission.
     * Returns only currently-enabled modules (sparse encoding:
     * absent/disabled modules are omitted from the array).
     */
    collectModuleStates(): string[] {
        if (!this.moduleAccessors) return []
        return this.moduleAccessors.getEnabledModules()
    }

    /**
     * Emit a fresh clientState snapshot immediately, bypassing the
     * 2-second debounce. Used to service server-side request-state
     * commands. Optionally attaches a requestId field so the server
     * can correlate the reply.
     */
    emitFreshClientState(requestId?: string): void {
        this.clientStateChannel.emitFresh(requestId)
    }

    /**
     * Store the active page and trigger a clientState emission.
     * Called by the set-active-page IPC handler in main/index.ts.
     */
    setActivePage(page: string): void {
        this.activePage = page
        this.clientStateChannel.emit('page-change')
    }

    /**
     * Notify that a module was started or stopped. Called by
     * main/index.ts after module start/stop handlers.
     */
    notifyModuleToggled(): void {
        this.clientStateChannel.emit('module-toggle')
    }
    // ── Server command handlers (native methods) ─────────────────
    // Each server→client command from the client:command envelope
    // family is a first-class method here. The dispatcher in
    // setupEventHandlers routes client:command:<name> to these.
    // Server wants a fresh clientState snapshot — reply immediately
    // with the requestId attached for correlation.
    private handleRequestStateCommand(env: unknown): void {
        try {
            const requestId = (env as { requestId?: string } | null)?.requestId
            this.clientStateChannel.emitFresh(requestId)
        } catch { /* ignore */ }
    }
    // Server wants a toast/banner shown to the user. Validates the
    // payload shape, then re-emits locally as 'notice' (main/index.ts
    // forwards it to the renderer over the notice-banner IPC channel).
    private handleNoticeCommand(env: unknown): void {
        try {
            const p = (env as { payload?: unknown } | null)?.payload as {
                id?: unknown
                level?: unknown
                title?: unknown
                body?: unknown
                dismissible?: unknown
                ttlMs?: unknown
            } | undefined
            if (!p || typeof p.id !== 'string' || typeof p.title !== 'string' || typeof p.body !== 'string') return
            const level = p.level
            if (level !== 'info' && level !== 'warn' && level !== 'error') return
            this.emit('notice', {
                id: p.id,
                level: level as 'info' | 'warn' | 'error',
                title: p.title as string,
                body: p.body as string,
                dismissible: p.dismissible === true,
                ttlMs: typeof p.ttlMs === 'number' && p.ttlMs > 0 ? p.ttlMs : 8000,
            })
        } catch { /* ignore */ }
    }
    // Server asks which of the named modules are currently enabled.
    // Replies with the standard clientState payload plus a
    // moduleAvailability map and the requestId (the server's parser
    // ignores extra fields).
    private handleCheckModulesCommand(env: unknown): void {
        try {
            const p = (env as { payload?: unknown } | null)?.payload as { modules?: unknown; requestId?: unknown } | undefined
            if (!Array.isArray(p?.modules)) return
            const enabledModules = new Set(this.collectModuleStates())
            const moduleAvailability: Record<string, boolean> = {}
            for (const m of p.modules as unknown[]) {
                if (typeof m === 'string') moduleAvailability[m] = enabledModules.has(m)
            }
            const requestId = (p?.requestId as string | undefined) ?? (env as { requestId?: string } | null)?.requestId
            const payload: Record<string, unknown> = this.buildClientStatePayload()
            payload.requestId = requestId
            payload.moduleAvailability = moduleAvailability
            if (this.isConnected && this.socket) this.socket.emit('clientState', payload)
        } catch { /* ignore */ }
    }
    // Server pushes a config delta: parameter blocklist patterns
    // and/or default app settings. Blocklist reuses the existing
    // 'parameter-blocklist' local event path; settings merge happens
    // in main/index.ts (only fills undefined keys).
    private handleConfigSyncCommand(env: unknown): void {
        try {
            const p = (env as { payload?: unknown } | null)?.payload as {
                parameterBlocklist?: unknown
                defaultAppSettings?: unknown
            } | undefined
            if (!p) return
            if (Array.isArray(p.parameterBlocklist)) {
                this.emit('parameter-blocklist', { patterns: p.parameterBlocklist })
            }
            if (p.defaultAppSettings && typeof p.defaultAppSettings === 'object' && p.defaultAppSettings !== null) {
                this.emit('config-sync', { defaultAppSettings: p.defaultAppSettings as Record<string, unknown> })
            }
        } catch { /* ignore */ }
    }
    setConfig(config: Partial<ConnectionConfig>): void {
        this.connectionConfig = { ...this.connectionConfig, ...config }
    }

    // Generates a short monotonic linkRequestId. UUID would be overkill for an
    // in-process correlation key; a counter is unique within this renderer session
    // and friendly to server-side log scanning.
    private generateLinkRequestId(): string {
        this.nextRequestId += 1
        return `lri-${Date.now().toString(36)}-${this.nextRequestId.toString(36)}`
    }

    // Registers a pending response handler keyed by the given request id and returns
    // the id the caller should send to the server. The dispatcher installed in
    // setupEventHandlers() resolves/rejects this entry when a matching response
    // arrives on the (possibly new) socket.
    private registerPending(eventName: string, timeoutMs: number): { id: string; promise: Promise<unknown> } {
        const id = this.generateLinkRequestId()
        const promise = new Promise<unknown>((resolve, reject) => {
            const timeoutHandle = setTimeout(() => {
                const entry = this.pendingResponses.get(id)
                if (entry) {
                    this.pendingResponses.delete(id)
                    reject(new Error(`${eventName} timed out after ${timeoutMs}ms`))
                }
            }, timeoutMs)
            this.pendingResponses.set(id, { resolve, reject, timeoutHandle, eventName })
        })
        return { id, promise }
    }

    // Called from the long-lived socket.on() dispatcher in setupEventHandlers().
    private dispatchResponse(eventName: string, payload: any): boolean {
        const id = payload?.linkRequestId
        if (!id) return false
        const entry = this.pendingResponses.get(id)
        if (!entry || entry.eventName !== eventName) return false
        this.pendingResponses.delete(id)
        clearTimeout(entry.timeoutHandle)
        if (payload && payload.success === false) {
            entry.reject(new Error(payload.error || `${eventName} failed`))
        } else {
            entry.resolve(payload)
        }
        return true
    }

    // On socket reconnect we just re-register the dispatch listeners; pending
    // responses are unaffected since they're stored on the manager, not the socket.
    private installResponseDispatchers(socket: Socket): void {
        socket.on('vrchat-link-response', (payload: any) => {
            // If the dispatcher handles it, done. Otherwise fall back to a one-shot
            // (legacy/single-call behaviour) so older server builds that don't echo
            // linkRequestId still resolve the in-flight promise.
            if (this.dispatchResponse('vrchat-link-response', payload)) return
            // Legacy path: no id present. Best-effort resolve of any pending
            // vrchat-link-response entry — but only the most-recent one because we
            // can't safely correlate without an id. Use the onResponse handler registered
            // by the caller for forward-compat via a fallback event.
            const legacyHandler = (this as any).__legacyVrchatLinkHandler
            if (typeof legacyHandler === 'function') legacyHandler(payload)
        })
        socket.on('vrchat-link-status-response', (payload: any) => {
            if (this.dispatchResponse('vrchat-link-status-response', payload)) return
            const legacyHandler = (this as any).__legacyCheckLinkHandler
            if (typeof legacyHandler === 'function') legacyHandler(payload)
        })
    }
    async connect(credentials: Credentials = {}): Promise<ConnectResult> {
        if (this.socket && this.isConnected) {
            // Re-announce the current status so a renderer that (re)issues
            // connect while we're already connected (e.g. after a renderer
            // reload or login/logout cycle) doesn't get stuck waiting for a
            // status push that will never come — pushes only fire on changes.
            this.emit('connection-status', {
                status: 'connected',
                user: this.currentUser
            })
            return { success: true, message: 'Already connected' }
        }
        if (this.socket) {
            this.socket.removeAllListeners()
            this.socket.disconnect()
            this.socket = null
        }
        try {
            const { username, password } = credentials
            if (!username || !password) {
                throw new Error('Username and password are required')
            }
            const { app } = require('electron')
            const clientVersion = app.getVersion()
            const socketUrl = this.connectionConfig.serverUrl
            // Disable TLS verification only when (a) connecting to a non-prod
            // host AND (b) running an unpackaged dev build. Packaged builds
            // ALWAYS verify, regardless of the host string \u2014 this prevents a
            // distributed binary from silently accepting attacker certs if
            // someone points it at a custom host.
            const looksLikeDevHost = !socketUrl.includes('arcosc.app') && !socketUrl.includes('beta.arcosc.app')
            const isPackaged = !!app.isPackaged
            const allowInsecure = looksLikeDevHost && !isPackaged
            // Capture the client's IANA timezone once at connect time.
            // Sent in the Socket.IO query/auth payload so the server can
            // store it alongside client_connection_history (per session).
            // No new dependency \u2014 Intl is built into Node's main process.
            // Falls back to undefined for hosts without ICU data.
            let clientTimezone: string | undefined
            try {
                clientTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
            } catch {
                clientTimezone = undefined
            }
            // The client session id, sent on every handshake.
            //
            // It identifies THIS client installation and is stable
            // across reconnects. The server uses it as one of three
            // independent auth-failure budgets (per-IP, per-account,
            // per-session), so a client that rotates addresses and
            // targets many accounts is still bounded.
            //
            // It is a CORRELATION signal, not a credential — the server
            // never trusts it for authorization. It is generated once
            // per installation and reused, so the budget is per
            // installation rather than per connection.
            const handshakeSessionId = this._ensureSessionId()
            this.socket = io(socketUrl, {
                query: { username, password, clientVersion, timezone: clientTimezone, sessionId: handshakeSessionId },
                transports: ['websocket'],
                autoConnect: false,
                reconnection: this.connectionConfig.autoReconnect,
                reconnectionDelay: this.connectionConfig.reconnectDelay,
                reconnectionDelayMax: this.connectionConfig.reconnectDelay,
                secure: socketUrl.startsWith('wss://'),
                rejectUnauthorized: !allowInsecure,
                forceNew: true
            })
            await this.setupEventHandlers()
            // Install the correlation-id dispatchers on the freshly created socket.
            // These survive Socket.IO internal reconnects because setupEventHandlers
            // is also re-called in those paths, but the dispatchers themselves read
            // pendingResponses from the manager (not the socket) so re-binding is
            // automatic.
            this.installResponseDispatchers(this.socket)
            return new Promise<ConnectResult>((resolve, reject) => {
                const timeout = setTimeout(() => {
                    reject(new Error('Connection timeout'))
                }, 10000)
                this.socket!.once('connect', () => {
                    clearTimeout(timeout)
                    this.isConnected = true
                    this.reconnectAttempts = 0
                    this.currentUser = { username }
                    // The session id is already set by `_ensureSessionId()`
                    // before the handshake, so it is stable across
                    // reconnects. This is a no-op guard for the case
                    // where the connect handler runs without a prior
                    // `_ensureSessionId()` call.
                    this._ensureSessionId()
                    resolve({ 
                        success: true, 
                        message: 'Connected successfully',
                        user: this.currentUser 
                    })
                    // Drain buffered clientState snapshots if any
                    this.clientStateChannel.drainBuffer()
                    // Emit connect reason
                    this.clientStateChannel.emit('connect')
                    // Start heartbeat
                    this.clientStateChannel.startHeartbeat()
                })
                this.socket!.once('connect_error', (error: Error & { type?: string; description?: string; context?: unknown; req?: { url?: string; method?: string; headers?: Record<string, string> } }) => {
                    clearTimeout(timeout)
                    this.isConnected = false
                    this.isAuthenticated = false
                    console.error('WebSocket connection error details:', {
                        message: error.message,
                        type: error.type,
                        description: error.description,
                        context: error.context,
                        req: error.req ? {
                            url: error.req.url,
                            method: error.req.method,
                            headers: error.req.headers
                        } : undefined
                    })
                    reject(new Error(`Connection failed: ${error.message}`))
                })
                this.socket!.connect()
            })
        } catch (error) {
            throw new Error(`WebSocket connection failed: ${(error as Error).message}`)
        }
    }
    async setupEventHandlers(): Promise<void> {
        if (!this.socket) return
        // Universal server → client envelope dispatchers.
        // ARC-OSC sends two envelope families on this socket:
        //   client:command { command, payload, requestId?, ts } — server asks client to DO something
        //   client:update  { topic, data,  requestId?, ts } — server announces a state change
        // OSC continues to use the bare `osc-data` event (high-throughput hot path).
        // Remove any existing listener before registering to prevent stacking across reconnects.
        this.socket.removeAllListeners('client:command')
        this.socket.on('client:command', (env: { command: string; payload?: unknown; requestId?: string; ts?: number } | unknown) => {
            const e = env as { command?: string; payload?: unknown; requestId?: string; ts?: number }
            if (!e || typeof e.command !== 'string') return
            // requestId may live inside payload for some command types (e.g. check-modules)
            const payloadObj = e.payload as { requestId?: string } | undefined
            const requestId = e.requestId ?? payloadObj?.requestId
            try {
                this.emit(`client:command:${e.command}`, { payload: e.payload, requestId, ts: e.ts })
            } catch { /* ignore */ }
        })
        this.socket.on('client:update', (env: { topic: string; data?: Record<string, unknown>; requestId?: string; ts?: number } | unknown) => {
            const e = env as { topic?: string; data?: Record<string, unknown>; requestId?: string; ts?: number }
            if (!e || typeof e.topic !== 'string') return
            try {
                this.emit(`client:update:${e.topic}`, { data: e.data ?? {}, requestId: e.requestId, ts: e.ts })
            } catch { /* ignore */ }
        })
        // ── Server → client command handlers ──────────────────────────
        // Each command is a native method below — the wiring here is
        // just the event-name → method table (reconnect-safe: these
        // are re-registered per setupEventHandlers call on a fresh
        // socket, so no stacking is possible).
        // NOTE: the handlers themselves are registered on the manager's
        // event bus in the constructor (the envelope dispatcher above
        // re-emits client:command there). Nothing socket-level to bind
        // for individual commands.
        // Install (or re-install) the request-id correlation dispatchers so any
        // response that arrives after a Socket.IO internal reconnect still
        // resolves the corresponding pending promise.
        this.installResponseDispatchers(this.socket)
        this.socket.on('connect', () => {
            this.isConnected = true
            this.reconnectAttempts = 0
            this.emit('connection-status', {
                status: 'connected',
                user: this.currentUser
            })
            this.connectedAt = Date.now()
        })
        this.socket.on('disconnect', (reason: string) => {
            this.isConnected = false
            this.isAuthenticated = false
            this.connectedAt = 0
            this.emit('connection-status', {
                status: 'disconnected',
                reason
            })
            if (reason === 'io server disconnect' && this.socket && this.connectionConfig.autoReconnect) {
                try {
                    this.socket.connect()
                } catch { /* ignore — next reconnect cycle will retry */ }
            }
        })
        this.socket.on('connect_error', (error: Error) => {
            this.isConnected = false
            this.isAuthenticated = false
            this.reconnectAttempts++
            console.error('WebSocket connection error:', {
                message: error.message,
                attempts: this.reconnectAttempts,
                serverUrl: this.connectionConfig.serverUrl
            })
            this.emit('connection-error', { 
                error: error.message,
                attempts: this.reconnectAttempts
            })
        })
        this.socket.on('connection-status', (data: { status: string }) => {
            if (data.status === 'connected') {
                this.isAuthenticated = true
                this.emit('authenticated', data)
            }
        })
        this.socket.on('osc-data', (data: unknown) => {
            this.emit('osc-data', data)
        })
        this.socket.on('avatar-change', (data: unknown) => {
            console.log('WebSocket received avatar-change:', data)
            this.emit('avatar-change', data)
        })
        this.socket.on('avatar-state-confirmed', (data: unknown) => {
            this.emit('avatar-state-confirmed', data)
        })
        this.socket.on('parameter-update', (data: unknown) => {
            this.emit('parameter-update', data)
        })
        this.socket.on('server-message', (data: unknown) => {
            this.emit('server-message', data)
        })
        // Server-initiated prompt asking for our current VRChat location
        // context. No longer answered: the client does not forward instance
        // or player roster data to the server. The server treats the
        // silence as "unknown", which is the intended outcome.
        // Server confirms it received our final shutdown batch.
        // We log at info for diagnostics; no further action.
        this.socket.on('statusFlushAck', (_data: { received?: boolean; ts?: number } | unknown) => {
            try { (require('../services/debugger').default.info
                ?? console.info)('[WebSocketManager] server acknowledged statusFlushAck') } catch { /* ignore */ }
        })
        this.socket.on('panel-connections-update', (data: unknown) => {
            this.emit('panel-connections-update', data)
        })
        // Server-pushed visitor roster. Arrives on the same debounce as the
        // panel-connection counts, so the side panel and the panel cards never
        // disagree about how many people are connected.
        this.socket.on('visitor-roster-update', (data: unknown) => {
            const visitors = (data as { visitors?: unknown[] })?.visitors
            console.log('WebSocket received visitor-roster-update:', Array.isArray(visitors) ? visitors.length : 0, 'entries')
            this.emit('visitor-roster-update', data)
        })
        this.socket.on('feedback-update', (data: unknown) => {
            this.emit('feedback-update', data)
        })
        this.socket.on('parameter-blocklist', (data: { patterns?: unknown[] }) => {
            console.log('WebSocket received parameter-blocklist:', data?.patterns?.length || 0, 'patterns')
            this.emit('parameter-blocklist', data)
        })
        this.socket.on('suppress-parameters', (data: { addresses?: unknown[] }) => {
            console.log('WebSocket received suppress-parameters:', data?.addresses?.length || 0, 'addresses')
            this.emit('suppress-parameters', data)
        })
        this.socket.on('unsuppress-parameters', (data: { addresses?: unknown[] }) => {
            console.log('WebSocket received unsuppress-parameters:', data?.addresses?.length || 0, 'addresses')
            this.emit('unsuppress-parameters', data)
        })
        this.socket.on('unsuppress-denied', (data: { address?: string; reason?: string }) => {
            console.log('WebSocket received unsuppress-denied:', data?.address, 'reason:', data?.reason)
            this.emit('unsuppress-denied', data)
        })
    }
    /**
     * Stop the clientState telemetry channel and close the socket.
     * Called from app.on('before-quit') and explicit disconnect paths.
     *
     * `flushed` and `pending` describe the shutdown batch exchange;
     * with no batch pending, both stay at their zero values.
     */
    flushAndClose(): { flushed: boolean; pending: number } {
        this.clientStateChannel.stop()
        try { this.disconnect() } catch { /* ignore */ }
        return { flushed: false, pending: 0 }
    }
    disconnect(): { success: boolean; message: string } {
        this.clientStateChannel.stop()
        if (this.socket) {
            this.socket.removeAllListeners()
            this.socket.disconnect()
            this.socket = null
        }
        this.isConnected = false
        this.isAuthenticated = false
        this.currentUser = null
        this.reconnectAttempts = 0
        this.emit('connection-status', { status: 'disconnected' })
        this.eventHandlers.clear()
        return { success: true, message: 'Disconnected successfully' }
    }
    sendOscData(data: unknown): { success: boolean } {
        if (!this.isConnected || !this.socket) {
            throw new Error('Not connected to server')
        }
        this.socket.emit('osc-data', data)
        return { success: true }
    }
    requestUnsuppress(address: string): void {
        if (!this.isConnected || !this.socket) {
            throw new Error('Not connected to server')
        }
        this.socket.emit('request-unsuppress', { address })
    }
    requestClearAllSuppressions(): Promise<{ success: boolean; count?: number; cooldown?: boolean; remainingMs?: number; error?: string }> {
        if (!this.isConnected || !this.socket) {
            return Promise.reject(new Error('Not connected to server'))
        }
        return new Promise((resolve) => {
            this.socket!.once('clear-all-suppressed-ack', resolve)
            this.socket!.emit('request-clear-all-suppressed')
        })
    }
    setPanelState(kind: string, value: boolean): Promise<{ success: boolean; kind?: string; value?: boolean; changed?: boolean; error?: string }> {
        if (!this.isConnected || !this.socket) {
            return Promise.reject(new Error('Not connected to server'))
        }
        return new Promise((resolve) => {
            this.socket!.once('set-panel-state-ack', resolve)
            this.socket!.emit('set-panel-state', { kind, value })
            setTimeout(() => {
                this.socket?.off('set-panel-state-ack', resolve as any)
                resolve({ success: false, error: 'Request timed out' })
            }, 10000)
        })
    }
    /**
     * One request/ack round trip against the server.
     *
     * Every visitor-moderation call has the same shape — emit, wait for the
     * paired ack, time out into a failure result rather than hanging — so it is
     * factored out here instead of being repeated five times.
     *
     * Both failure modes are logged. A silent timeout was indistinguishable
     * from a server-side refusal in the UI, so a moderation action that never
     * landed looked identical to one that was rejected.
     */
    private _requestAck<T>(event: string, payload: any, ackEvent: string, timeoutMs = 10000): Promise<T> {
        if (!this.isConnected || !this.socket) {
            console.warn(`[visitor] ${event} refused — not connected to server`)
            return Promise.resolve({ success: false, error: 'Not connected to server' } as T)
        }
        return new Promise<T>((resolve) => {
            let settled = false
            const done = (value: any): void => {
                if (settled) return
                settled = true
                this.socket?.off(ackEvent, done as any)
                if (value && value.success === false) {
                    console.warn(`[visitor] ${event} failed: ${value.error ?? 'unknown error'}`)
                }
                resolve(value as T)
            }
            this.socket!.once(ackEvent, done)
            this.socket!.emit(event, payload)
            setTimeout(() => {
                if (settled) return
                console.warn(`[visitor] ${event} timed out after ${timeoutMs}ms`)
                done({ success: false, error: 'Request timed out' })
            }, timeoutMs)
        })
    }
    /**
     * Fetch the caller's panel visitor roster.
     *
     * Returns callsigns only — no IP, user agent, or account name ever reaches
     * the client, so the renderer has nothing identifying to leak. The response
     * also carries `banLimits`, the staff-configured ban window, so the UI can
     * label the confirm step with the policy the server will actually apply.
     */
    getVisitorRoster(): Promise<{ success: boolean; visitors?: PanelVisitor[]; banLimits?: { maxHours: number; defaultHours: number }; error?: string }> {
        return this._requestAck('get-visitor-roster', {}, 'visitor-roster')
    }
    /** Terminate one visitor's connection to the caller's panel. */
    disconnectVisitor(callsign: string): Promise<{ success: boolean; callsign?: string; error?: string }> {
        return this._requestAck('visitor-disconnect', { callsign }, 'visitor-disconnect-ack')
    }
    /**
     * Ban one visitor, then disconnect them if they are still connected.
     *
     * Only the callsign is sent. The server resolves it against the caller's own
     * live sockets (or their own history rows) and derives the ban identity
     * itself, so the client cannot name an arbitrary person.
     *
     * `durationHours` is a REQUEST. The server clamps it to the staff-configured
     * maximum and measures the window from the visitor's last connection. There
     * is no `permanent` option — owners cannot place permanent bans.
     */
    banVisitor(callsign: string, options: { durationHours?: number; reason?: string } = {}): Promise<{ success: boolean; callsign?: string; expiresAt?: number | null; error?: string }> {
        return this._requestAck('visitor-ban', { callsign, ...options }, 'visitor-ban-ack')
    }
    /** Fetch the caller's visitor ban list. */
    getVisitorBans(): Promise<{ success: boolean; bans?: PanelVisitorBan[]; error?: string }> {
        return this._requestAck('get-visitor-bans', {}, 'visitor-bans')
    }
    /** Lift one of the caller's bans. */
    unbanVisitor(banId: number): Promise<{ success: boolean; banId?: number; error?: string }> {
        return this._requestAck('visitor-unban', { banId }, 'visitor-unban-ack')
    }
    /**
     * Record the owner's verdict on one connection.
     *
     * A LABEL, not a moderation action: it never disconnects or bans anyone.
     * The server resolves the callsign against the caller's own connections and
     * snapshots the connection's shape at verdict time, so the label stays
     * meaningful after the history row ages out.
     */
    submitVisitorFeedback(callsign: string, verdict: 'good' | 'abusive', note?: string): Promise<{ success: boolean; callsign?: string; verdict?: 'good' | 'abusive'; error?: string }> {
        return this._requestAck('visitor-feedback', { callsign, verdict, ...(note ? { note } : {}) }, 'visitor-feedback-ack')
    }
    /** Fetch the caller's own connection feedback history. */
    getVisitorFeedback(): Promise<{ success: boolean; feedback?: PanelConnectionFeedback[]; error?: string }> {
        return this._requestAck('get-visitor-feedback', {}, 'visitor-feedback-list')
    }
    /**
     * Toggle autostatus telemetry.
     *
     * Gates the `clientState` channel (active page + enabled modules +
     * session id). Safe to call before connect — the snapshot fires on
     * the next connect.
     */
    setTelemetryEnabled(enabled: boolean): void {
        const wasEnabled = this.telemetryEnabled
        this.telemetryEnabled = enabled === true
        if (!wasEnabled && this.telemetryEnabled) {
            // Just turned on — drain any buffered clientState snapshots
            this.clientStateChannel.drainBuffer()
        }
        if (wasEnabled && !this.telemetryEnabled) {
            // Turning off — stop heartbeat and clear pending debounce
            this.clientStateChannel.stop()
        }
        if (this.isConnected && this.socket) {
            try { this.socket.emit('clientState', this.buildClientStatePayload()) } catch { /* ignore */ }
        }
    }
    private handleTelemetryCommand(env: unknown): void {
        try {
            const p = (env as { payload?: unknown } | null)?.payload as { enabled?: unknown } | undefined
            if (!p || typeof p.enabled !== 'boolean') return
            this.setTelemetryEnabled(p.enabled)
            try {
                const saver = (globalThis as any).__arc_saveClientTelemetry
                if (typeof saver === 'function') saver(p.enabled)
            } catch { /* ignore */ }
            this.emit('telemetry-changed', { enabled: p.enabled, source: 'server' })
        } catch { /* ignore */ }
    }
    // Server says a newer release exists. This is a NUDGE only: the client
    // updates itself from GitHub, so the payload is forwarded to the
    // renderer (Settings card + sidebar badge) and nothing else happens.
    // A malformed payload is ignored rather than treated as an error.
    private handleUpdateAvailableCommand(env: unknown): void {
        try {
            const p = (env as { payload?: unknown } | null)?.payload as {
                currentVersion?: unknown
                latestVersion?: unknown
                minimumVersion?: unknown
                notesUrl?: unknown
            } | undefined
            if (!p || typeof p.latestVersion !== 'string') return
            this.emit('update-available', {
                currentVersion: typeof p.currentVersion === 'string' ? p.currentVersion : this.readAppVersion(),
                latestVersion: p.latestVersion,
                minimumVersion: typeof p.minimumVersion === 'string' ? p.minimumVersion : null,
                notesUrl: typeof p.notesUrl === 'string' ? p.notesUrl : null
            })
        } catch { /* ignore */ }
    }
    // Read app.getVersion() lazily. Returns 'unknown' on any
    // failure (e.g. when this is called outside Electron).
    private readAppVersion(): string {
        try {
            const { app } = require('electron')
            return app?.getVersion?.() ?? 'unknown'
        } catch { return 'unknown' }
    }
    sendMessage(event: string, data: unknown): Promise<unknown> {
        return new Promise((resolve, reject) => {
            if (!this.isConnected || !this.socket) {
                reject(new Error('Not connected to server'))
                return
            }
            const responseEvents: Record<string, string> = {
                'submit-feedback': 'feedback-response',
                'get-feedback-list': 'feedback-list-response',
                'vote-feedback': 'vote-feedback-response',
                'get-user-feedback-stats': 'user-feedback-stats-response',
                'submit-crash-report': 'crash-report-response'
            }
            if (responseEvents[event]) {
                const responseHandler = (response: { success?: boolean; error?: string }) => {
                    if (response.success !== false) {
                        resolve(response)
                    } else {
                        reject(new Error(response.error || 'Request failed'))
                    }
                }
                this.socket.once(responseEvents[event], responseHandler)
                this.socket.emit(event, data)
                setTimeout(() => {
                    this.socket!.off(responseEvents[event], responseHandler)
                    reject(new Error('Request timed out'))
                }, 10000)
            } else {
                this.socket.emit(event, data)
                resolve({ success: true })
            }
        })
    }
    sendVRChatLink(vrchatUserId: string, vrchatUsername: string): Promise<unknown> {
        if (!this.isConnected || !this.socket) {
            return Promise.reject(new Error('Not connected to server'))
        }
        // Use the correlation-id dispatcher so a Socket.IO reconnect mid-flight
        // doesn't orphan the in-flight request. The server echoes linkRequestId
        // back in its response; installResponseDispatchers() reads it and
        // resolves/rejects the matching pending entry.
        const { id, promise } = this.registerPending('vrchat-link-response', 10000)
        this.socket.emit('link-vrchat-account', {
            vrchatUserId,
            vrchatUsername,
            linkRequestId: id
        })
        return promise
    }
    checkVRChatLink(): Promise<unknown> {
        if (!this.isConnected || !this.socket) {
            return Promise.reject(new Error('Not connected to server'))
        }
        // Correlation-id dispatch — see sendVRChatLink() above.
        const { id, promise } = this.registerPending('vrchat-link-status-response', 5000)
        this.socket.emit('check-vrchat-link', { linkRequestId: id })
        return promise
    }
    getStatus(): { isConnected: boolean; isAuthenticated: boolean; currentUser: { username: string } | null; reconnectAttempts: number; serverUrl: string } {
        return {
            isConnected: this.isConnected,
            isAuthenticated: this.isAuthenticated,
            currentUser: this.currentUser,
            reconnectAttempts: this.reconnectAttempts,
            serverUrl: this.connectionConfig.serverUrl
        }
    }
    on(event: string, handler: EventHandler): void {
        if (!this.eventHandlers.has(event)) {
            this.eventHandlers.set(event, new Set())
        }
        this.eventHandlers.get(event)!.add(handler)
    }
    off(event: string, handler: EventHandler): void {
        if (this.eventHandlers.has(event)) {
            this.eventHandlers.get(event)!.delete(handler)
        }
    }
    emit(event: string, data: unknown): void {
        if (this.eventHandlers.has(event)) {
            this.eventHandlers.get(event)!.forEach(handler => {
                try {
                    handler(data)
                } catch (error) {
                    console.error(`Error in event handler for ${event}:`, error)
                }
            })
        }
    }
    removeAllListeners(event?: string): void {
        if (event) {
            this.eventHandlers.delete(event)
        } else {
            this.eventHandlers.clear()
        }
    }
}
export default WebSocketManager