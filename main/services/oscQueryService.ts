/**
 * OSCQueryService - Manages OSC Query protocol for VRChat integration
 * 
 * This service provides OSC Query functionality which allows VRChat to discover
 * the ARC-OSC Client automatically and subscribe to specific parameters.
 * 
 * Key Features:
 * - Automatic service discovery via mDNS
 * - HTTP server for OSC Query protocol
 * - Parameter subscription management
 * - Integration with existing OSC service
 */
import http from 'node:http'
import dgram from 'node:dgram'
import { isIPv4 } from 'node:net'
import { Bonjour, Service, Browser } from 'bonjour-service'
import { EventEmitter } from 'node:events'
import osc from 'osc'
import { URL } from 'node:url'
import os from 'node:os'
import debug from './debugger.js'

const OSCQAccess = {
    NO_VALUE: 0,
    READONLY: 1,
    WRITEONLY: 2,
    READWRITE: 3,
} as const

const OSCTypeSimple = {
    INT: "i",
    FLOAT: "f",
    STRING: "s",
    BLOB: "b",
    TRUE: "T",
    FALSE: "F",
} as const

const EXTENSIONS = {
    ACCESS: true,
    VALUE: true,
    RANGE: true,
    DESCRIPTION: true,
    TAGS: true,
    CRITICAL: true,
    CLIPMODE: true,
} as const

const DEFAULT_BIND_ADDRESS = '0.0.0.0'
const DEFAULT_FALLBACK_ADDRESS = '0.0.0.0'
const DEFAULT_FALLBACK_IP = '127.0.0.1'

interface OscQueryNode {
    description?: string
    access?: number
    name?: string
    children?: Record<string, OscQueryNode>
    [key: string]: unknown
}

interface OscQuerySerializedNode {
    FULL_PATH: string
    DESCRIPTION?: string
    ACCESS?: number
    CONTENTS?: Record<string, OscQuerySerializedNode>
}

interface MdnsService {
    name?: string
    port?: number
    host?: string
    addresses?: string[]
    referer?: { address?: string }
}

interface SuppressionMetadata {
    [address: string]: unknown
}

// bonjour-service 1.3.x exposes no public announce/error transport API.
// Keep this version-sensitive access isolated and covered by the wire-level test.
type MdnsTransport = EventEmitter & {
    respond(records: ReturnType<Service['records']>, callback: (error?: Error) => void): void
}

class OSCQueryService extends EventEmitter {
    httpPort: number | null
    oscPort: number | null
    assignedHttpPort: number | null
    assignedOscPort: number | null
    httpServer: http.Server | null
    oscUdpPort: InstanceType<typeof osc.UDPPort> | null
    vrchatListenerPort: dgram.Socket | null
    bonjour: InstanceType<typeof Bonjour> | null
    bonjourService: Service | null
    // Separate service for the OSC UDP port. VRChat's OSC UDP layer
    // looks up _osc._udp.local to find where to send OSC data — without
    // this, only the OSCQuery HTTP query path works.
    oscUdpBonjourService: Service | null
    isRunning: boolean
    appName: string | null
    assignedAppName: string | null
    unsubscriptions: Set<string>
    hardcodedUnsubscriptions: Set<string>
    _discoveryTimer: ReturnType<typeof setTimeout> | null
    _discoveryInterval: ReturnType<typeof setInterval> | null
    _currentVRChatOscQueryAddress: string | null
    _currentVRChatOscAddress: string | null
    _currentVRChatServiceName: string | null
    _lockedSourceIp: string | null
    _discoveredVRChat: Map<string, { name: string; ip: string; oscPort: number | null; local: boolean }>
    _livenessCheckFailures: number
    _lastOscMessageTime: number | null
    _oscFlowMonitorInterval: ReturnType<typeof setInterval> | null
    _reAdvertiseInterval: ReturnType<typeof setInterval> | null
    _persistentBrowser: Browser | null
    _discoveryInFlight = new Set<string>()
    _discoveryGeneration = 0
    oscAdvertisedIp: string | null
    _localIpAddresses: string[]
    bindAddress: string
    LIVENESS_FAILURE_THRESHOLD: number
    OSC_FLOW_TIMEOUT_WARNING: number
    OSC_FLOW_TIMEOUT_RECONNECT: number
    READVERTISE_INTERVAL: number
    serverBlocklist: Set<string>
    serverSuppressions: Set<string>
    // Compiled matcher cache for the per-message unsubscription filter.
    // Rebuilt lazily whenever any of the source sets change, never per message.
    _matcherDirty: boolean
    _exactMatchers: Set<string>
    _wildcardMatchers: RegExp[]
    serverSuppressionMetadata: SuppressionMetadata
    localOnlyPatterns: Set<string>
    // Compiled matcher cache for local-only patterns (same glob syntax as
    // the blocklist). Rebuilt lazily on change, never per message.
    _localOnlyExact: Set<string>
    _localOnlyWildcard: RegExp[]
    rootNode: OscQueryNode
    constructor() {
        super()
        this.httpPort = null
        this.oscPort = null
        this.assignedHttpPort = null // Persistent HTTP port (assigned once, reused on restart)
        this.assignedOscPort = null  // Persistent OSC port (assigned once, reused on restart)
        this.httpServer = null
        this.oscUdpPort = null // OSC UDP listener on random port (for OSC Query protocol)
        this.vrchatListenerPort = null // Passive listener on port 9001 (VRChat's default output)
        this.bonjour = null
        this.bonjourService = null
        this.oscUdpBonjourService = null
        this.isRunning = false
        this.appName = null // Will be generated once and reused
        this.assignedAppName = null // Persistent service name (assigned once, reused on restart)
        this.unsubscriptions = new Set() // Paths to ignore (unsubscribe from)
        this.hardcodedUnsubscriptions = new Set() // Hardcoded paths that cannot be removed
        this._discoveryTimer = null
        this._discoveryInterval = null // Continuous discovery interval
        this._currentVRChatOscQueryAddress = null // Track current VRChat OSCQuery address
        this._currentVRChatOscAddress = null // Track current VRChat OSC address
        this._currentVRChatServiceName = null // Track VRChat's service name to detect restarts
        this._lockedSourceIp = null // Pinned VRChat source IP (household disambiguation)
        this._discoveredVRChat = new Map() // Every VRChat instance seen via mDNS
        // Liveness & health monitoring
        this._livenessCheckFailures = 0 // Count consecutive liveness check failures
        this._lastOscMessageTime = null // Track last received OSC message
        this._oscFlowMonitorInterval = null // Monitor OSC data flow
        this._reAdvertiseInterval = null // Periodic mDNS re-advertisement
        this._persistentBrowser = null // Long-lived mDNS browser
        // Network configuration
        this.oscAdvertisedIp = null // IP address to advertise in HOST_INFO
        this._localIpAddresses = [] // Cache of local IP addresses
        this.bindAddress = DEFAULT_BIND_ADDRESS
        // Configuration constants
        this.LIVENESS_FAILURE_THRESHOLD = 4 // Failures before clearing connection
        this.OSC_FLOW_TIMEOUT_WARNING = 30000 // 30s without data = warning
        this.OSC_FLOW_TIMEOUT_RECONNECT = 60000 // 60s without data = reconnect
        this.READVERTISE_INTERVAL = 30000 // Re-advertise every 30 seconds
        // Hardcode heartrate parameter to never be forwarded to ARC
        this.hardcodedUnsubscriptions.add('/avatar/parameters/ARCOSC/Heartrate/*')
        // Hardcode face tracking parameters
        this.hardcodedUnsubscriptions.add('/avatar/parameters/v2/*')
        this.hardcodedUnsubscriptions.add('/avatar/parameters/FT/*')
        this.hardcodedUnsubscriptions.add('/avatar/parameters/EyeTracking*')
        this.hardcodedUnsubscriptions.add('/avatar/parameters/LipTracking*')
        // SRanipal / Vive face tracking parameters
        this.hardcodedUnsubscriptions.add('/avatar/parameters/Face/*')
        this.hardcodedUnsubscriptions.add('/avatar/parameters/Eye/*')
        this.hardcodedUnsubscriptions.add('/avatar/parameters/Lip/*')
        // OSC Trackers / body tracking
        this.hardcodedUnsubscriptions.add('/tracking/*')
        // Server-managed blocklist (pushed from ARC-OSC server, cannot be removed by user)
        this.serverBlocklist = new Set()
        // Server-managed suppressions (dynamic, from rate monitoring)
        this.serverSuppressions = new Set()
        // Compiled matcher cache (see _ensureMatchers)
        this._matcherDirty = true
        this._exactMatchers = new Set()
        this._wildcardMatchers = []
        // Local-only addresses: received by modules but never forwarded to the server
        this.localOnlyPatterns = new Set()
        this._localOnlyExact = new Set()
        this._localOnlyWildcard = []
        // Per-address metadata from server (isPanelParam, isInAvatarJson)
        this.serverSuppressionMetadata = {}
        // Root node for OSC parameter tree
        this.rootNode = {
            description: "ARC OSC Client - VRChat Integration",
            access: OSCQAccess.NO_VALUE,
            children: {}
        }
    }
    /**
     * Initialize the OSC Query service
     * @param {number} legacyPort - Legacy OSC port (not used, kept for compatibility)
     * @param {number} httpPort - Optional HTTP port (auto-detected if not provided)
     * @param {string} bindAddress - IP address to bind to (default: '0.0.0.0', all interfaces)
     */
    async initialize(legacyPort: number | null = null, httpPort: number | null = null, bindAddress = DEFAULT_BIND_ADDRESS): Promise<void> {
        // Reuse previously assigned ports if they exist (for persistent VRChat connection)
        // Otherwise, assign new random ports on first initialization
        if (this.assignedOscPort === null || !(await this._isPortAvailable(this.assignedOscPort, 'udp'))) {
            if (this.assignedOscPort !== null) {
                console.log(`[OSCQuery] Previously assigned OSC Port ${this.assignedOscPort} is no longer available, reassigning`)
            }
            this.assignedOscPort = await this._findAvailablePort(22000, 50000, 'udp')
            console.log(`[OSCQuery] Assigned OSC Port: ${this.assignedOscPort}`)
        } else {
            console.log(`[OSCQuery] Reusing previously assigned OSC Port: ${this.assignedOscPort}`)
        }
        this.oscPort = this.assignedOscPort
        // Find available HTTP port if not specified
        if (!httpPort) {
            if (this.assignedHttpPort === null || !(await this._isPortAvailable(this.assignedHttpPort))) {
                if (this.assignedHttpPort !== null) {
                    console.log(`[OSCQuery] Previously assigned HTTP Port ${this.assignedHttpPort} is no longer available, reassigning`)
                }
                this.assignedHttpPort = await this._findAvailablePort(22000, 50000)
                console.log(`[OSCQuery] Assigned HTTP Port: ${this.assignedHttpPort}`)
            } else {
                console.log(`[OSCQuery] Reusing previously assigned HTTP Port: ${this.assignedHttpPort}`)
            }
            this.httpPort = this.assignedHttpPort
        } else {
            this.httpPort = httpPort
            this.assignedHttpPort = httpPort; // Store explicitly provided port
        }
        // Store bind address for use during start
        this.bindAddress = bindAddress || DEFAULT_FALLBACK_ADDRESS
        // Include virtual adapters when identifying packets originating on this PC.
        this._localIpAddresses = Object.values(os.networkInterfaces()).flatMap(
            entries => (entries ?? []).filter(entry => entry.family === 'IPv4').map(entry => entry.address))
        // Determine the advertised OSC IP based on bind address
        if (this.bindAddress === DEFAULT_FALLBACK_ADDRESS) {
            // Advertise a real LAN IP so both same-machine and remote VRChat can
            // reach the OSC receiver; loopback only when no LAN interface exists.
            this.oscAdvertisedIp = this._selectAdvertisedIp()
        } else {
            // Specific bind address — advertise it directly
            this.oscAdvertisedIp = this.bindAddress
        }
        console.log(`[OSCQuery] Initializing with OSC Port: ${this.oscPort}, HTTP Port: ${this.httpPort}, Bind Address: ${this.bindAddress}`)
        console.log(`[OSCQuery] Network Configuration:`)
        console.log(`  - Advertised IP: ${this.oscAdvertisedIp}`)
        console.log(`  - Local IPs: ${this._localIpAddresses.join(', ') || 'none detected'}`)

        // Setup OSC Query endpoints
        this._setupEndpoints()
    }
    /**
     * Setup default OSC Query endpoints for VRChat
     * @private
     */
    _setupEndpoints(): void {
        // Add avatar parameters endpoint
        this._addNode('/avatar/parameters', {
            description: 'VRChat Avatar Parameters',
            access: OSCQAccess.WRITEONLY,
        })
        // Add chatbox input endpoint
        this._addNode('/chatbox/input', {
            description: 'VRChat Chatbox Input',
            access: OSCQAccess.WRITEONLY,
        })
        // Add input controls endpoint
        this._addNode('/input', {
            description: 'VRChat Input Controls',
            access: OSCQAccess.WRITEONLY,
        })
    }
    /**
     * Add a node to the OSC parameter tree
     * @private
     */
    _addNode(path: string, params: Partial<OscQueryNode>): void {
        const pathParts = path.split('/').filter(p => p !== '')
        let currentNode = this.rootNode
        for (let i = 0; i < pathParts.length; i++) {
            const part = pathParts[i]
            if (!currentNode.children) {
                currentNode.children = {}
            }
            if (!currentNode.children[part]) {
                currentNode.children[part] = {
                    name: part,
                    children: {}
                }
            }
            // If this is the last part, set the parameters
            if (i === pathParts.length - 1) {
                currentNode.children[part] = {
                    ...currentNode.children[part],
                    ...params
                }
            }
            currentNode = currentNode.children[part]
        }
    }
    /**
     * Serialize node to OSC Query JSON format
     * @private
     */
    _serializeNode(node: OscQueryNode, fullPath: string): OscQuerySerializedNode {
        const result: OscQuerySerializedNode = {
            FULL_PATH: fullPath || '/'
        }
        if (node.description) {
            result.DESCRIPTION = node.description
        }
        if (node.access !== undefined) {
            result.ACCESS = node.access
        } else if (node.children && Object.keys(node.children).length > 0) {
            result.ACCESS = OSCQAccess.NO_VALUE
        }
        if (node.children && Object.keys(node.children).length > 0) {
            result.CONTENTS = {}
            for (const [name, child] of Object.entries(node.children)) {
                const childPath = fullPath === '/' ? `/${name}` : `${fullPath}/${name}`
                result.CONTENTS[name] = this._serializeNode(child, childPath)
            }
        }
        return result
    }
    /**
     * HTTP request handler
     * @private
     */
    _handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
        if (req.method !== 'GET') {
            res.statusCode = 400
            res.end()
            return
        }
        const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
        const query = url.search.length > 0 ? url.search.substring(1) : null
        const clientIP = req.socket.remoteAddress
        // Log incoming requests to help debug VRChat communication
        debug.trace(`[OSCQuery] HTTP request from ${clientIP}: ${req.url}`)
        // Handle HOST_INFO query
        if (query === 'HOST_INFO') {
            const hostInfo = {
                NAME: this.appName,
                EXTENSIONS,
                OSC_IP: this.oscAdvertisedIp,
                OSC_PORT: this.oscPort,
                OSC_TRANSPORT: 'UDP',
            }
            debug.trace(`[OSCQuery] Responding with HOST_INFO: OSC_IP=${this.oscAdvertisedIp}, OSC_PORT=${this.oscPort}`)
            this._respondJson(hostInfo, res)
            return
        }
        // Navigate to requested node
        const pathParts = url.pathname.split('/').filter(p => p !== '')
        let node = this.rootNode
        let currentPath = ''
        for (const part of pathParts) {
            if (!node.children || !node.children[part]) {
                res.statusCode = 404
                res.end()
                return
            }
            node = node.children[part]
            currentPath += '/' + part
        }
        // Return serialized node
        const fullPath = currentPath || '/'
        const serialized = this._serializeNode(node, fullPath)
        this._respondJson(serialized, res)
    }
    /**
     * Send JSON response
     * @private
     */
    _respondJson(json: unknown, res: http.ServerResponse): void {
        res.setHeader('Content-Type', 'application/json')
        res.write(JSON.stringify(json))
        res.end()
    }
    /**
     * Handle received OSC messages and check against unsubscriptions
     * By default, all messages are forwarded unless they match an unsubscription pattern
     * @private
     */
    _handleOscMessage(oscMsg: { address: string; args?: { value?: unknown; type?: string }[] }, packetInfo?: { address?: string }): void {
        const address = oscMsg.address
        // Update last OSC message time for health monitoring
        this._lastOscMessageTime = Date.now()
        // Source lock: when the user has pinned a VRChat instance, ignore packets
        // from any other machine on the network. This is routing only — the value
        // is never inspected, clamped or limited.
        if (this._lockedSourceIp && packetInfo?.address && packetInfo.address !== this._lockedSourceIp) {
            return
        }
        // Check if this message matches any unsubscription (if so, ignore it)
        const isUnsubscribed = this._matchesUnsubscription(address)
        if (isUnsubscribed) {
            // Silently ignore messages that match unsubscription patterns
            return
        }
        // Parse OSC value from args
        let value = null
        let type = 'f'; // default type
        if (oscMsg.args && oscMsg.args.length > 0) {
            const arg = oscMsg.args[0]
            value = arg.value
            type = arg.type || 'f'
        }
        // Emit the OSC message for forwarding
        this.emit('osc-message', {
            address: address,
            value: value,
            type: type,
            timestamp: Date.now()
        })
    }
    /**
     * Check if an OSC address matches any unsubscription pattern
     * @private
     */
    _matchesUnsubscription(address: string): boolean {
        // All four source sets are folded into one exact-match Set and one
        // list of precompiled RegExps. Rebuilding those per message dominated
        // the cost of this filter, almost entirely in `new RegExp` allocation
        // for the wildcard patterns.
        this._ensureMatchers()
        if (this._exactMatchers.has(address)) {
            return true
        }
        for (const regex of this._wildcardMatchers) {
            if (regex.test(address)) {
                return true
            }
        }
        return false
    }
    /**
     * Mark the compiled matcher cache stale. Every mutator of
     * hardcodedUnsubscriptions / serverBlocklist / serverSuppressions /
     * unsubscriptions must call this.
     * @private
     */
    _invalidateMatchers(): void {
        this._matcherDirty = true
    }
    /**
     * Rebuild the exact-match Set and wildcard RegExp list from the four
     * source sets. Called once per change, not once per message.
     * @private
     */
    _ensureMatchers(): void {
        if (!this._matcherDirty) {
            return
        }
        const exact = new Set<string>()
        const wildcards: RegExp[] = []
        const seen = new Set<string>()
        const collect = (patterns: Set<string>): void => {
            for (const pattern of patterns) {
                if (seen.has(pattern)) {
                    continue
                }
                seen.add(pattern)
                if (pattern.includes('*')) {
                    // Same translation the old per-call path used; only the
                    // exact-equality short-circuit for `*` patterns is dropped.
                    const regexPattern = pattern.replace(/\//g, '\\/').replace(/\*/g, '.*')
                    try {
                        wildcards.push(new RegExp(`^${regexPattern}$`))
                    } catch (error) {
                        // A malformed pattern (e.g. server-pushed `/bad/(*`)
                        // must not poison the whole cache or throw once per
                        // message. Skip it and keep the rest.
                        const err = error as Error
                        console.warn(`[OSCQuery] Ignoring invalid unsubscription pattern "${pattern}": ${err.message}`)
                    }
                } else {
                    exact.add(pattern)
                }
            }
        }
        collect(this.hardcodedUnsubscriptions)
        collect(this.serverBlocklist)
        collect(this.serverSuppressions)
        collect(this.unsubscriptions)
        this._exactMatchers = exact
        this._wildcardMatchers = wildcards
        // Local-only patterns use the same glob syntax, compiled into their
        // own cache so a leash name containing `*` matches correctly.
        // Case-insensitive, matching the server's whitelist matcher, so an
        // address that the server treats as protected is also kept local here.
        const localExact = new Set<string>()
        const localWildcards: RegExp[] = []
        for (const pattern of this.localOnlyPatterns) {
            if (pattern.includes('*')) {
                const regexPattern = pattern.replace(/\//g, '\\/').replace(/\*/g, '.*')
                try {
                    localWildcards.push(new RegExp(`^${regexPattern}$`, 'i'))
                } catch (error) {
                    const err = error as Error
                    console.warn(`[OSCQuery] Ignoring invalid local-only pattern "${pattern}": ${err.message}`)
                }
            } else {
                localExact.add(pattern)
            }
        }
        this._localOnlyExact = localExact
        this._localOnlyWildcard = localWildcards
        this._matcherDirty = false
    }
    /**
     * Find an available port
     * @private
     */
    _isPortAvailable(port: number, transport: 'tcp' | 'udp' = 'tcp'): Promise<boolean> {
        if (transport === 'udp') {
            return new Promise((resolve) => {
                const socket = dgram.createSocket('udp4')
                socket.once('error', () => resolve(false))
                socket.once('listening', () => socket.close(() => resolve(true)))
                socket.bind(port, '0.0.0.0')
            })
        }
        const net = require('net')
        return new Promise((resolve) => {
            const server = net.createServer()
            server.once('error', () => resolve(false))
            server.once('listening', () => server.close(() => resolve(true)))
            server.listen(port, '0.0.0.0')
        })
    }
    async _findAvailablePort(min: number, max: number, transport: 'tcp' | 'udp' = 'tcp'): Promise<number> {
        const net = require('net')
        return new Promise((resolve, reject) => {
            const tryPort = (port: number) => {
                if (port > max) {
                    reject(new Error('No available ports found'))
                    return
                }
                if (transport === 'udp') {
                    const socket = dgram.createSocket('udp4')
                    socket.once('error', (err: NodeJS.ErrnoException) => {
                        if (err.code === 'EADDRINUSE') {
                            tryPort(port + 1)
                        } else {
                            reject(err)
                        }
                    })
                    socket.once('listening', () => socket.close(() => resolve(port)))
                    socket.bind(port, '0.0.0.0')
                    return
                }
                const server = net.createServer()
                server.once('error', (err: NodeJS.ErrnoException) => {
                    if (err.code === 'EADDRINUSE') {
                        tryPort(port + 1)
                    } else {
                        reject(err)
                    }
                })
                server.once('listening', () => {
                    server.close(() => {
                        resolve(port)
                    })
                })
                server.listen(port, '0.0.0.0')
            }
            const randomPort = Math.floor(Math.random() * (max - min + 1)) + min
            tryPort(randomPort)
        })
    }
    /**
     * Check if an IP address is a loopback address
     * @private
     * @param {string} ip - IP address to check
     * @returns {boolean} True if loopback
     */
    _isLoopback(ip: string | null): boolean {
        if (!ip) return false
        return ip === '127.0.0.1' || ip === 'localhost' || ip.startsWith('127.')
    }
    /**
     * Pick the IPv4 address to advertise when bound to all interfaces.
     * Prefer a private LAN address (192.168/10/172.16-31) so remote VRChat on the
     * household network can reach us, avoiding virtual adapters (WSL/Hyper-V/VPN
     * often use 172.16-31 or CGNAT 100.64). Fall back to any non-internal IPv4,
     * then loopback when no LAN interface exists.
     * @private
     */
    _selectAdvertisedIp(): string {
        const candidates: { address: string; score: number }[] = []
        for (const entries of Object.values(os.networkInterfaces())) {
            for (const entry of entries ?? []) {
                if (entry.family !== 'IPv4' || entry.internal) continue
                const ip = entry.address
                let score: number
                if (ip.startsWith('192.168.')) score = 0
                else if (ip.startsWith('10.')) score = 1
                else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score = 2
                else if (ip.startsWith('169.254.')) score = 4
                else score = 3
                candidates.push({ address: ip, score })
            }
        }
        if (candidates.length === 0) return DEFAULT_FALLBACK_IP
        candidates.sort((a, b) => a.score - b.score)
        return candidates[0].address
    }
    /**
     * Start the OSC Query service
     */
    async start(): Promise<{ httpPort: number | null; oscPort: number | null; serviceName: string | null } | void> {
        if (this.isRunning) {
            console.log('[OSCQuery] Service already running')
            return
        }
        try {
            // Generate service name ONCE and reuse it to maintain VRChat connection
            if (!this.assignedAppName) {
                const randomSuffix = Math.random().toString(36).substring(2, 7).toUpperCase()
                this.assignedAppName = `ARC-OSC-Client-${randomSuffix}`
                console.log(`[OSCQuery] First start - generated new service name: ${this.assignedAppName}`)
            } else {
                console.log(`[OSCQuery] Reusing persistent service name: ${this.assignedAppName}`)
            }
            this.appName = this.assignedAppName
            
            // Close any existing OSC UDP port before creating a new one
            if (this.oscUdpPort) {
                try {
                    console.log('[OSCQuery] Closing existing OSC UDP port before restart...')
                    this.oscUdpPort.close()
                    this.oscUdpPort = null
                    // Wait a moment for the port to be fully released
                    await new Promise(resolve => setTimeout(resolve, 200))
                } catch (error) {
                    console.error('[OSCQuery] Error closing existing OSC UDP port:', error)
                }
            }
            // Create HTTP server
            this.httpServer = http.createServer(this._handleRequest.bind(this))
            // Start HTTP server
            await new Promise<void>((resolve, reject) => {
                this.httpServer!.once('error', reject)
                this.httpServer!.listen(this.httpPort!, this.bindAddress, () => {
                    this.httpServer!.removeListener('error', reject)
                    resolve()
                })
            })
            console.log(`[OSCQuery] HTTP Server started on ${this.bindAddress}:${this.httpPort}`)
            // Create OSC UDP listener on the configured OSC port
            this.oscUdpPort = new osc.UDPPort({
                localAddress: this.bindAddress,
                localPort: this.oscPort,
                metadata: true
            })
            // Setup OSC message handler
            this.oscUdpPort.on('message', (oscMsg, _timeTag, info) => {
                this._handleOscMessage(oscMsg, info)
            })
            // Advertise only after the UDP endpoint has successfully bound.
            await new Promise<void>((resolve, reject) => {
                const port = this.oscUdpPort!
                const ready = () => { port.removeListener('error', failed); resolve() }
                const failed = (error: Error) => { port.removeListener('ready', ready); reject(error) }
                port.once('ready', ready)
                port.once('error', failed)
                port.open()
            })
            this.oscUdpPort.on('error', error => this.emit('error', error))

            // With interface omitted, multicast-dns joins every IPv4 interface,
            // including loopback. An explicit interface must be one string, not an
            // array. VRChat may announce on a virtual adapter even when local.
            const bonjourOpts = this.bindAddress === DEFAULT_FALLBACK_ADDRESS
                ? { bind: '0.0.0.0' }
                : { bind: '0.0.0.0', interface: this.bindAddress }
            console.log('[OSCQuery] mDNS interface:', bonjourOpts.interface ?? 'all', 'advertised IPv4:', this.oscAdvertisedIp)
            this.bonjour = new Bonjour(bonjourOpts as ConstructorParameters<typeof Bonjour>[0],
                (error: Error) => this.emit('error', error))
            this._mdnsTransport().on('error', (error: Error) => {
                console.error('[OSCQuery] mDNS socket error:', error)
                if (this.isRunning) this.emit('error', error)
            })
            this._mdnsTransport().on('warning', (error: Error) => {
                console.warn('[OSCQuery] mDNS transport warning:', error)
            })
            this.bonjourService = this._publishService('oscjson', 'tcp', this.httpPort!)
            this.oscUdpBonjourService = this._publishService('osc', 'udp', this.oscPort!)
            await Promise.all([
                this._waitForPublication(this.bonjourService),
                this._waitForPublication(this.oscUdpBonjourService)
            ])
            this.isRunning = true
            this.emit('started', {
                httpPort: this.httpPort,
                oscPort: this.oscPort
            })
            // IMPORTANT: trigger mDNS discovery 1 second after service start to avoid timing bottlenecks
            if (this._discoveryTimer) {
                clearTimeout(this._discoveryTimer)
                this._discoveryTimer = null
            }
            this._discoveryTimer = setTimeout(() => {
                // Only trigger if still running
                if (this.isRunning) {
                    // Start continuous VRChat discovery with long-lived browser
                    this._startVRChatDiscovery()
                    this.triggerDiscovery()
                    // Start periodic mDNS re-advertisement to keep service visible
                    this._startReAdvertiseTimer()
                    // Start OSC data flow monitoring
                    this._startOscFlowMonitor()
                }
            }, 1000)
            return {
                httpPort: this.httpPort,
                oscPort: this.oscPort,
                serviceName: this.appName
            }
        } catch (error) {
            console.error('[OSCQuery] Failed to start service:', error)
            await this.stop() // Release partially started HTTP/UDP/mDNS resources.
            this.emit('error', error)
            throw error
        }
    }
    /** Restrict A records to our endpoint, not every VPN/NIC on the machine. */
    _publishService(type: string, protocol: 'tcp' | 'udp', port: number): Service {
        const address = this.oscAdvertisedIp!
        // Default records() excludes loopback and includes every non-zero-MAC
        // adapter, so pin one A record for the endpoint we actually serve.
        const originalRecords = Service.prototype.records
        const restrict = (service: Service): ReturnType<Service['records']> => [
            ...originalRecords.call(service).filter(record => record.type !== 'A' && record.type !== 'AAAA'),
            { name: service.host, type: 'A', ttl: 120, data: address },
        ]
        const publish = (): Service => {
            // With probing disabled, publish() announces synchronously and calls
            // records() before returning, so the override must already be on the
            // prototype here. The instance override below keeps later calls
            // (re-announcement, goodbye) pinned as well.
            Service.prototype.records = function (this: Service) { return restrict(this) }
            try {
                return this.bonjour!.publish({
                    name: this.appName!, type, protocol, port,
                    host: this.appName!.toLowerCase() + '.local',
                    disableIPv6: true,
                    // The name is intentionally persistent across restarts.
                    // Probing only helps auto-generated names stay unique, and
                    // bonjour-service resolves a probe conflict (leftover or
                    // duplicate publisher answering) by logging and silently
                    // stopping the service: no 'up' event, no throw. That
                    // invisible publication death is exactly how "VRChat
                    // sometimes never sees ARC" behaves. Announce and reclaim.
                    probe: false,
                })
            } finally {
                Service.prototype.records = originalRecords
            }
        }
        const service = publish()
        service.records = function (this: Service) { return restrict(this) }
        return service
    }

    _waitForPublication(service: Service): Promise<void> {
        return new Promise((resolve, reject) => {
            if (service.published) { resolve(); return }
            const mdns = this._mdnsTransport()
            const cleanup = () => {
                clearTimeout(timer)
                service.removeListener('up', published)
                mdns.removeListener('error', failed)
            }
            const failed = (error: Error) => { cleanup(); reject(error) }
            const timer = setTimeout(() => {
                failed(new Error('mDNS publication timed out for ' + service.fqdn + ' (check mDNS socket/interface)'))
            }, 5000)
            const published = () => { cleanup(); resolve() }
            mdns.once('error', failed)
            service.once('up', published)
        })
    }

    _mdnsTransport(): MdnsTransport {
        return (this.bonjour as unknown as { server: { mdns: MdnsTransport } }).server.mdns
    }

    /**
     * Trigger mDNS discovery to wake up VRChat
     */
    triggerDiscovery(): void {
        debug.trace('[OSCQuery] triggerDiscovery() called')
        if (!this.bonjour) {
            debug.warn('[OSCQuery] Bonjour not initialized, skipping discovery trigger')
            return
        }
        // Send actual announcements without goodbye/republication churn.
        const records = [this.bonjourService, this.oscUdpBonjourService]
            .filter((service): service is Service => !!service?.published)
            .flatMap(service => service.records())
        if (records.length) {
            this._mdnsTransport().respond(records, error => {
                if (error) debug.warn(`[OSCQuery] Re-announcement failed: ${error.message}`)
            })
        }
        // Retry cached candidates: browser 'up' fires only once even if the
        // candidate HTTP endpoint was not ready on its first announcement.
        this._persistentBrowser?.update()
        if (!this._currentVRChatOscAddress) {
            for (const service of this._persistentBrowser?.services ?? []) {
                void this._handleServiceDiscovered(service)
            }
        }
    }

    /**
     * Start continuous VRChat discovery using long-lived browser pattern
     * Uses persistent browser instead of creating/destroying every 5 seconds
     * @private
     */
    _startVRChatDiscovery(): void {
        // Clear any existing discovery setup
        this._stopVRChatDiscovery()
        debug.info('[OSCQuery] Starting continuous VRChat discovery with long-lived browser...')
        // Create a persistent browser that listens for service changes
        try {
            this._persistentBrowser = this.bonjour!.find({ type: 'oscjson' })
            debug.info('[OSCQuery] Persistent browser created (type=oscjson)')
            // Handle service discovery (service appears). We log every
            // service name the browser sees (not just VRChat-Client-*) so
            // future debugging can confirm whether mDNS packets are being
            // received at all — the loopback-vs-LAN interface mismatch was
            // previously silent and made this impossible to diagnose.
            this._persistentBrowser.on('up', async (service) => {
                if (!this.isRunning) return
                debug.trace(`[OSCQuery] mDNS 'up' event: ${service.name || 'unnamed'} @ ${service.host || '?'}:${service.port || '?'} (referer=${service.referer?.address || '?'})`)
                await this._handleServiceDiscovered(service)
            })
            // Handle service removal (service disappears)
            this._persistentBrowser.on('down', (service) => {
                if (!this.isRunning) return
                debug.trace(`[OSCQuery] mDNS 'down' event: ${service.name || 'unnamed'}`)
                this._handleServiceRemoved(service)
            })
            debug.info('[OSCQuery] Long-lived browser started')
        } catch (error) {
            debug.error(`[OSCQuery] Failed to start long-lived browser: ${(error as Error).message}`)
        }
        // Also run periodic liveness checks every 5 seconds
        // This catches cases where mDNS doesn't fire 'down' events properly
        this._discoveryInterval = setInterval(() => {
            void this._performLivenessCheck()
            if (!this._currentVRChatOscAddress) this.triggerDiscovery()
        }, 5000)
    }
    /**
     * Handle a discovered OSCQuery service
     * @private
     */
    async _handleServiceDiscovered(service: MdnsService): Promise<void> {
        // Only process VRChat client services
        if (!service.name || !service.name.startsWith('VRChat-Client-')) {
            return
        }
        // Get service details from mDNS
        const port = service.port
        const serviceName = service.name
        if (!port) {
            return
        }
        const host = this._resolveServiceHost(service)
        if (!host) return
        // Record every instance so the UI can offer a picker when a household
        // has more than one VRChat on the network.
        this._discoveredVRChat.set(serviceName, {
            name: serviceName,
            ip: host,
            oscPort: this._discoveredVRChat.get(serviceName)?.oscPort ?? null,
            local: this._localIpAddresses.includes(host) || this._isLoopback(host)
        })
        const key = serviceName + ':' + host + ':' + port
        if (this._discoveryInFlight.has(key)) return
        this._discoveryInFlight.add(key)
        const generation = this._discoveryGeneration
        try {
            const oscQueryAddress = `${host}:${port}`
            // Verify the service is alive with HTTP request
            const isAlive = await this._verifyVRChatService(host, port)
            if (!this.isRunning || generation !== this._discoveryGeneration) return
            if (isAlive) {
                debug.trace(`[OSCQuery] VRChat service ${serviceName} is alive, fetching OSC port...`)
                // Get OSC port from HOST_INFO
                const oscPort = await this._getVRChatOscPort(host, port)
                if (!this.isRunning || generation !== this._discoveryGeneration) return
                if (oscPort) {
                    const oscAddress = `${host}:${oscPort}`
                    const known = this._discoveredVRChat.get(serviceName)
                    if (known) {
                        known.oscPort = oscPort
                    }
                    debug.info(`[OSCQuery] VRChat OSC port: ${oscPort} -> connection established`)
                    // Check if VRChat restarted (different service name)
                    if (this._currentVRChatServiceName && this._currentVRChatServiceName !== serviceName) {
                        debug.info(`[OSCQuery] VRChat restart detected: ${this._currentVRChatServiceName} -> ${serviceName}`)
                        this.emit('vrchat-restarted', {
                            oldServiceName: this._currentVRChatServiceName,
                            newServiceName: serviceName
                        })
                    }
                    this._currentVRChatServiceName = serviceName
                    this._livenessCheckFailures = 0; // Reset failure counter
                    // Update state if changed
                    this._updateVRChatAddresses(oscQueryAddress, oscAddress)
                } else {
                    debug.trace(`[OSCQuery] VRChat service alive but couldn't get OSC port`)
                    // OSCQuery service exists but couldn't get OSC port
                    this._currentVRChatServiceName = serviceName
                    this._updateVRChatAddresses(oscQueryAddress, null)
                }
            } else {
                debug.trace(`[OSCQuery] VRChat service ${serviceName} at ${oscQueryAddress} is not responding`)
            }
        } finally { this._discoveryInFlight.delete(key) }
    }
    _resolveServiceHost(service: MdnsService): string | null {
        // SRV host is usually a .local hostname, not a resolved IP. Prefer A
        // records already resolved by the browser over OS hostname resolution.
        const address = service.addresses?.find(ip => isIPv4(ip))
            ?? (service.host && isIPv4(service.host) ? service.host : null)
        const source = service.referer?.address
        if (address && this._isLoopback(address) && source && !this._isLoopback(source)
            && !this._localIpAddresses.includes(source)) return source
        return address ?? (source && isIPv4(source) ? source : null)
    }

    /**
     * Handle a removed OSCQuery service
     * Match by mDNS instance name first (how VRChat/MeaMod identify services);
     * fall back to the resolved address when the name is unavailable.
     * @private
     */
    _handleServiceRemoved(service: MdnsService): void {
        if (!service.name || !service.name.startsWith('VRChat-Client-')) {
            return
        }
        // A goodbye often omits A records, so rebuilding host:port can fail or
        // mismatch. The instance name is stable, so prefer it for the match.
        const nameMatch = this._currentVRChatServiceName !== null
            && this._currentVRChatServiceName === service.name
        let addressMatch = false
        if (!nameMatch) {
            const host = this._resolveServiceHost(service)
            if (host && service.port) {
                addressMatch = this._currentVRChatOscQueryAddress === `${host}:${service.port}`
            }
        }
        debug.trace(`[OSCQuery] VRChat service removed: ${service.name} (nameMatch=${nameMatch}, addressMatch=${addressMatch})`)
        // Only clear if this was our current connection. The generation bump
        // lives here so an unrelated removal cannot abort in-flight discovery
        // of a different (e.g. restarted) VRChat endpoint.
        if (nameMatch || addressMatch) {
            this._discoveryGeneration++
            this._updateVRChatAddresses(null, null)
            this._currentVRChatServiceName = null
        }
    }
    /**
     * Perform liveness check on current VRChat connection
     * Verifies the current connection is still responsive
     * @private
     */
    async _performLivenessCheck(): Promise<void> {
        if (!this.isRunning || !this._currentVRChatOscQueryAddress) {
            return
        }
        try {
            const [host, portStr] = this._currentVRChatOscQueryAddress.split(':')
            const generation = this._discoveryGeneration
            const address = this._currentVRChatOscQueryAddress
            const port = parseInt(portStr, 10)
            const isAlive = await this._verifyVRChatService(host, port)
            if (!this.isRunning || generation !== this._discoveryGeneration
                || address !== this._currentVRChatOscQueryAddress) return
            if (isAlive) {
                // Connection is healthy, reset failure counter
                if (this._livenessCheckFailures > 0) {
                    debug.info('[OSCQuery] VRChat connection restored')
                }
                this._livenessCheckFailures = 0
            } else {
                // Connection failed
                this._livenessCheckFailures++
                debug.trace(`[OSCQuery] VRChat liveness check failed (${this._livenessCheckFailures}/${this.LIVENESS_FAILURE_THRESHOLD})`)
                if (this._livenessCheckFailures >= this.LIVENESS_FAILURE_THRESHOLD) {
                    debug.info('[OSCQuery] VRChat connection lost - clearing addresses')
                    this._updateVRChatAddresses(null, null)
                    this._currentVRChatServiceName = null
                    this._livenessCheckFailures = 0
                    // Emit connection lost event
                    this.emit('vrchat-connection-lost')
                }
            }
        } catch (error) {
            console.error('[OSCQuery] Error during liveness check:', error)
        }
    }
    /**
     * Stop continuous VRChat discovery
     * @private
     */
    _stopVRChatDiscovery(): void {
        this._discoveryGeneration++
        // Stop the long-lived browser
        if (this._persistentBrowser) {
            try {
                this._persistentBrowser.stop()
                this._persistentBrowser = null
                console.log('[OSCQuery] Long-lived browser stopped')
            } catch (error) {
                // Ignore cleanup errors
            }
        }
        // Stop the liveness check interval
        if (this._discoveryInterval) {
            clearInterval(this._discoveryInterval)
            this._discoveryInterval = null
            console.log('[OSCQuery] Stopped liveness check interval')
        }
    }
    /**
     * Start periodic mDNS re-advertisement to keep service visible
     * Helps with Windows mDNS cache issues
     * @private
     */
    _startReAdvertiseTimer(): void {
        this._stopReAdvertiseTimer()
        debug.info(`[OSCQuery] Starting periodic re-advertisement (every ${this.READVERTISE_INTERVAL / 1000}s)`)
        this._reAdvertiseInterval = setInterval(() => {
            if (this.isRunning && this.bonjour) {
                // Trigger a discovery scan to "wake up" the network
                // This helps Windows see our service after mDNS cache expires
                debug.trace('[OSCQuery] Periodic re-advertisement tick')
                this.triggerDiscovery()
            }
        }, this.READVERTISE_INTERVAL)
    }
    /**
     * Stop periodic re-advertisement timer
     * @private
     */
    _stopReAdvertiseTimer(): void {
        if (this._reAdvertiseInterval) {
            clearInterval(this._reAdvertiseInterval)
            this._reAdvertiseInterval = null
        }
    }
    /**
     * Start OSC data flow monitoring
     * Detects when OSC data stops flowing and triggers reconnection
     * @private
     */
    _startOscFlowMonitor(): void {
        this._stopOscFlowMonitor()
        // Initialize last message time
        this._lastOscMessageTime = null
        debug.info('[OSCQuery] Starting OSC data flow monitoring')
        this._oscFlowMonitorInterval = setInterval(() => {
            if (!this.isRunning || !this._currentVRChatOscQueryAddress) {
                return; // Not connected, nothing to monitor
            }
            if (!this._lastOscMessageTime) {
                return; // Haven't received any OSC yet, skip check
            }
            const timeSinceLastMessage = Date.now() - this._lastOscMessageTime
            if (timeSinceLastMessage >= this.OSC_FLOW_TIMEOUT_RECONNECT) {
                // No data for 60+ seconds, trigger reconnection
                debug.info(`[OSCQuery] No OSC data for ${Math.round(timeSinceLastMessage / 1000)}s - triggering reconnection`)
                this.emit('osc-flow-timeout', {
                    lastMessageTime: this._lastOscMessageTime,
                    timeout: timeSinceLastMessage
                })
                // Force a re-discovery and re-advertisement
                this.triggerDiscovery()
                // Reset the timer to avoid spamming
                this._lastOscMessageTime = Date.now()
            } else if (timeSinceLastMessage >= this.OSC_FLOW_TIMEOUT_WARNING) {
                // No data for 30+ seconds, emit warning
                this.emit('osc-flow-warning', {
                    lastMessageTime: this._lastOscMessageTime,
                    timeout: timeSinceLastMessage
                })
            }
        }, 10000); // Check every 10 seconds
    }
    /**
     * Stop OSC data flow monitoring
     * @private
     */
    _stopOscFlowMonitor(): void {
        if (this._oscFlowMonitorInterval) {
            clearInterval(this._oscFlowMonitorInterval)
            this._oscFlowMonitorInterval = null
        }
    }
    /**
     * Verify a VRChat OSCQuery service is alive by making HTTP request
     * @private
     */
    async _verifyVRChatService(host: string, port: number): Promise<boolean> {
        return new Promise((resolve) => {
            const url = `http://${host}:${port}/?HOST_INFO`
            
            const req = http.get(url, { timeout: 2000 }, (res) => {
                // Service is alive if we get a 200 response
                resolve(res.statusCode === 200)
                res.resume(); // Consume response data
            })
            req.on('error', () => {
                resolve(false)
            })
            req.on('timeout', () => {
                req.destroy()
                resolve(false)
            })
        })
    }
    /**
     * Get VRChat's OSC port from HOST_INFO endpoint
     * @private
     */
    async _getVRChatOscPort(host: string, port: number): Promise<number | null> {
        return new Promise((resolve) => {
            const url = `http://${host}:${port}/?HOST_INFO`
            const req = http.get(url, { timeout: 2000 }, (res) => {
                if (res.statusCode !== 200) {
                    resolve(null)
                    return
                }
                let data = ''
                res.on('data', (chunk) => {
                    data += chunk
                })
                res.on('end', () => {
                    try {
                        const hostInfo = JSON.parse(data)
                        resolve(hostInfo.OSC_PORT || null)
                    } catch (error) {
                        console.error('[OSCQuery] Failed to parse HOST_INFO:', error)
                        resolve(null)
                    }
                })
            })
            req.on('error', () => {
                resolve(null)
            })
            req.on('timeout', () => {
                req.destroy()
                resolve(null)
            })
        })
    }
    /**
     * Update VRChat addresses and emit events if changed
     * @private
     */
    _updateVRChatAddresses(oscQueryAddress: string | null, oscAddress: string | null): void {
        let changed = false
        // Update OSCQuery address
        if (this._currentVRChatOscQueryAddress !== oscQueryAddress) {
            const previousAddress = this._currentVRChatOscQueryAddress
            this._currentVRChatOscQueryAddress = oscQueryAddress
            changed = true
            if (oscQueryAddress) {
                console.log(`[OSCQuery] Found VRChat OSCQuery service: ${oscQueryAddress}`)
            } else if (previousAddress) {
                console.log(`[OSCQuery] Lost VRChat OSCQuery service`)
            }
            this.emit('vrchat-oscquery-address-changed', oscQueryAddress)
        }
        // Update OSC address
        if (this._currentVRChatOscAddress !== oscAddress) {
            const previousAddress = this._currentVRChatOscAddress
            this._currentVRChatOscAddress = oscAddress
            changed = true
            if (oscAddress) {
                console.log(`[OSCQuery] Found VRChat OSC service: ${oscAddress}`)
            } else if (previousAddress) {
                console.log(`[OSCQuery] Lost VRChat OSC service`)
            }
            this.emit('vrchat-osc-address-changed', oscAddress)
        }
        // Emit combined event if anything changed
        if (changed) {
            this.emit('vrchat-addresses-changed', {
                oscQueryAddress: this._currentVRChatOscQueryAddress,
                oscAddress: this._currentVRChatOscAddress
            })
        }
    }
    /**
     * Get current VRChat OSCQuery address (null if not found)
     */
    getVRChatOscQueryAddress(): string | null {
        return this._currentVRChatOscQueryAddress
    }
    /**
     * Get current VRChat OSC address (null if not found)
     */
    getVRChatOscAddress(): string | null {
        return this._currentVRChatOscAddress
    }
    /**
     * List every VRChat instance discovered on the network, for the picker.
     */
    getDiscoveredVRChat(): { name: string; ip: string; oscPort: number | null; local: boolean }[] {
        return Array.from(this._discoveredVRChat.values())
    }
    /**
     * Pin the VRChat instance ARC should listen to. Packets from any other
     * source IP are ignored. Passing null clears the lock.
     */
    setSelectedVRChat(ip: string | null): void {
        this._lockedSourceIp = ip
        console.log(`[OSCQuery] Source lock ${ip ? `set to ${ip}` : 'cleared'}`)
    }
    getSelectedVRChat(): string | null {
        return this._lockedSourceIp
    }
    /**
     * Stop the OSC Query service
     */
    async stop(): Promise<void> {
        const wasRunning = this.isRunning
        this.isRunning = false
        try {
            console.log('[OSCQuery] Stopping service...')
            // Clear any pending discovery timer
            if (this._discoveryTimer) {
                clearTimeout(this._discoveryTimer)
                this._discoveryTimer = null
            }
            // Stop all monitoring and discovery timers
            this._stopVRChatDiscovery()
            this._stopReAdvertiseTimer()
            this._stopOscFlowMonitor()
            // Reset health monitoring state
            this._livenessCheckFailures = 0
            this._lastOscMessageTime = null
            this._currentVRChatServiceName = null
            this._updateVRChatAddresses(null, null)
            // Stop OSC UDP listener FIRST to prevent new messages
            if (this.oscUdpPort) {
                try {
                    // Remove all event listeners to prevent memory leaks
                    this.oscUdpPort.removeAllListeners()
                    this.oscUdpPort.close()
                    this.oscUdpPort = null
                    console.log('[OSCQuery] OSC UDP listener stopped')
                    // Wait for port to be fully released
                    await new Promise(resolve => setTimeout(resolve, 200))
                } catch (error) {
                    console.error('[OSCQuery] Error stopping OSC UDP listener:', error)
                }
            }
            // Stop VRChat passive listener on port 9001
            if (this.vrchatListenerPort) {
                try {
                    // For native dgram socket, just close it
                    this.vrchatListenerPort.removeAllListeners()
                    this.vrchatListenerPort.close()
                    this.vrchatListenerPort = null
                    console.log('[OSCQuery] VRChat passive listener stopped')
                    await new Promise(resolve => setTimeout(resolve, 100))
                } catch (error) {
                    console.error('[OSCQuery] Error stopping VRChat listener:', error)
                }
            }
            // Stop mDNS service to unpublish from network
            if (this.bonjourService) {
                try {
                    await new Promise<void>(resolve => this.bonjourService!.stop!(resolve))
                    this.bonjourService = null
                } catch (error) {
                    console.error('[OSCQuery] Error stopping Bonjour service:', error)
                }
            }
            // Stop the OSC UDP mDNS service (advertised as _osc._udp).
            // Tear it down before destroying the Bonjour instance so the
            // unregister packet actually goes out.
            if (this.oscUdpBonjourService) {
                try {
                    await new Promise<void>(resolve => this.oscUdpBonjourService!.stop!(resolve))
                    this.oscUdpBonjourService = null
                } catch (error) {
                    console.error('[OSCQuery] Error stopping OSC UDP Bonjour service:', error)
                }
            }
            // Destroy Bonjour instance
            if (this.bonjour) {
                try {
                    await new Promise<void>(resolve => this.bonjour!.destroy(resolve))
                    this.bonjour = null
                } catch (error) {
                    console.error('[OSCQuery] Error destroying Bonjour:', error)
                }
            }
            // Stop HTTP server last
            if (this.httpServer) {
                await new Promise<void>((resolve) => {
                    this.httpServer!.close(() => {
                        this.httpServer = null
                        resolve()
                    })
                })
            }
            if (wasRunning) this.emit('stopped')
            console.log('[OSCQuery] Service stopped')
        } catch (error) {
            console.error('[OSCQuery] Error stopping service:', error)
            this.emit('error', error)
        }
    }
    /**
     * Add an unsubscription path (messages matching this will be ignored)
     */
    addUnsubscription(path: string): void {
        this.unsubscriptions.add(path)
        this._invalidateMatchers()
        console.log(`[OSCQuery] Added unsubscription: ${path}`)
        this.emit('unsubscription-added', path)
    }
    
    /**
     * Remove an unsubscription path (messages will be allowed again)
     * Note: Hardcoded unsubscriptions cannot be removed
     */
    removeUnsubscription(path: string): boolean {
        if (this.hardcodedUnsubscriptions.has(path)) {
            console.warn(`[OSCQuery] Cannot remove hardcoded unsubscription: ${path}`)
            return false
        }
        this.unsubscriptions.delete(path)
        this._invalidateMatchers()
        console.log(`[OSCQuery] Removed unsubscription: ${path}`)
        this.emit('unsubscription-removed', path)
        return true
    }
    
    /**
     * Set unsubscription paths (replaces all existing unsubscriptions)
     * Note: Hardcoded unsubscriptions are always preserved
     */
    setUnsubscriptions(paths: string[]): void {
        this.unsubscriptions.clear()
        if (Array.isArray(paths)) {
            paths.forEach(path => {
                // Don't add hardcoded paths to user unsubscriptions (they're already handled separately)
                if (!this.hardcodedUnsubscriptions.has(path)) {
                    this.unsubscriptions.add(path)
                }
            })
            console.log(`[OSCQuery] Set ${this.unsubscriptions.size} user unsubscription(s):`, Array.from(this.unsubscriptions))
            this.emit('unsubscriptions-updated', Array.from(this.unsubscriptions))
        }
        this._invalidateMatchers()
    }
    /**
     * Get all current unsubscriptions (includes hardcoded, server-managed, and user-defined)
     */
    getUnsubscriptions(): string[] {
        const all = new Set([...this.hardcodedUnsubscriptions, ...this.serverBlocklist, ...this.serverSuppressions, ...this.unsubscriptions])
        return Array.from(all)
    }
    /**
     * Get only user-defined unsubscriptions (excludes hardcoded ones)
     */
    getUserUnsubscriptions(): string[] {
        return Array.from(this.unsubscriptions)
    }
    
    /**
     * Get only hardcoded unsubscriptions (cannot be removed)
     */
    getHardcodedUnsubscriptions(): string[] {
        return Array.from(this.hardcodedUnsubscriptions)
    }
    /**
     * Clear all user-defined unsubscriptions (hardcoded unsubscriptions remain)
     */
    clearUnsubscriptions(): void {
        this.unsubscriptions.clear()
        this._invalidateMatchers()
        console.log('[OSCQuery] Cleared user-defined unsubscriptions - hardcoded unsubscriptions still active')
        this.emit('unsubscriptions-cleared')
    }
    /**
     * Get service status
     */
    getStatus(): Record<string, unknown> {
        const now = Date.now()
        const timeSinceLastOsc = this._lastOscMessageTime ? now - this._lastOscMessageTime : null
        return {
            isRunning: this.isRunning,
            httpPort: this.httpPort,
            oscPort: this.oscPort,
            serviceName: this.appName,
            unsubscriptions: this.getUnsubscriptions(),
            vrchatOscQueryAddress: this._currentVRChatOscQueryAddress,
            vrchatOscAddress: this._currentVRChatOscAddress,
            // Health monitoring info
            vrchatServiceName: this._currentVRChatServiceName,
            livenessCheckFailures: this._livenessCheckFailures,
            lastOscMessageTime: this._lastOscMessageTime,
            timeSinceLastOscMessage: timeSinceLastOsc,
            isVRChatConnected: !!this._currentVRChatOscQueryAddress,
            isReceivingOscData: timeSinceLastOsc !== null && timeSinceLastOsc < this.OSC_FLOW_TIMEOUT_WARNING
        }
    }
    /**
     * Force a reconnection attempt
     * Useful when the user suspects the connection is stale
     */
    forceReconnect(): boolean {
        if (!this.isRunning) {
            console.warn('[OSCQuery] Cannot force reconnect - service is not running')
            return false
        }
        console.log('[OSCQuery] Forcing reconnection...')
        // Clear current connection state
        this._updateVRChatAddresses(null, null)
        this._currentVRChatServiceName = null
        this._livenessCheckFailures = 0
        this._discoveryGeneration++
        // Trigger discovery
        this.triggerDiscovery()
        this.emit('force-reconnect')
        return true
    }
    /**
     * Reset port assignments (will assign new random ports on next initialize)
     * Useful for troubleshooting or forcing VRChat to rediscover the service
     */
    resetPorts(): boolean {
        if (this.isRunning) {
            console.warn('[OSCQuery] Cannot reset ports while service is running. Stop the service first.')
            return false
        }
        console.log('[OSCQuery] Resetting port assignments - new ports will be assigned on next initialize')
        this.assignedHttpPort = null
        this.assignedOscPort = null
        this.httpPort = null
        this.oscPort = null
        return true
    }
    /**
     * Reset service name (will generate new name on next start)
     * Useful for forcing VRChat to see this as a new service
     */
    resetServiceName(): boolean {
        if (this.isRunning) {
            console.warn('[OSCQuery] Cannot reset service name while service is running. Stop the service first.')
            return false
        }
        console.log('[OSCQuery] Resetting service name - new name will be generated on next start')
        this.assignedAppName = null
        this.appName = null
        return true
    }
    /**
     * Set server-managed blocklist patterns (pushed from ARC-OSC server)
     * These cannot be removed by the user
     */
    setServerBlocklist(patterns: string[]): void {
        this.serverBlocklist.clear()
        if (Array.isArray(patterns)) {
            patterns.forEach(pattern => this.serverBlocklist.add(pattern))
        }
        this._invalidateMatchers()
        console.log(`[OSCQuery] Server blocklist updated: ${this.serverBlocklist.size} pattern(s)`)
        this.emit('server-blocklist-updated', Array.from(this.serverBlocklist))
    }
    /**
     * Get server-managed blocklist patterns
     */
    getServerBlocklist(): string[] {
        return Array.from(this.serverBlocklist)
    }
    /**
     * Register an address as local-only (modules receive it, but it is never forwarded to the server)
     */
    addLocalOnlyAddress(address: string): void {
        this.localOnlyPatterns.add(address)
        this._invalidateMatchers()
    }
    /**
     * Unregister a local-only address (restores normal forwarding)
     */
    removeLocalOnlyAddress(address: string): void {
        this.localOnlyPatterns.delete(address)
        this._invalidateMatchers()
    }
    /**
     * Returns true if the address should be handled locally and not forwarded to the server.
     * Supports the same glob syntax as the blocklist so a leash name containing `*` matches.
     */
    isLocalOnly(address: string): boolean {
        this._ensureMatchers()
        if (this._localOnlyExact.has(address)) return true
        for (const regex of this._localOnlyWildcard) {
            if (regex.test(address)) return true
        }
        return false
    }
    /**
     * Add server-managed suppression addresses (from rate monitoring)
     */
    addServerSuppressions(addresses: string[], metadata?: Record<string, SuppressionMetadata>): void {
        if (Array.isArray(addresses)) {
            addresses.forEach(addr => this.serverSuppressions.add(addr))
            this._invalidateMatchers()
            // Store per-address metadata if provided
            if (metadata && typeof metadata === 'object') {
                Object.assign(this.serverSuppressionMetadata, metadata)
            }
            console.log(`[OSCQuery] Server suppressions added: ${addresses.length} address(es), total: ${this.serverSuppressions.size}`)
            this.emit('server-suppressions-updated', Array.from(this.serverSuppressions))
        }
    }
    /**
     * Remove server-managed suppression addresses (staff unsuppressed)
     */
    removeServerSuppressions(addresses: string[]): void {
        if (Array.isArray(addresses)) {
            addresses.forEach(addr => {
                this.serverSuppressions.delete(addr)
                delete this.serverSuppressionMetadata[addr]
            })
            this._invalidateMatchers()
            console.log(`[OSCQuery] Server suppressions removed: ${addresses.length} address(es), remaining: ${this.serverSuppressions.size}`)
            this.emit('server-suppressions-updated', Array.from(this.serverSuppressions))
        }
    }
    /**
     * Clear all server suppressions (e.g., on avatar change)
     */
    clearServerSuppressions(): void {
        this.serverSuppressions.clear()
        this._invalidateMatchers()
        this.serverSuppressionMetadata = {}
        console.log('[OSCQuery] Server suppressions cleared')
        this.emit('server-suppressions-updated', [])
    }
    /**
     * Get server-managed suppression addresses
     */
    getServerSuppressions(): string[] {
        return Array.from(this.serverSuppressions)
    }
    /**
     * Get per-address metadata for server suppressions
     */
    getServerSuppressionMetadata(): SuppressionMetadata {
        return { ...this.serverSuppressionMetadata }
    }
    /**
     * Reset everything (ports and service name)
     * Forces complete re-initialization on next start
     */
    resetAll(): boolean {
        if (this.isRunning) {
            console.warn('[OSCQuery] Cannot reset while service is running. Stop the service first.')
            return false
        }
        console.log('[OSCQuery] Resetting all persistent state - service will fully re-initialize on next start')
        this.assignedHttpPort = null
        this.assignedOscPort = null
        this.assignedAppName = null
        this.httpPort = null
        this.oscPort = null
        this.appName = null
        return true
    }
}
export { OSCQueryService, OSCQAccess, OSCTypeSimple }
