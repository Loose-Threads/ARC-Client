// ====
// updaterService — thin wrapper over electron-updater.
//
// The client updates itself from GitHub Releases. The server is only a
// nudge channel (minimum-version warning + dashboard badge); it never
// serves binaries, so updates keep working when the server is down or the
// user is pointed at a custom server.
//
// Design notes:
//   - autoDownload is false: the user clicks Download. A background
//     download that starts without consent is a surprise on metered links.
//   - autoInstallOnAppQuit is true: once downloaded, closing the app still
//     applies the update, so a user who ignores the prompt is not stuck on
//     the old build forever.
//   - publisherName is deliberately NOT set. The build is unsigned, and
//     electron-updater fails the update when it cannot verify a publisher
//     that was declared. Integrity still comes from the sha512 in
//     latest.yml, fetched over HTTPS from GitHub.
//   - Every entry point is a no-op when the app is not packaged: there is
//     no app-update.yml in a dev run and electron-updater throws without it.
// ====
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateInfo, ProgressInfo } from 'electron-updater'
import debug from './debugger'

export type UpdateChannel = 'stable' | 'beta'

export type UpdaterState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error'
  | 'unsupported'

export interface UpdaterStatus {
  state: UpdaterState
  currentVersion: string
  channel: UpdateChannel
  availableVersion: string | null
  releaseNotes: string | null
  releaseDate: string | null
  percent: number
  bytesPerSecond: number
  transferred: number
  total: number
  message: string | null
  lastCheckedAt: string | null
}

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const INITIAL_CHECK_DELAY_MS = 10_000

type StatusListener = (status: UpdaterStatus) => void

class UpdaterService {
  private channel: UpdateChannel = 'stable'
  private status: UpdaterStatus
  private listeners = new Set<StatusListener>()
  private initialTimer: NodeJS.Timeout | null = null
  private intervalTimer: NodeJS.Timeout | null = null
  private wired = false

  constructor() {
    this.status = {
      state: app.isPackaged ? 'idle' : 'unsupported',
      currentVersion: app.getVersion(),
      channel: 'stable',
      availableVersion: null,
      releaseNotes: null,
      releaseDate: null,
      percent: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: 0,
      message: app.isPackaged ? null : 'Updates are only available in an installed build.',
      lastCheckedAt: null
    }
  }

  getStatus(): UpdaterStatus {
    return { ...this.status }
  }

  onStatus(listener: StatusListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(patch: Partial<UpdaterStatus>): void {
    this.status = { ...this.status, ...patch }
    for (const listener of this.listeners) {
      try {
        listener(this.getStatus())
      } catch (err) {
        debug.warn(`[updater] status listener failed: ${(err as Error).message}`)
      }
    }
  }

  private wireEvents(): void {
    if (this.wired) return
    this.wired = true
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    this.applyFeedOverride()
    autoUpdater.on('checking-for-update', () => {
      this.emit({ state: 'checking', message: null })
    })
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      this.emit({
        state: 'available',
        availableVersion: info.version,
        releaseNotes: this.normaliseNotes(info.releaseNotes),
        releaseDate: info.releaseDate ?? null,
        message: null,
        lastCheckedAt: new Date().toISOString()
      })
      debug.info(`[updater] update available: ${info.version}`)
    })
    autoUpdater.on('update-not-available', () => {
      this.emit({
        state: 'up-to-date',
        availableVersion: null,
        releaseNotes: null,
        releaseDate: null,
        message: null,
        lastCheckedAt: new Date().toISOString()
      })
    })
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      this.emit({
        state: 'downloading',
        percent: Math.max(0, Math.min(100, Math.round(progress.percent))),
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total
      })
    })
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      this.emit({
        state: 'downloaded',
        availableVersion: info.version,
        percent: 100,
        message: null
      })
      debug.info(`[updater] update downloaded: ${info.version}`)
    })
    autoUpdater.on('error', (err: Error) => {
      this.emit({
        state: 'error',
        message: this.friendlyError(err),
        lastCheckedAt: new Date().toISOString()
      })
      debug.warn(`[updater] error: ${err?.message}`)
    })
  }

  /**
   * Turn an electron-updater failure into something a user can act on.
   *
   * The raw error is a multi-line HTTP dump with headers and a stack, which
   * is useless in a settings card. The common case by far is a release with
   * no update manifest — every build published before the updater existed
   * shipped only a .7z — and that is not a fault the user can fix.
   */
  private friendlyError(err: Error | null | undefined): string {
    const raw = err?.message ?? ''
    const code = (err as { code?: string } | null)?.code ?? ''
    if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' || /Cannot find (latest|beta|alpha)\.yml/i.test(raw)) {
      return 'No update has been published for this channel yet.'
    }
    if (/404/.test(raw)) {
      return 'The update feed could not be found. No update may be published yet.'
    }
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ERR_INTERNET_DISCONNECTED|ERR_NETWORK/i.test(raw + code)) {
      return 'Could not reach the update server. Check your connection and try again.'
    }
    if (/ERR_CHECKSUM_MISMATCH/i.test(raw + code)) {
      return 'The downloaded update failed its integrity check and was discarded.'
    }
    // Fall back to the first line only — never the headers/stack dump.
    const firstLine = raw.split('\n').find((line) => line.trim()) ?? ''
    return firstLine ? firstLine.slice(0, 200) : 'Update check failed.'
  }

  /**
   * Point the updater at a local HTTP feed instead of GitHub.
   *
   * Set ARC_UPDATE_FEED_URL to a base URL (e.g. http://127.0.0.1:8099)
   * serving latest.yml and the installer, to exercise the whole
   * check -> download -> install path without publishing a release.
   * `npm run feed` serves dist/ for exactly this.
   *
   * It must be http(s): electron-updater fetches through Electron's
   * net.request, which rejects file:// with "ClientRequest only supports
   * http: and https: protocols".
   */
  private applyFeedOverride(): void {
    const feedUrl = process.env.ARC_UPDATE_FEED_URL
    if (!feedUrl || !feedUrl.trim()) return
    const trimmed = feedUrl.trim()
    if (!/^https?:\/\//i.test(trimmed)) {
      debug.warn(`[updater] ARC_UPDATE_FEED_URL must be http(s), ignoring: ${trimmed}`)
      return
    }
    try {
      autoUpdater.setFeedURL({ provider: 'generic', url: trimmed })
      debug.info(`[updater] feed overridden to ${trimmed}`)
    } catch (err) {
      debug.warn(`[updater] could not apply ARC_UPDATE_FEED_URL: ${(err as Error).message}`)
    }
  }

  private normaliseNotes(notes: UpdateInfo['releaseNotes']): string | null {
    if (!notes) return null
    if (typeof notes === 'string') return notes
    if (Array.isArray(notes)) {
      return notes
        .map((entry) => (typeof entry === 'string' ? entry : entry?.note ?? ''))
        .filter(Boolean)
        .join('\n\n')
    }
    return null
  }

  setChannel(channel: UpdateChannel): void {
    if (channel !== 'stable' && channel !== 'beta') return
    if (this.channel === channel) return
    this.channel = channel
    this.emit({ channel })
    if (!app.isPackaged) return
    // 'latest' is the stable feed; 'beta' is the prerelease feed. Both are
    // produced by electron-builder from the same publish config.
    autoUpdater.channel = channel === 'beta' ? 'beta' : 'latest'
    autoUpdater.allowPrerelease = channel === 'beta'
    debug.info(`[updater] channel set to ${channel}`)
  }

  async checkForUpdates(manual = false): Promise<UpdaterStatus> {
    if (!app.isPackaged) {
      this.emit({ state: 'unsupported', message: 'Updates are only available in an installed build.' })
      return this.getStatus()
    }
    if (this.status.state === 'downloading') return this.getStatus()
    this.wireEvents()
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      const message = this.friendlyError(err as Error)
      this.emit({ state: 'error', message, lastCheckedAt: new Date().toISOString() })
      if (manual) debug.warn(`[updater] manual check failed: ${(err as Error)?.message}`)
    }
    return this.getStatus()
  }

  async downloadUpdate(): Promise<UpdaterStatus> {
    if (!app.isPackaged) return this.getStatus()
    if (this.status.state !== 'available' && this.status.state !== 'error') return this.getStatus()
    this.wireEvents()
    try {
      this.emit({ state: 'downloading', percent: 0, message: null })
      await autoUpdater.downloadUpdate()
    } catch (err) {
      this.emit({ state: 'error', message: this.friendlyError(err as Error) })
    }
    return this.getStatus()
  }

  /**
   * Quit and install.
   *
   * `isSilent=false` deliberately shows the assisted NSIS wizard: the build
   * is unsigned, and a silent install of an unsigned binary is exactly the
   * shape SmartScreen and AV heuristics flag. The wizard also lets the user
   * keep their chosen install directory. `isForceRunAfter=true` relaunches
   * the app from the finish page so the user lands back in a working client.
   */
  quitAndInstall(): void {
    if (!app.isPackaged) return
    if (this.status.state !== 'downloaded') return
    debug.info('[updater] quitting to install update')
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall(false, true)
      } catch (err) {
        debug.error(`[updater] quitAndInstall failed: ${(err as Error).message}`)
      }
    })
  }

  start(): void {
    if (!app.isPackaged) return
    this.wireEvents()
    this.initialTimer = setTimeout(() => {
      void this.checkForUpdates(false)
    }, INITIAL_CHECK_DELAY_MS)
    this.intervalTimer = setInterval(() => {
      void this.checkForUpdates(false)
    }, CHECK_INTERVAL_MS)
  }

  stop(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer)
      this.initialTimer = null
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer)
      this.intervalTimer = null
    }
    this.listeners.clear()
  }
}

const updaterService = new UpdaterService()
export default updaterService
