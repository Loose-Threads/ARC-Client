/**
 * Pure VRChat location parsing.
 *
 * Deliberately free of Electron, fs and network imports so the rules can be
 * tested directly. `vrchatLocation.ts` owns the I/O.
 *
 * The instance string is the authoritative shape VRChat uses everywhere:
 *
 *   wrld_<uuid>:<instance>~region(us)~group(grp_<uuid>)~groupAccessType(public)
 *
 * The part after the colon is what an invite has to name, qualifiers included,
 * so it is kept verbatim rather than rebuilt from parsed fields.
 */

export interface ParsedLocation {
  /** The string as VRChat gave it to us. */
  raw: string
  worldId: string
  /** Everything after the colon, qualifiers included. Empty for a bare world. */
  instanceId: string
  /** public | friends | friends+ | invite | invite+ | group | group+ */
  accessType: string
  groupId: string | null
  groupAccessType: string | null
  region: string | null
  /**
   * False for the sentinel values (`offline`, `private`, `traveling`, `local`)
   * and for a bare world id with no instance. Nothing can be invited to those.
   */
  isRealInstance: boolean
}

const SENTINELS = new Set(['offline', 'private', 'traveling', 'local'])

/** Values VRChat returns when the user is not in a joinable instance. */
export function isSentinelLocation(location: string): boolean {
  const value = String(location ?? '').trim()
  if (value === '') return true
  const head = value.split(':')[0]
  return SENTINELS.has(head) || SENTINELS.has(value)
}

export function parseLocation(location: string | null | undefined): ParsedLocation | null {
  const raw = String(location ?? '').trim()
  if (raw === '' || isSentinelLocation(raw)) return null

  const sep = raw.indexOf(':')
  const worldId = sep >= 0 ? raw.slice(0, sep) : raw
  const instanceId = sep >= 0 ? raw.slice(sep + 1) : ''

  const parsed: ParsedLocation = {
    raw,
    worldId,
    instanceId,
    accessType: 'public',
    groupId: null,
    groupAccessType: null,
    region: null,
    // A bare world id names no instance, so there is nothing to invite to.
    isRealInstance: instanceId !== ''
  }
  if (!parsed.isRealInstance) return parsed

  let privateId: string | null = null
  let friendsId: string | null = null
  let hiddenId: string | null = null
  let canRequestInvite = false

  for (const [index, segment] of instanceId.split('~').entries()) {
    if (index === 0) continue
    const open = segment.indexOf('(')
    const close = open >= 0 ? segment.lastIndexOf(')') : -1
    const key = close >= 0 ? segment.slice(0, open) : segment
    const value = open >= 0 && close > open ? segment.slice(open + 1, close) : ''
    switch (key) {
      case 'private':
        privateId = value
        break
      case 'friends':
        friendsId = value
        break
      case 'hidden':
        hiddenId = value
        break
      case 'canRequestInvite':
        canRequestInvite = true
        break
      case 'region':
        parsed.region = value || null
        break
      case 'group':
        parsed.groupId = value || null
        break
      case 'groupAccessType':
        parsed.groupAccessType = value || null
        break
      default:
        break
    }
  }

  if (privateId !== null) {
    parsed.accessType = canRequestInvite ? 'invite+' : 'invite'
  } else if (friendsId !== null) {
    parsed.accessType = 'friends'
  } else if (hiddenId !== null) {
    parsed.accessType = 'friends+'
  } else if (parsed.groupId !== null) {
    parsed.accessType = parsed.groupAccessType === 'plus' ? 'group+' : 'group'
  }

  return parsed
}

/** Human label for an access type, for display only. */
export function accessTypeLabel(accessType: string): string {
  switch (accessType) {
    case 'friends':
      return 'Friends'
    case 'friends+':
      return 'Friends of Friends'
    case 'invite':
      return 'Invite'
    case 'invite+':
      return 'Invite+'
    case 'group':
      return 'Group'
    case 'group+':
      return 'Group+'
    default:
      return 'Public'
  }
}

/**
 * Whether an invite can be sent to this instance.
 *
 * VRChat refuses an invite to a public instance you are not the owner of, and
 * to friends-only instances the recipient cannot reach. Those are server-side
 * rules we cannot pre-empt, so they are not checked here. This only rejects the
 * states where an invite is meaningless: no instance at all, or a sentinel.
 */
export function isInvitableLocation(parsed: ParsedLocation | null): boolean {
  return !!parsed && parsed.isRealInstance && parsed.worldId.startsWith('wrld_')
}

// ---------------------------------------------------------------------------
// Game log
// ---------------------------------------------------------------------------

export interface GameLogState {
  location: string | null
  worldName: string | null
  /** Timestamp of the line that produced `location`, not the read time. */
  updatedAt: number | null
}

export function createGameLogState(): GameLogState {
  return { location: null, worldName: null, updatedAt: null }
}

/** `2026.12.16 18:04:11 Debug      -  [Behaviour] Joining wrld_xxx:12345~region(us)` */
const LOG_JOIN = /\[Behaviour\]\s+Joining\s+(wrld_[A-Za-z0-9-]+(?::\S+)?)\s*$/
const LOG_ROOM_NAME = /\[Behaviour\]\s+Joining or Creating Room:\s*(.+?)\s*$/
const LOG_LEFT = /\[Behaviour\]\s+OnLeftRoom\s*$/
const LOG_QUIT = /VRCApplication:\s+(?:OnApplicationQuit|HandleApplicationQuit)/

export interface ScannedLine {
  kind: 'join' | 'left' | 'quit' | 'roomName'
  value?: string
}

/** Classify one log line. Returns null for the overwhelming majority of lines. */
export function scanLogLine(line: string): ScannedLine | null {
  if (!line) return null
  const join = LOG_JOIN.exec(line)
  if (join) return { kind: 'join', value: join[1] }
  const room = LOG_ROOM_NAME.exec(line)
  if (room) return { kind: 'roomName', value: room[1] }
  if (LOG_LEFT.test(line)) return { kind: 'left' }
  if (LOG_QUIT.test(line)) return { kind: 'quit' }
  return null
}

/**
 * Fold one log line into the running state.
 *
 * `Joining or Creating Room:` carries the world's display name and arrives a
 * few lines after `Joining`, so it is attached to whatever location is current
 * rather than starting a new one.
 */
export function applyLogLine(state: GameLogState, line: string, at: number): GameLogState {
  const scanned = scanLogLine(line)
  if (!scanned) return state
  switch (scanned.kind) {
    case 'join':
      return { location: scanned.value ?? null, worldName: null, updatedAt: at }
    case 'roomName':
      return state.location ? { ...state, worldName: scanned.value ?? null } : state
    case 'left':
    case 'quit':
      return { location: null, worldName: null, updatedAt: at }
    default:
      return state
  }
}

/** Fold a whole chunk, so a reader does not have to split lines itself. */
export function applyLogChunk(state: GameLogState, chunk: string, at: number): GameLogState {
  let next = state
  for (const line of chunk.split(/\r?\n/)) {
    if (line) next = applyLogLine(next, line, at)
  }
  return next
}

export interface LogFileEntry {
  path: string
  /** Last write time, ms since epoch. */
  modifiedAt: number
}

/**
 * Pick the log file VRChat is actually writing to.
 *
 * Chosen by last-write time, never creation time. VRChat leaves every previous
 * session's log on disk, so the newest *created* file belongs to whichever
 * client was launched most recently — which may have been closed minutes ago.
 * That is the defect reported as OyasumiVR#275: the parser latched onto a dead
 * session and the world context froze on it.
 *
 * `liveWindowMs` additionally rejects a file nobody has written to recently,
 * so a closed client is never treated as the current session.
 */
export function pickLiveLogFile(
  entries: LogFileEntry[],
  now: number,
  liveWindowMs: number
): LogFileEntry | null {
  let best: LogFileEntry | null = null
  for (const entry of entries) {
    if (now - entry.modifiedAt > liveWindowMs) continue
    if (!best || entry.modifiedAt > best.modifiedAt) best = entry
  }
  return best
}
