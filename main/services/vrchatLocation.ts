/**
 * VRChat location resolution.
 *
 * One question: which instance is the local user in right now, so an invite
 * can name it?
 *
 * The VRChat API is the source of truth. `GET /auth/user` carries `location`,
 * and the pipeline pushes `user-location` whenever it changes. Both describe
 * the account, not a process, so they are correct even when several VRChat
 * clients are running, and correct the moment one of them closes.
 *
 * The game log is a fallback only. It is per-process and it is easy to read the
 * wrong one — a closed client's log is still on disk and can be the newest by
 * creation time. That is OyasumiVR#275, reported by this project's own author.
 * Two rules follow from it and both are enforced here:
 *
 *   1. The log never overrides a location the API has confirmed.
 *   2. The log file is chosen by last-write time and must have been written to
 *      recently, so a dead session cannot be mistaken for the live one.
 *
 * A location from the log alone is reported as unconfirmed, and the container
 * refuses to invite from it unless the user has explicitly allowed that.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import debug from './debugger'
import {
  applyLogChunk,
  createGameLogState,
  isInvitableLocation,
  parseLocation,
  pickLiveLogFile,
  type GameLogState,
  type LogFileEntry,
  type ParsedLocation
} from './vrchatLocationParser'

export type LocationSource = 'api' | 'pipeline' | 'log' | 'none'

export interface ResolvedLocation {
  /** The location string an invite would name. Null when unknown. */
  location: string | null
  worldName: string | null
  parsed: ParsedLocation | null
  source: LocationSource
  /**
   * True only when the API or the pipeline supplied the value. A log-only
   * location is never confirmed, because the log may belong to a client that
   * has already closed.
   */
  confirmed: boolean
  updatedAt: number | null
}

/** The API re-read is cheap but not free; this bounds it. */
const API_REFRESH_MS = 15_000
/** A log nobody has written to for this long belongs to a closed client. */
const LOG_LIVE_WINDOW_MS = 60_000
const LOG_POLL_MS = 2_000
/**
 * A file that already existed when we attached is read from this many bytes
 * before its end, so a session already in progress is picked up without
 * replaying the whole log.
 */
const LOG_TAIL_BYTES = 256 * 1024

interface VrchatApiLike {
  isAuthenticated(): boolean
  getApiClient(): unknown
}

function emptyLocation(): ResolvedLocation {
  return {
    location: null,
    worldName: null,
    parsed: null,
    source: 'none',
    confirmed: false,
    updatedAt: null
  }
}

/** Every directory a VRChat log can live in, most likely first. */
function logDirectories(): string[] {
  const home = os.homedir()
  const dirs = [
    path.join(home, 'AppData', 'LocalLow', 'VRChat', 'VRChat'),
    path.join(process.env.USERPROFILE ?? home, 'AppData', 'LocalLow', 'VRChat', 'VRChat')
  ]
  return [...new Set(dirs)]
}

class VrchatLocationResolver {
  private api: VrchatApiLike | null = null
  private apiLocation: ResolvedLocation = emptyLocation()
  private logState: GameLogState = createGameLogState()
  private apiCheckedAt = 0
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private watchedPath: string | null = null
  private watchedOffset = 0
  private watcher: fs.FSWatcher | null = null
  private apiRefreshInFlight = false
  private onChange: ((location: ResolvedLocation) => void) | null = null

  attach(api: VrchatApiLike): void {
    this.api = api
  }

  setChangeCallback(callback: (location: ResolvedLocation) => void): void {
    this.onChange = callback
  }

  start(): void {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      this.refreshFromApi().catch(() => { /* logged inside */ })
      this.pollLog()
    }, LOG_POLL_MS)
    // Do not wait a poll interval for the first answer.
    void this.refreshFromApi()
    this.pollLog()
    debug.info('[Location] Resolver started')
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    this.detachWatcher()
    debug.info('[Location] Resolver stopped')
  }

  /**
   * The pipeline reported a location. This is account state, not process
   * state, so it is authoritative in exactly the same way the API is.
   */
  applyPipelineLocation(location: string | null, worldName?: string | null): void {
    if (!location) {
      // `offline`/`private`/`traveling` are real answers, not missing ones.
      this.apiLocation = { ...emptyLocation(), source: 'pipeline', updatedAt: Date.now() }
      this.emit()
      return
    }
    const parsed = parseLocation(location)
    this.apiLocation = {
      location,
      worldName: worldName ?? this.apiLocation.worldName ?? null,
      parsed,
      source: 'pipeline',
      confirmed: true,
      updatedAt: Date.now()
    }
    this.emit()
  }

  /** Force an API re-read on the next call to `get()`. */
  invalidate(): void {
    this.apiCheckedAt = 0
  }

  async refreshFromApi(force = false): Promise<void> {
    if (!this.api || !this.api.isAuthenticated()) return
    if (this.apiRefreshInFlight) return
    if (!force && Date.now() - this.apiCheckedAt < API_REFRESH_MS) return
    this.apiRefreshInFlight = true
    try {
      const client = this.api.getApiClient() as {
        getCurrentUser?: () => Promise<{ data?: Record<string, unknown> }>
      }
      const result = await client.getCurrentUser?.()
      const data = result?.data
      if (!data) return
      this.apiCheckedAt = Date.now()
      const rawLocation = typeof data.location === 'string' ? data.location : null
      const traveling = typeof data.travelingToLocation === 'string' ? data.travelingToLocation : null
      // A user mid-travel has no usable instance yet; the destination is not
      // joinable and the origin has been left. Report unknown rather than stale.
      const usable = traveling ? null : rawLocation
      const parsed = parseLocation(usable)
      this.apiLocation = {
        location: usable,
        worldName: this.apiLocation.worldName ?? null,
        parsed,
        source: 'api',
        confirmed: true,
        updatedAt: Date.now()
      }
      this.emit()
    } catch (error) {
      debug.warn(`[Location] API refresh failed: ${(error as Error).message}`)
    } finally {
      this.apiRefreshInFlight = false
    }
  }

  /**
   * The current best answer. The API wins whenever it has one; the log fills in
   * only when it does not, and is then explicitly marked unconfirmed.
   */
  get(): ResolvedLocation {
    if (this.apiLocation.confirmed && this.apiLocation.parsed) {
      return {
        ...this.apiLocation,
        worldName: this.apiLocation.worldName ?? this.logState.worldName
      }
    }
    if (this.apiLocation.confirmed) {
      // The API answered, and the answer was "not in an instance".
      return this.apiLocation
    }
    if (this.logState.location) {
      return {
        location: this.logState.location,
        worldName: this.logState.worldName,
        parsed: parseLocation(this.logState.location),
        source: 'log',
        confirmed: false,
        updatedAt: this.logState.updatedAt
      }
    }
    return emptyLocation()
  }

  /** Whether an invite could be sent right now. */
  isInvitable(allowUnconfirmed: boolean): boolean {
    const current = this.get()
    if (!isInvitableLocation(current.parsed)) return false
    return current.confirmed || allowUnconfirmed
  }

  // --- game log ---

  private pollLog(): void {
    const file = this.findLogFile()
    if (!file) return
    if (file !== this.watchedPath) {
      this.attachLogFile(file)
      return
    }
    this.readNewBytes()
  }

  private findLogFile(): string | null {
    const entries: LogFileEntry[] = []
    for (const dir of logDirectories()) {
      let names: string[]
      try {
        names = fs.readdirSync(dir)
      } catch {
        continue
      }
      for (const name of names) {
        if (!name.startsWith('output_log_') || !name.endsWith('.txt')) continue
        const full = path.join(dir, name)
        try {
          const stat = fs.statSync(full)
          entries.push({ path: full, modifiedAt: stat.mtimeMs })
        } catch {
          // Vanished between readdir and stat; ignore.
        }
      }
    }
    const picked = pickLiveLogFile(entries, Date.now(), LOG_LIVE_WINDOW_MS)
    return picked?.path ?? null
  }

  private attachLogFile(file: string): void {
    this.detachWatcher()
    this.watchedPath = file
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch {
      this.watchedPath = null
      return
    }
    // A log that already has content belongs to a session in progress, so only
    // its tail is replayed. A fresh file is read from the beginning.
    this.watchedOffset = size > LOG_TAIL_BYTES ? size - LOG_TAIL_BYTES : 0
    const previous = this.logState
    this.logState = createGameLogState()
    this.readNewBytes()
    if (!this.logState.location && previous.location) {
      // Tail read found nothing conclusive; keep what we had rather than
      // blanking a known location on an attach.
      this.logState = previous
    }
    try {
      this.watcher = fs.watch(file, () => this.readNewBytes())
      this.watcher.on('error', () => this.detachWatcher())
    } catch {
      // fs.watch is a latency optimisation; the poll still works without it.
    }
    debug.info(`[Location] Attached to VRChat log ${path.basename(file)}`)
    this.emit()
  }

  private detachWatcher(): void {
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        // already closed
      }
      this.watcher = null
    }
  }

  private readNewBytes(): void {
    if (!this.watchedPath) return
    let size = 0
    try {
      size = fs.statSync(this.watchedPath).size
    } catch {
      // The file was removed or the client closed; forget it and re-pick.
      this.watchedPath = null
      this.detachWatcher()
      return
    }
    // VRChat truncates and restarts a log file within the same session.
    if (size < this.watchedOffset) this.watchedOffset = 0
    if (size === this.watchedOffset) return
    const length = size - this.watchedOffset
    const buffer = Buffer.alloc(length)
    let fd: number | null = null
    try {
      fd = fs.openSync(this.watchedPath, 'r')
      fs.readSync(fd, buffer, 0, length, this.watchedOffset)
    } catch {
      return
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          // ignore
        }
      }
    }
    this.watchedOffset = size
    const before = this.logState.location
    this.logState = applyLogChunk(this.logState, buffer.toString('utf8'), Date.now())
    if (this.logState.location !== before) this.emit()
  }

  private emit(): void {
    this.onChange?.(this.get())
  }
}

export const vrchatLocation = new VrchatLocationResolver()
export default vrchatLocation
export { VrchatLocationResolver }
