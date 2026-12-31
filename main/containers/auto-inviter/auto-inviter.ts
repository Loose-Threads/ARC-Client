/**
 * Auto-Inviter Container
 *
 * Answers VRChat invite traffic on the user's behalf.
 *
 * Two different notifications arrive here and they mean opposite things:
 *
 *   requestInvite — someone is asking *you* to invite them to *your* instance.
 *                   Accepting means calling POST /invite/{userId} with your
 *                   current instance. This is the useful one, and it is the
 *                   only reason this container needs to know where you are.
 *
 *   invite        — someone is inviting *you* to *their* instance. The client
 *                   cannot join an instance, so the only action available is
 *                   to decline with a message.
 *
 * Location comes from `vrchatLocation`, which treats the VRChat API as the
 * source of truth and the game log as a fallback. A log-only location is
 * reported as unconfirmed, and by default this container refuses to invite from
 * one: an invite that names a dead instance fails, and worse, it tells the
 * requester you are somewhere you are not. See OyasumiVR#275.
 *
 * Incoming notifications are the only trigger. There is no polling of the
 * notification list, so nothing is answered twice and nothing is answered late.
 */
import debug from '../../services/debugger'
import configManager from '../../services/configManager'
import vrchatLocation from '../../services/vrchatLocation'

export type InviteListMode = 'whitelist' | 'blacklist'
export type InviteRequestAction = 'off' | 'invite' | 'decline'
export type InviteAction = 'off' | 'decline'

export interface AutoInviterConfig {
  enabled: boolean
  /** What to do when somebody asks you to invite them. */
  onInviteRequest: InviteRequestAction
  /** What to do when somebody invites you somewhere. */
  onInvite: InviteAction
  /** Who the rules apply to. */
  listMode: InviteListMode
  /** VRChat user ids (usr_...). Used by whitelist and blacklist. */
  playerIds: string[]
  /** Only act while your own VRChat status is 'join me'. */
  onlyWhenJoinMe: boolean
  /**
   * Refuse to invite when the instance came from the game log alone. On by
   * default: a log-only location may belong to a client that already closed.
   */
  requireConfirmedLocation: boolean
  /** Minimum seconds between two invites to the same person. */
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

export interface InviteLogEntry {
  id: string
  at: number
  /** requestInvite = they asked you; invite = they invited you. */
  kind: 'requestInvite' | 'invite'
  outcome: 'invited' | 'declined' | 'skipped' | 'failed'
  userId: string
  displayName: string | null
  /** Why it was skipped or how it failed. Empty on success. */
  detail: string
}

interface VrchatApiLike {
  isAuthenticated(): boolean
  getCurrentUserStatus(): { status: string | null, statusDescription: string | null }
  getCurrentUserId(): string | null
  getApiClient(): unknown
}

interface PipelineNotification {
  id?: string
  type?: string
  senderUserId?: string
  senderUsername?: string
  receiverUserId?: string
  /** Object on the websocket, JSON string over REST. */
  details?: unknown
}

const MAX_LOG_ENTRIES = 50
const DEFAULT_COOLDOWN_SECONDS = 60
/**
 * VRChat rate-limits invites per account. A per-sender cooldown alone would
 * still let twenty different people produce twenty invites in a second, so a
 * global floor sits underneath it.
 */
const MIN_GLOBAL_INTERVAL_MS = 4_000
/**
 * Avatar parameters reset to their default when the avatar changes, so the
 * value that arrives right after a change is the reset, not the user. Same
 * guard auto-status uses.
 */
const AVATAR_CHANGE_GUARD_MS = 30_000
/** The instance user count changes slowly; one lookup per 30s is plenty. */
const PLAYER_COUNT_TTL_MS = 30_000
const OSC_ADDRESS_ENABLED = '/avatar/parameters/ARCOSC/auto-inviter/enabled'
const OSC_ADDRESS_ON_REQUEST = '/avatar/parameters/ARCOSC/auto-inviter/on-request'
const OSC_ADDRESS_ON_INVITE = '/avatar/parameters/ARCOSC/auto-inviter/on-invite'
const ON_REQUEST_BY_INDEX: InviteRequestAction[] = ['off', 'invite', 'decline']
const ON_INVITE_BY_INDEX: InviteAction[] = ['off', 'decline']

function defaultConfig(): AutoInviterConfig {
  return {
    enabled: false,
    onInviteRequest: 'invite',
    onInvite: 'off',
    listMode: 'whitelist',
    playerIds: [],
    onlyWhenJoinMe: false,
    requireConfirmedLocation: true,
    cooldownSeconds: DEFAULT_COOLDOWN_SECONDS,
    acceptMessageEnabled: false,
    acceptInviteRequestMessage: '',
    declineMessageEnabled: false,
    declineInviteRequestMessage: '',
    declineInviteMessage: '',
    onlyBelowPlayerCountEnabled: false,
    onlyBelowPlayerCount: 2
  }
}

function normalizeConfig(raw: Partial<AutoInviterConfig> | null | undefined): AutoInviterConfig {
  const base = defaultConfig()
  const input = raw && typeof raw === 'object' ? raw : {}
  // 'everyone' was removed: an empty whitelist now means nobody, so a config
  // saved under the old mode falls back to the default rather than silently
  // allowing every player.
  const listMode: InviteListMode =
    input.listMode === 'blacklist' ? 'blacklist' : 'whitelist'
  const onInviteRequest: InviteRequestAction =
    input.onInviteRequest === 'off' || input.onInviteRequest === 'decline'
      ? input.onInviteRequest
      : base.onInviteRequest
  const onInvite: InviteAction = input.onInvite === 'decline' ? 'decline' : 'off'
  const cooldown = Number(input.cooldownSeconds)
  const playerCount = Number(input.onlyBelowPlayerCount)
  return {
    ...base,
    ...input,
    enabled: input.enabled === true,
    onInviteRequest,
    onInvite,
    listMode,
    playerIds: Array.isArray(input.playerIds)
      ? input.playerIds.filter((id): id is string => typeof id === 'string' && id.startsWith('usr_'))
      : [],
    onlyWhenJoinMe: input.onlyWhenJoinMe === true,
    requireConfirmedLocation: input.requireConfirmedLocation !== false,
    cooldownSeconds: Number.isFinite(cooldown) && cooldown >= 0 ? Math.min(cooldown, 86_400) : base.cooldownSeconds,
    acceptMessageEnabled: input.acceptMessageEnabled === true,
    acceptInviteRequestMessage: typeof input.acceptInviteRequestMessage === 'string'
      ? input.acceptInviteRequestMessage.slice(0, 64)
      : '',
    declineMessageEnabled: input.declineMessageEnabled === true,
    declineInviteRequestMessage: typeof input.declineInviteRequestMessage === 'string'
      ? input.declineInviteRequestMessage.slice(0, 64)
      : '',
    declineInviteMessage: typeof input.declineInviteMessage === 'string'
      ? input.declineInviteMessage.slice(0, 64)
      : '',
    onlyBelowPlayerCountEnabled: input.onlyBelowPlayerCountEnabled === true,
    onlyBelowPlayerCount: Number.isFinite(playerCount) && playerCount >= 1
      ? Math.min(Math.floor(playerCount), 100)
      : base.onlyBelowPlayerCount
  }
}

class AutoInviter {
  config: AutoInviterConfig
  private api: VrchatApiLike | null = null
  private log: InviteLogEntry[] = []
  private lastInviteByUser = new Map<string, number>()
  private lastActionAt = 0
  private handledNotifications = new Set<string>()
  private onUpdate: ((payload: unknown) => void) | null = null
  private lastAvatarChangeTime = 0
  /**
   * VRChat invite messages live in fixed slots per message type and each slot
   * has a 60-minute cooldown after an edit. Caching the slot list means a
   * repeated message reuses its slot instead of burning a fresh one.
   */
  private inviteMessageCache = new Map<string, Array<{ slot: number, message: string, canUpdateAt: number }>>()
  private playerCountCache: { location: string, count: number, at: number } | null = null

  constructor() {
    this.config = normalizeConfig(configManager.getAutoInviterConfig() as Partial<AutoInviterConfig>)
  }

  init(): { success: boolean, error?: string } {
    try {
      debug.info('[AutoInviter] Container initialized')
      return { success: true }
    } catch (error) {
      debug.error(`[AutoInviter] Failed to initialize: ${(error as Error).message}`)
      return { success: false, error: (error as Error).message }
    }
  }

  attach(api: VrchatApiLike): void {
    this.api = api
    vrchatLocation.attach(api)
  }

  setUpdateCallback(callback: (payload: unknown) => void): void {
    this.onUpdate = callback
  }

  private notify(): void {
    this.onUpdate?.(this.getStatus())
  }

  private save(): void {
    configManager.updateAutoInviterConfig(this.config as unknown as Record<string, unknown>)
  }

  private record(entry: Omit<InviteLogEntry, 'id' | 'at'>): void {
    this.log.unshift({ ...entry, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now() })
    if (this.log.length > MAX_LOG_ENTRIES) this.log.length = MAX_LOG_ENTRIES
    this.notify()
  }

  getConfig(): AutoInviterConfig {
    return JSON.parse(JSON.stringify(this.config)) as AutoInviterConfig
  }

  updateConfig(patch: Partial<AutoInviterConfig>): { success: boolean, config: AutoInviterConfig } {
    this.config = normalizeConfig({ ...this.config, ...patch })
    this.save()
    this.notify()
    debug.info(`[AutoInviter] Config updated (enabled=${this.config.enabled})`)
    return { success: true, config: this.getConfig() }
  }

  getStatus(): {
    enabled: boolean
    config: AutoInviterConfig
    log: InviteLogEntry[]
    location: ReturnType<typeof vrchatLocation.get>
    authenticated: boolean
    currentStatus: string | null
  } {
    return {
      enabled: this.config.enabled,
      config: this.getConfig(),
      log: this.log.map((entry) => ({ ...entry })),
      location: vrchatLocation.get(),
      authenticated: !!this.api?.isAuthenticated(),
      currentStatus: this.api?.getCurrentUserStatus().status ?? null
    }
  }

  clearLog(): { success: boolean } {
    this.log = []
    this.notify()
    return { success: true }
  }

  /** Called by the OSC pipeline on /avatar/change. */
  recordAvatarChange(): void {
    this.lastAvatarChangeTime = Date.now()
  }

  /**
   * Avatar parameters for the auto-inviter, mirroring auto-status.
   *
   *   /avatar/parameters/ARCOSC/auto-inviter/enabled     (int 0/1)
   *   /avatar/parameters/ARCOSC/auto-inviter/on-request  (int 0-2)
   *   /avatar/parameters/ARCOSC/auto-inviter/on-invite   (int 0-1)
   *
   * Returns true when the address was consumed, so the caller can stop
   * looking at it.
   */
  handleOscMessage(oscData: { address: string, value: unknown }): boolean {
    if (!oscData || typeof oscData.address !== 'string') return false
    const address = oscData.address
    if (
      address !== OSC_ADDRESS_ENABLED &&
      address !== OSC_ADDRESS_ON_REQUEST &&
      address !== OSC_ADDRESS_ON_INVITE
    ) {
      return false
    }
    const value = parseInt(String(oscData.value), 10)
    if (!Number.isFinite(value)) return true
    // A parameter reset on avatar change arrives as 0; acting on it would
    // silently switch the automation off every time the avatar changes.
    if (Date.now() - this.lastAvatarChangeTime < AVATAR_CHANGE_GUARD_MS) {
      debug.info(`[AutoInviter] Ignoring OSC ${address}=${value} — avatar changed within 30s`)
      return true
    }
    if (address === OSC_ADDRESS_ENABLED) {
      const enabled = value !== 0
      if (enabled !== this.config.enabled) this.updateConfig({ enabled })
      return true
    }
    if (address === OSC_ADDRESS_ON_REQUEST) {
      const action = ON_REQUEST_BY_INDEX[value]
      if (action && action !== this.config.onInviteRequest) this.updateConfig({ onInviteRequest: action })
      return true
    }
    const action = ON_INVITE_BY_INDEX[value]
    if (action && action !== this.config.onInvite) this.updateConfig({ onInvite: action })
    return true
  }

  /**
   * Entry point for pipeline notifications. Only the two invite types are
   * looked at; everything else returns immediately, so this stays cheap on a
   * stream that carries every friend-online event too.
   */
  async handleNotification(notification: PipelineNotification | null | undefined): Promise<void> {
    if (!notification || typeof notification !== 'object') return
    const kind = notification.type
    if (kind !== 'requestInvite' && kind !== 'invite') return

    const id = typeof notification.id === 'string' ? notification.id : ''
    if (!id) return
    // The pipeline can replay a notification after a reconnect. Answering the
    // same request twice sends two invites.
    if (this.handledNotifications.has(id)) return
    this.handledNotifications.add(id)
    if (this.handledNotifications.size > 500) {
      // Bounded: ids are only meaningful for the life of the session.
      this.handledNotifications.clear()
      this.handledNotifications.add(id)
    }

    const senderUserId = typeof notification.senderUserId === 'string' ? notification.senderUserId : ''
    const displayName = typeof notification.senderUsername === 'string' && notification.senderUsername
      ? notification.senderUsername
      : null
    if (!senderUserId) return

    if (!this.config.enabled) {
      this.record({ kind, outcome: 'skipped', userId: senderUserId, displayName, detail: 'Auto-inviter is off' })
      return
    }
    if (!this.api?.isAuthenticated()) {
      this.record({ kind, outcome: 'skipped', userId: senderUserId, displayName, detail: 'VRChat API not signed in' })
      return
    }
    const selfId = this.api.getCurrentUserId()
    if (selfId && senderUserId === selfId) return

    if (kind === 'invite') {
      await this.handleInviteReceived(notification, senderUserId, displayName)
      return
    }
    await this.handleInviteRequest(notification, senderUserId, displayName)
  }

  // --- requestInvite: they asked, we may invite ---

  private async handleInviteRequest(
    notification: PipelineNotification,
    senderUserId: string,
    displayName: string | null
  ): Promise<void> {
    const action = this.config.onInviteRequest
    if (action === 'off') {
      this.record({ kind: 'requestInvite', outcome: 'skipped', userId: senderUserId, displayName, detail: 'Requests are not answered' })
      return
    }
    const gate = this.gateReason(senderUserId)
    if (gate) {
      this.record({ kind: 'requestInvite', outcome: 'skipped', userId: senderUserId, displayName, detail: gate })
      return
    }
    const countGate = await this.playerCountGate()
    if (countGate) {
      this.record({ kind: 'requestInvite', outcome: 'skipped', userId: senderUserId, displayName, detail: countGate })
      return
    }
    if (action === 'decline') {
      await this.decline(notification.id ?? '', senderUserId, displayName, 'requestInvite')
      return
    }
    await this.invite(senderUserId, displayName)
  }

  // --- invite: they invited us ---

  private async handleInviteReceived(
    notification: PipelineNotification,
    senderUserId: string,
    displayName: string | null
  ): Promise<void> {
    if (this.config.onInvite !== 'decline') {
      this.record({ kind: 'invite', outcome: 'skipped', userId: senderUserId, displayName, detail: 'Invites left for you to answer' })
      return
    }
    const gate = this.gateReason(senderUserId)
    if (gate) {
      this.record({ kind: 'invite', outcome: 'skipped', userId: senderUserId, displayName, detail: gate })
      return
    }
    const countGate = await this.playerCountGate()
    if (countGate) {
      this.record({ kind: 'invite', outcome: 'skipped', userId: senderUserId, displayName, detail: countGate })
      return
    }
    await this.decline(notification.id ?? '', senderUserId, displayName, 'invite')
  }

  // --- shared gates ---

  /** Returns why the sender should be ignored, or null to proceed. */
  private gateReason(senderUserId: string): string | null {
    const listed = this.config.playerIds.includes(senderUserId)
    if (this.config.listMode === 'whitelist' && !listed) return 'Not on the allow list'
    if (this.config.listMode === 'blacklist' && listed) return 'On the block list'
    if (this.config.onlyWhenJoinMe) {
      const status = this.api?.getCurrentUserStatus().status ?? null
      if (status !== 'join me') return 'Your status is not Join Me'
    }
    const last = this.lastInviteByUser.get(senderUserId)
    if (last && Date.now() - last < this.config.cooldownSeconds * 1000) {
      const wait = Math.ceil((this.config.cooldownSeconds * 1000 - (Date.now() - last)) / 1000)
      return `Cooldown, ${wait}s left for this person`
    }
    return null
  }

  /**
   * The player-count condition needs the instance's user count, which only the
   * API knows. Checked after the cheap gates so a blocked sender never costs a
   * request. Returns a reason when the instance is too full, or null to go on.
   */
  private async playerCountGate(): Promise<string | null> {
    if (!this.config.onlyBelowPlayerCountEnabled) return null
    const current = vrchatLocation.get()
    if (!current.location || !current.parsed) return null
    const count = await this.fetchPlayerCount(current.location)
    if (count === null) return null
    if (count >= this.config.onlyBelowPlayerCount) {
      return `Instance has ${count} players (limit ${this.config.onlyBelowPlayerCount})`
    }
    return null
  }

  private async fetchPlayerCount(location: string): Promise<number | null> {
    const cached = this.playerCountCache
    if (cached && cached.location === location && Date.now() - cached.at < PLAYER_COUNT_TTL_MS) {
      return cached.count
    }
    const client = this.api?.getApiClient() as {
      getInstance?: (args: { path: { worldId: string, instanceId: string } }) => Promise<{ data?: { userCount?: number } }>
    } | null
    if (!client?.getInstance) return null
    const parsed = vrchatLocation.get().parsed
    if (!parsed?.worldId || !parsed.instanceId) return null
    try {
      const result = await client.getInstance({
        path: { worldId: parsed.worldId, instanceId: parsed.instanceId }
      })
      const count = result?.data?.userCount
      if (typeof count !== 'number' || !Number.isFinite(count)) return null
      this.playerCountCache = { location, count, at: Date.now() }
      return count
    } catch (error) {
      debug.warn(`[AutoInviter] Instance lookup failed: ${(error as Error).message}`)
      return null
    }
  }

  /**
   * Finds or allocates a VRChat invite-message slot holding `message`.
   *
   * VRChat stores invite messages in numbered slots per type and refuses an
   * edit for 60 minutes after the last one. Reusing a slot that already holds
   * the same text is the only way to send a message twice in an hour, so the
   * slot list is cached and matched by text first.
   *
   * Returns undefined when no slot can be allocated — the caller then sends
   * the invite without a message rather than failing the whole action.
   */
  private async ensureInviteMessageSlot(
    type: 'message' | 'response' | 'requestResponse',
    message: string
  ): Promise<number | undefined> {
    const text = message.trim().replace(/\s+/g, ' ').slice(0, 64)
    if (!text) return undefined
    const userId = this.api?.getCurrentUserId()
    const client = this.api?.getApiClient() as {
      getInviteMessages?: (args: { path: { userId: string, messageType: string } }) => Promise<{ data?: unknown }>
      updateInviteMessage?: (args: { path: { userId: string, messageType: string, slot: number }, body: { message: string } }) => Promise<{ data?: unknown }>
    } | null
    if (!userId || !client?.getInviteMessages || !client?.updateInviteMessage) return undefined
    const cacheKey = `${userId}:${type}`
    const readSlots = (rows: unknown): Array<{ slot: number, message: string, canUpdateAt: number }> => {
      if (!Array.isArray(rows)) return []
      return rows
        .filter((row: any) => typeof row?.slot === 'number')
        .map((row: any) => ({
          slot: row.slot,
          message: typeof row.message === 'string' ? row.message : '',
          canUpdateAt: Date.now() + Math.max(0, Number(row.remainingCooldownMinutes) || 0) * 60_000
        }))
    }
    try {
      let slots = this.inviteMessageCache.get(cacheKey)
      if (!slots) {
        const listed = await client.getInviteMessages({ path: { userId, messageType: type } })
        slots = readSlots(listed?.data)
        this.inviteMessageCache.set(cacheKey, slots)
      }
      const existing = slots.find((entry) => entry.message === text)
      if (existing) return existing.slot
      const free = [...slots].sort((a, b) => b.slot - a.slot).find((entry) => Date.now() >= entry.canUpdateAt)
      if (!free) return undefined
      const updated = await client.updateInviteMessage({
        path: { userId, messageType: type, slot: free.slot },
        body: { message: text }
      })
      const refreshed = readSlots(updated?.data)
      if (refreshed.length > 0) this.inviteMessageCache.set(cacheKey, refreshed)
      return free.slot
    } catch (error) {
      debug.warn(`[AutoInviter] Could not allocate an invite message slot: ${(error as Error).message}`)
      return undefined
    }
  }

  // --- actions ---

  private async invite(senderUserId: string, displayName: string | null): Promise<void> {
    const current = vrchatLocation.get()
    if (!current.parsed || !current.location) {
      this.record({
        kind: 'requestInvite',
        outcome: 'skipped',
        userId: senderUserId,
        displayName,
        detail: 'Your current instance is unknown'
      })
      return
    }
    if (!current.confirmed && this.config.requireConfirmedLocation) {
      this.record({
        kind: 'requestInvite',
        outcome: 'skipped',
        userId: senderUserId,
        displayName,
        detail: 'Instance read from the game log only, not confirmed by VRChat'
      })
      return
    }
    if (Date.now() - this.lastActionAt < MIN_GLOBAL_INTERVAL_MS) {
      this.record({
        kind: 'requestInvite',
        outcome: 'skipped',
        userId: senderUserId,
        displayName,
        detail: 'Rate limit, try again in a moment'
      })
      return
    }
    const client = this.api?.getApiClient() as {
      inviteUser?: (args: { path: { userId: string }, body: { instanceId: string, messageSlot?: number } }) => Promise<unknown>
    } | null
    if (!client?.inviteUser) {
      this.record({ kind: 'requestInvite', outcome: 'failed', userId: senderUserId, displayName, detail: 'Invite API unavailable' })
      return
    }
    try {
      this.lastActionAt = Date.now()
      const messageSlot = this.config.acceptMessageEnabled
        ? await this.ensureInviteMessageSlot('message', this.config.acceptInviteRequestMessage)
        : undefined
      await client.inviteUser({
        path: { userId: senderUserId },
        // The instance string is passed through verbatim: VRChat expects the
        // qualifiers (region, group, groupAccessType) to be present.
        body: messageSlot === undefined
          ? { instanceId: current.location }
          : { instanceId: current.location, messageSlot }
      })
      this.lastInviteByUser.set(senderUserId, Date.now())
      this.record({ kind: 'requestInvite', outcome: 'invited', userId: senderUserId, displayName, detail: '' })
      debug.info(`[AutoInviter] Invited ${displayName ?? senderUserId} to ${current.location}`)
    } catch (error) {
      const message = this.describeError(error)
      this.record({ kind: 'requestInvite', outcome: 'failed', userId: senderUserId, displayName, detail: message })
      debug.warn(`[AutoInviter] Invite to ${displayName ?? senderUserId} failed: ${message}`)
    }
  }

  private async decline(
    notificationId: string,
    senderUserId: string,
    displayName: string | null,
    kind: 'invite' | 'requestInvite'
  ): Promise<void> {
    if (!notificationId) return
    const client = this.api?.getApiClient() as {
      respondInvite?: (args: { path: { notificationId: string }, body: { responseSlot: number } }) => Promise<unknown>
      deleteNotification?: (args: { path: { notificationId: string } }) => Promise<unknown>
    } | null
    if (!client?.respondInvite) {
      this.record({ kind, outcome: 'failed', userId: senderUserId, displayName, detail: 'Decline API unavailable' })
      return
    }
    try {
      this.lastActionAt = Date.now()
      // Slot 0 is the empty response slot. A custom message needs a slot
      // allocated per message type, which is a separate rate-limited call.
      let responseSlot = 0
      if (this.config.declineMessageEnabled) {
        const message = kind === 'invite'
          ? this.config.declineInviteMessage
          : this.config.declineInviteRequestMessage
        const slot = await this.ensureInviteMessageSlot(
          kind === 'invite' ? 'response' : 'requestResponse',
          message
        )
        if (slot !== undefined) responseSlot = slot
      }
      await client.respondInvite({ path: { notificationId }, body: { responseSlot } })
      // Answering does not clear it from the VRChat UI; hiding it does.
      await client.deleteNotification?.({ path: { notificationId } }).catch(() => { /* best effort */ })
      this.record({ kind, outcome: 'declined', userId: senderUserId, displayName, detail: '' })
    } catch (error) {
      const message = this.describeError(error)
      this.record({ kind, outcome: 'failed', userId: senderUserId, displayName, detail: message })
      debug.warn(`[AutoInviter] Decline for ${displayName ?? senderUserId} failed: ${message}`)
    }
  }

  private describeError(error: unknown): string {
    const err = error as { message?: string, response?: { status?: number, data?: { error?: { message?: string } } } }
    const apiMessage = err?.response?.data?.error?.message
    if (typeof apiMessage === 'string' && apiMessage) return apiMessage
    const status = err?.response?.status
    if (status === 403) return 'VRChat refused the invite'
    if (status === 429) return 'VRChat rate limit reached'
    return err?.message || 'Unknown error'
  }

  close(): void {
    this.log = []
    this.lastInviteByUser.clear()
    this.handledNotifications.clear()
    this.inviteMessageCache.clear()
    this.playerCountCache = null
    debug.info('[AutoInviter] Container closed')
  }
}

export default AutoInviter
