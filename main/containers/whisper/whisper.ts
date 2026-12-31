// =====================================================================
// WhisperAddon — Node worker_thread supervisor for Whisper speech
// recognition. Replaces the previous C# sub-process bridge.
//
// Architecture:
//   * Renderer AudioWorklet captures mic (Int16 PCM, ~85ms chunks)
//   * Renderer sends chunks over IPC (whisper-audio-chunk)
//   * Main process WhisperAddon forwards chunks to the worker
//     via worker.postMessage({type:'waveform', chunk, ...}) with the
//     ArrayBuffer transferred (zero-copy)
//   * Worker accumulates chunks through an activation-level gate,
//     resamples to 16 kHz mono, and calls
//     @kutalia/whisper-node-addon's transcribe({pcmf32}) on flush
//   * Worker posts back {type:'result', text}, {type:'level', value},
//     {type:'status', state}, {type:'result', ...}, {type:'error'}
//   * WhisperAddon translates worker events into the existing
//     whisper-update / whisper-capture-control IPC channels so the
//     renderer composable (useWhisper.ts) doesn't need to change.
//
// Crash isolation:
//   * A segfault or uncaught exception in the worker's N-API native code
//     kills only the worker isolate. The main process keeps running,
//     the supervisor catches the exit event, marks engineState='error',
//     pushes status to the renderer, and exposes restart() so the user
//     can respawn the worker on next start().
// =====================================================================

import { Worker } from 'node:worker_threads'
import path from 'node:path'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import https from 'node:https'
import { app } from 'electron'
import debug from '../../services/debugger'
import configManager from '../../services/configManager'
import type { WhisperConfig, WhisperCommand, WhisperCommandParam } from '../../services/configManager'
import type { OscServiceLike } from './osc-types'

// ── OSC module-toggle contract ────────────────────────────────────
//   EXPERIMENTAL - UNSTABLE - NEEDS LOTS OF TESTING FIRST
// These addresses let a VRChat avatar parameter directly drive the
// start/stop state of the Whisper addon. Wire contract:
//   /avatar/parameters/ARCOSC/Whisper/State   — 0/1 (non-zero truthy) → start, 0/false → stop
//   /avatar/parameters/ARCOSC/Whisper/AutoStart — 0/1 → flips `whisperAutostart` in config.json
//
// Both are registered as local-only in main/index.ts:605 so the
// ARC-OSC server never sees them. The shape mirrors the pattern
// future modules (Hyperate, OSCLeash, etc.) will follow when wired.
export const OSC_ADDRESS_WHISPER_STATE = '/avatar/parameters/ARCOSC/Whisper/State'
export const OSC_ADDRESS_WHISPER_AUTO_START = '/avatar/parameters/ARCOSC/Whisper/AutoStart'

// ── Public types (consumed by preload + renderer composable) ──────

/**
 * State-machine for the Whisper engine. Mirrors the visibility of
 * Hyperate / OscGoesBrrr / OSCLeash — every transition calls
 * pushStatus() so the renderer knows exactly where we are.
 *
 *   stopped        — not running, no worker alive
 *   preparing      — worker file missing OR pre-spawn checks
 *                    running (added so the user sees "Preparing…"
 *                    separately from "Starting…")
 *   loading-model  — worker file is fine, but model file is missing
 *                    or invalid (UI can prompt the user to download)
 *   starting       — `new Worker(...)` succeeded, awaiting the
 *                    worker's `{type:'ready'}` reply
 *   running        — worker is alive and bound to the model; we
 *                    are processing audio chunks
 *   stopping       — stop() was called, shutdown message sent,
 *                    waiting for the worker to exit cleanly
 *   error          — fatal; check `lastError`
 */
export type WhisperEngineState =
  | 'stopped'
  | 'preparing'
  | 'loading-model'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'
export type WhisperModelState = 'missing' | 'invalid' | 'downloading' | 'extracting' | 'ready'

export interface WhisperStatusEvent {
  // Renderer uses `engineState` (not `state`) — must match
  // renderer/src/composables/useWhisper.ts's WhisperStatus type.
  engineState: WhisperEngineState
  // Mirrors `enabled` in the renderer's WhisperStatus. Drives the
  // Start/Stop button label in the UI.
  enabled: boolean
  message?: string | null
  modelPath?: string | null
  modelState?: WhisperModelState
  lastError?: string | null
  inputDeviceId?: string | null
  inputGain?: number
  minInputLevel?: number
  // Set true when the most recent start/stop was driven by an
  // inbound OSC message at ARCOSC/Whisper/State. Surfaced to the
  // renderer so the Autostart toggle can grey out + show tooltip.
  oscDriven?: boolean
}

export interface WhisperResultEvent {
  isFinal: true
  text: string
  confidence: number
  matchedCommandId?: string
  matchedCommandName?: string
  matchedDirection?: 'forward' | 'reverse'
}

export interface WhisperDownloadProgress {
  state: 'downloading' | 'extracting' | 'ready' | 'error'
  percent?: number
  downloadedBytes?: number
  totalBytes?: number
  message?: string
}

export interface WhisperPreflightResult {
  ok: boolean
  bundledLibsOk: boolean
  bridgePath: string | null
  lastError: string | null
}

// ── Worker IPC protocol (discriminated unions) ─────────────────────

interface WorkerCommandInit {
  type: 'init'
  modelPath: string
  language?: string
}
interface WorkerCommandConfigure {
  type: 'configure'
  minInputLevel: number
  minUtteranceMs: number
  maxUtteranceMs: number
}
interface WorkerCommandWaveform {
  type: 'waveform'
  chunk: ArrayBuffer
  sampleRate: number
  level: number
}
interface WorkerCommandPreflight {
  type: 'preflight'
}
interface WorkerCommandShutdown {
  type: 'shutdown'
}
type WorkerCommand =
  | WorkerCommandInit
  | WorkerCommandConfigure
  | WorkerCommandWaveform
  | WorkerCommandPreflight
  | WorkerCommandShutdown

interface WorkerEventReady {
  type: 'ready'
  modelPath: string
  sampleRate: number
}
interface WorkerEventStatus {
  type: 'status'
  state: 'stopped' | 'loading-model' | 'running' | 'ready' | 'error'
  message?: string
}
interface WorkerEventLevel {
  type: 'level'
  value: number
}
interface WorkerEventResult {
  type: 'result'
  text: string
  confidence: number
}
interface WorkerEventError {
  type: 'error'
  message: string
}
type WorkerEvent =
  | WorkerEventReady
  | WorkerEventStatus
  | WorkerEventLevel
  | WorkerEventResult
  | WorkerEventError

// ── Model constants (Node owns the model download) ──────────────────

const MODEL_NAME = 'ggml-tiny.en.bin'
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_NAME}`
const MODEL_LIST_URL = 'https://huggingface.co/ggerganov/whisper.cpp/tree/main'
const MODEL_MIN_BYTES = 50 * 1024 * 1024
const GGML_MAGIC = 0x67676d6c // "lmgg" little-endian
const WHISPER_SAMPLE_RATE = 16000
// Gate floor. 0 used to mean "disabled", which held the gate open
// forever so nothing flushed until the 30s max-utterance cap. Mirrors
// MIN_INPUT_LEVEL_FLOOR in whisper-worker.js.
const MIN_INPUT_LEVEL = 1
// How long to wait for a worker to report its exit after stop() before we
// settle engineState ourselves. Slightly longer than the 500ms terminate grace
// so a healthy worker always wins the race and reports a clean exit.
const STOP_WATCHDOG_MS = 2_500
// Gradual command ramps. 15s is the ceiling the UI offers; a command saved with
// a longer value is clamped rather than rejected so an old config still fires.
const GRADUAL_MAX_MS = 15_000
const GRADUAL_MIN_MS = 100
// ~30 Hz is smooth to the eye and cheap on the OSC path (a 15s ramp is ~450
// datagrams, which is nothing next to normal avatar parameter traffic).
const GRADUAL_TICK_MS = 33

// Spoken number words. Whisper transcribes "five" as a word, not a digit, so
// value extraction has to understand both forms.
const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90
}
const SCALE_WORDS: Record<string, number> = { hundred: 100, thousand: 1000 }

/**
 * Parse a run of spoken number words ("twenty five" → 25, "one hundred" → 100).
 * Returns the last complete run so "set it to five" does not get confused by an
 * earlier stray word.
 */
function parseNumberWords(tokens: string[]): { number: number, raw: string } | null {
  let total = 0
  let current = 0
  let matched: string[] = []
  let best: { number: number, raw: string } | null = null
  const flush = () => {
    if (!matched.length) return
    total += current
    best = { number: total, raw: matched.join(' ') }
    total = 0
    current = 0
    matched = []
  }
  for (const token of tokens) {
    if (token in NUMBER_WORDS) {
      current += NUMBER_WORDS[token]
      matched.push(token)
    } else if (token in SCALE_WORDS) {
      current = (current || 1) * SCALE_WORDS[token]
      matched.push(token)
    } else {
      flush()
    }
  }
  flush()
  return best
}

/**
 * Pull a number out of an utterance, ignoring the trigger phrase itself so a
 * phrase like "set scale to two" does not match its own "two".
 *
 * Order of precedence:
 *   1. A user-defined spoken key (the phrase comes first, then the key).
 *   2. A digit in the remainder.
 *   3. Spoken number words.
 */
function extractSpokenValue(
  text: string,
  phrase: string,
  spokenValues?: Array<{ key: string, value: number }>
): { number: number, raw: string } | null {
  const lower = text.toLowerCase()
  const phraseLower = phrase.toLowerCase()
  const idx = phraseLower ? lower.indexOf(phraseLower) : -1
  const remainder = idx >= 0
    ? `${lower.slice(0, idx)} ${lower.slice(idx + phraseLower.length)}`
    : lower
  // User keys win: they are explicit, so "big" must beat any stray number word.
  if (Array.isArray(spokenValues) && spokenValues.length) {
    const sorted = [...spokenValues]
      .filter(entry => entry && typeof entry.key === 'string' && entry.key.trim() && Number.isFinite(entry.value))
      .sort((a, b) => b.key.trim().length - a.key.trim().length)
    for (const entry of sorted) {
      const key = entry.key.trim().toLowerCase()
      const pattern = new RegExp(`(?:^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`)
      if (pattern.test(remainder)) {
        return { number: entry.value, raw: entry.key.trim() }
      }
    }
  }
  const digitMatch = remainder.match(/-?\d+(?:\.\d+)?/)
  if (digitMatch) {
    const value = Number(digitMatch[0])
    if (Number.isFinite(value)) return { number: value, raw: digitMatch[0] }
  }
  const tokens = remainder.split(/[^a-z]+/).filter(Boolean)
  return parseNumberWords(tokens)
}

/**
 * Merge the global spoken keys with any legacy per-command keys. Global keys
 * win on a duplicate key so the shared list is the single source of truth.
 */
function resolveSpokenValues(
  globalValues: Array<{ key: string, value: number }> | undefined,
  commandValues: Array<{ key: string, value: number }> | undefined
): Array<{ key: string, value: number }> {
  const merged = new Map<string, { key: string, value: number }>()
  for (const entry of Array.isArray(commandValues) ? commandValues : []) {
    if (!entry || typeof entry.key !== 'string' || !entry.key.trim() || !Number.isFinite(entry.value)) continue
    merged.set(entry.key.trim().toLowerCase(), { key: entry.key.trim(), value: entry.value })
  }
  for (const entry of Array.isArray(globalValues) ? globalValues : []) {
    if (!entry || typeof entry.key !== 'string' || !entry.key.trim() || !Number.isFinite(entry.value)) continue
    merged.set(entry.key.trim().toLowerCase(), { key: entry.key.trim(), value: entry.value })
  }
  return Array.from(merged.values())
}

// ── Worker resolution ─────────────────────────────────────────────

// A path inside `app.asar` (but not `app.asar.unpacked`) exists to
// fs.existsSync via Electron's virtual FS, yet `new Worker()` reads it
// with raw fs and hangs forever. Never accept one.
function isAsarVirtualPath(candidate: string): boolean {
  return candidate.includes('.asar') && !candidate.includes('app.asar.unpacked')
}

function resolveWorkerFile(): string | null {
  // The worker is bundled by electron-vite as a separate rollup chunk
  // (`whisper-worker`) and emitted at `out/main/whisper-worker.js`,
  // beside out/main/index.js. The supervisor below is bundled INTO
  // index.js, so __dirname is `out/main` — not a containers/ subdir.
  //
  // Prod (asar-packaged): the worker is extracted to
  // `resources/app.asar.unpacked/out/main/whisper-worker.js` by the
  // `**/out/main/whisper-worker.js` asarUnpack glob. `process.resourcesPath`
  // is Electron's own handle on that resources directory; deriving it
  // from `dirname(app.getAppPath())` and then appending 'resources'
  // again produced `resources/resources/...` and broke every packaged
  // build. Use the API, and keep the dirname form only as a fallback.
  const candidates: string[] = []
  const isPackaged = app.isPackaged

  if (isPackaged) {
    const unpackedRel = ['app.asar.unpacked', 'out', 'main', 'whisper-worker.js']
    candidates.push(path.join(process.resourcesPath, ...unpackedRel))
    candidates.push(path.join(path.dirname(app.getAppPath()), ...unpackedRel))
    // Older layouts (no asar.unpacked) placed the worker beside the .exe.
    candidates.push(path.join(path.dirname(process.execPath), 'whisper-worker.js'))
  } else {
    candidates.push(path.join(__dirname, 'whisper-worker.js'))
    candidates.push(path.join(app.getAppPath(), 'out', 'main', 'whisper-worker.js'))
    // Legacy: emitted beside an unbundled supervisor.
    candidates.push(path.join(__dirname, '..', '..', 'whisper-worker.js'))
  }

  debug.info(`[whisper] resolveWorkerFile: isPackaged=${isPackaged}, appPath=${app.getAppPath()}, resourcesPath=${process.resourcesPath}`)
  for (const candidate of candidates) {
    if (isAsarVirtualPath(candidate)) {
      debug.warn(`[whisper] resolveWorkerFile: reject asar-virtual ${candidate}`)
      continue
    }
    if (fs.existsSync(candidate)) {
      debug.info(`[whisper] resolveWorkerFile: picked ${candidate}`)
      return candidate
    }
    debug.info(`[whisper] resolveWorkerFile: miss ${candidate}`)
  }
  debug.warn(`[whisper] resolveWorkerFile: no worker file found in any candidate`)
  return null
}

// ── Type guards ─────────────────────────────────────────────────────

function isWorkerEvent(value: unknown): value is WorkerEvent {
  if (typeof value !== 'object' || value === null) return false
  const evt = value as { type?: unknown }
  return (
    evt.type === 'ready' ||
    evt.type === 'status' ||
    evt.type === 'level' ||
    evt.type === 'result' ||
    evt.type === 'error'
  )
}

// ── WhisperAddon ───────────────────────────────────────────────────

export class WhisperAddon {
  private worker: Worker | null = null
  private workerFile: string | null = null
  private modelPath: string | null = null
  private oscService: OscServiceLike | null = null
  private engineState: WhisperEngineState = 'stopped'
  private modelState: WhisperModelState = 'missing'
  private lastError: string | null = null
  private currentInputDeviceId: string | null = null
  private currentInputGain = 1.0
  private currentMinInputLevel = 0
  private currentMinUtteranceMs = 350
  private isRunning = false
  private pendingInitResolve: ((ok: boolean) => void) | null = null
  // ── OSC-driven module toggle state ──
  // lastOscState — edge-trigger memory: only act on 0→1 / 1→0
  // transitions, ignore identical repeats (60Hz avatar spam).
  // oscDriven — set true the first time a Whisper/State message flips
  // us; cleared when the user explicitly toggles via UI. Drives the
  // renderer autostart-toggle grey-out and the startup-autostart
  // short-circuit guard in main/index.ts:482.
  // pendingOscStop — when stop() arrives while engineState is
  // 'stopping' (mid-shutdown), defer until that cycle finishes.
  private lastOscState: boolean | null = null
  private oscDriven = false
  private pendingOscStop = false
  // Monotonically incremented on every start(). The 'exit' handler
  // captures the value at the time it was attached; if a NEW worker
  // is started (and bumps this), the OLD worker's exit-handler
  // becomes a no-op. Without this, a stop+start cycle (within the
  // 500ms grace period) makes the OLD worker's late 'exit' event
  // clobber the NEW worker's engineState — UI gets stuck at
  // 'stopping' / 'stopped' even though the new worker is healthy.
  private workerGeneration = 0
  // Generation of the worker that was most recently asked to stop, and a
  // watchdog for that stop. stop() bumps workerGeneration (so the old worker's
  // exit handler treats itself as superseded), which used to mean NOTHING ever
  // moved engineState off 'stopping' when the worker failed to exit. The UI
  // then sat on "Stopping..." forever and the Start button stayed disabled.
  // Tracking the stop target separately lets the watchdog settle the state.
  private stoppingGeneration = -1
  private stopWatchdog: ReturnType<typeof setTimeout> | null = null

  // Public callbacks — the renderer composable subscribes via these
  // (or, more typically, via the IPC channels main/index.ts wires up).
  private onStatusChange: ((status: WhisperStatusEvent) => void) | null = null
  private onResult: ((result: WhisperResultEvent) => void) | null = null
  private onDownloadProgress: ((progress: WhisperDownloadProgress) => void) | null = null
  private onCaptureControl: ((control: WhisperCaptureControl) => void) | null = null
  private onLevel: ((level: number) => void) | null = null
  // Last level we emitted + the wall-clock time we did so. Used for
  // time-based throttling of the level push (a steady level still
  // produces UI updates at ~15 Hz). Value-based throttle (`!==`) made
  // the meter look frozen when the input level was constant.
  private lastEmittedLevel = -1
  private lastEmittedLevelAt = 0

  constructor() {
    const cfg = configManager.getWhisperConfig()
    this.modelPath = cfg.modelPath ?? null
    this.currentInputDeviceId = cfg.inputDeviceId ?? null
    this.currentInputGain = cfg.inputGain ?? 1.0
    this.currentMinInputLevel = cfg.minInputLevel ?? MIN_INPUT_LEVEL
    this.currentMinUtteranceMs = cfg.minUtteranceMs ?? 350
    this.workerFile = resolveWorkerFile()
    // Re-derive modelState from the persisted modelPath so a model
    // downloaded (or custom-applied) in a previous session is not
    // reported as 'missing' on every fresh app start — which made the
    // UI prompt a redownload even though the file was on disk.
    this.refreshModelState()
  }

  // Validate the configured model file on disk and update modelState
  // accordingly. Called from the constructor (persisted path from a
  // previous session) and whenever the model path changes (download
  // completion, custom model apply, clear).
  private refreshModelState(): void {
    if (!this.modelPath) {
      this.modelState = 'missing'
      return
    }
    if (!fs.existsSync(this.modelPath)) {
      this.modelState = 'missing'
      return
    }
    try {
      const stat = fs.statSync(this.modelPath)
      if (stat.size < MODEL_MIN_BYTES) {
        this.modelState = 'invalid'
        return
      }
      const fh = fs.openSync(this.modelPath, 'r')
      try {
        const buf = Buffer.alloc(4)
        fs.readSync(fh, buf, 0, 4, 0)
        const magic = buf.readUInt32LE(0)
        this.modelState = magic === GGML_MAGIC ? 'ready' : 'invalid'
      } finally {
        fs.closeSync(fh)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      debug.warn(`[whisper] refreshModelState: failed to validate ${this.modelPath}: ${message}`)
      this.modelState = 'invalid'
    }
  }

  // ── Callback registration (mirrors old addon's interface) ──

  setStatusChangeCallback(cb: (status: WhisperStatusEvent) => void): void {
    this.onStatusChange = cb
  }
  setResultCallback(cb: (result: WhisperResultEvent) => void): void {
    this.onResult = cb
  }
  setDownloadProgressCallback(cb: (progress: WhisperDownloadProgress) => void): void {
    this.onDownloadProgress = cb
  }
  setCaptureControlCallback(cb: (control: WhisperCaptureControl) => void): void {
    this.onCaptureControl = cb
  }
  setLevelCallback(cb: (level: number) => void): void {
    this.onLevel = cb
  }

  // ── OSC-driven module toggle entry point ──
  //
  // Called by main/index.ts:612 inside the single
  // oscQueryService.on('osc-message', ...) handler, for messages whose
  // address matches a registered OSC_MODULE_BINDING entry.
  //
  // Returns true if the addon recognised the address (regardless of
  // whether a state-change dispatch happened), false if the address
  // is not ours. Used by index.ts to decide whether to skip further
  // downstream consumers (renderer log, WS forward, etc.) — though
  // currently we leave those on for debug visibility.
  handleOscState(address: string, rawValue: unknown): boolean {
    if (address === OSC_ADDRESS_WHISPER_AUTO_START) {
      const bool = this.coerceBool(rawValue)
      if (bool === null) {
        debug.warn(`[whisper] OSC AutoStart ignored — value not coercible: ${JSON.stringify(rawValue)}`)
        return true
      }
      const ok = configManager.updateAppSettings({ whisperAutostart: bool })
      if (ok) {
        // ANY explicit /AutoStart message flips oscDriven on so the
        // renderer autostart toggle greys out — the avatar is now
        // authoritative for that flag, not the UI toggle.
        this.oscDriven = true
        debug.info(`[whisper] OSC AutoStart=${bool}; whisperAutostart persisted, oscDriven=true`)
        // Push a status with the freshly toggled oscDriven so the
        // renderer reflects the grey-out immediately (don't wait for
        // the next start/stop cycle).
        this.pushStatus()
      }
      return true
    }
    if (address === OSC_ADDRESS_WHISPER_STATE) {
      const bool = this.coerceBool(rawValue)
      if (bool === null) {
        debug.warn(`[whisper] OSC State ignored — value not coercible: ${JSON.stringify(rawValue)}`)
        return true
      }
      // Edge-trigger: ignore repeats. Without this guard a VRChat
      // float parameter at 1.0 (continuous) would hammer start() on
      // every packet — 60Hz spam.
      if (this.lastOscState === bool) return true
      this.lastOscState = bool
      // Once OSC has spoken, treat it as the authoritative driver for
      // the rest of this app session. The renderer grey-out + main
      // autostart short-circuit both key off this flag.
      this.oscDriven = true
      if (bool) {
        this.dispatchOscStart()
      } else {
        this.dispatchOscStop()
      }
      // pushStatus will run as a side-effect of start()/stop() but
      // also fire one explicitly to reflect oscDriven immediately.
      this.pushStatus()
      return true
    }
    return false
  }

  // Exposed for the startup-autostart guard in main/index.ts and for
  // renderer tooltip copy. Both check `if (whisperAddon.isOscDriven())`.
  isOscDriven(): boolean {
    return this.oscDriven
  }

  // Reset oscDriven when the user explicitly clicks Start/Stop in
  // the UI (main/index.ts whisper-start/stop handlers call this). The
  // autostart toggle re-enables and the startup-autostart branch
  // stops short-circuiting on next launch.
  clearOscDriven(): void {
    if (!this.oscDriven) return
    this.oscDriven = false
    this.lastOscState = null
    this.pendingOscStop = false
    debug.info('[whisper] oscDriven cleared — UI took back control')
    this.pushStatus()
  }

  // ── OSC type coercion (whitelist; anything else → null = ignore) ──
  //
  // Rationale: VRChat avatar parameters can be sent as bool T/F, int/float
  // numbers, or stringified equivalents. We accept all six shapes for
  // true/false but reject garbage values (`/State=NaN`, `/State="hello"`)
  // with a `null` return so the dispatcher treats it as a no-op rather
  // than flipping state to false by accident.
  private coerceBool(value: unknown): boolean | null {
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') {
      if (Number.isFinite(value)) return value !== 0
      return null
    }
    if (typeof value === 'string') {
      const v = value.trim().toLowerCase()
      if (v === '' || v === '0' || v === 'false' || v === 'off' || v === 'no') return false
      if (v === '1' || v === 'true' || v === 'on' || v === 'yes') return true
      return null
    }
    if (value === null || value === undefined) return false
    return null
  }

  private dispatchOscStart(): void {
    // Already running — idempotent no-op.
    if (this.isEnabled()) {
      debug.info('[whisper] OSC /State=1 ignored — already enabled')
      return
    }
    // Engine is mid-cycle (worker spawn, model load, init, or shutdown).
    // Defer the start: wait for the existing transition to settle, then
    // retry once. The pending-init safety from start()'s own promise
    // resolution handles a second call while the first is in-flight
    // correctly — see start()'s `if (this.isRunning) return true` guard.
    const inFlight = ['preparing', 'loading-model', 'starting'] as const
    if ((inFlight as readonly string[]).includes(this.engineState)) {
      debug.info(`[whisper] OSC /State=1 deferred — engineState=${this.engineState}`)
      // Schedule a single trailing retry once the in-flight transition
      // finishes. We don't await here — keep the OSC handler fast.
      setTimeout(() => {
        // Re-check: another state may have arrived in the meantime.
        if (this.lastOscState !== true) return
        if (this.isEnabled()) return
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        this.start(this.oscService as OscServiceLike)
      }, 250)
      return
    }
    if (this.engineState === 'stopping') {
      // Don't double-stop; defer until current stop completes. The
      // exit handler below handles the 'stopped' transition; we poll.
      debug.info('[whisper] OSC /State=1 deferred — currently stopping')
      setTimeout(() => {
        if (this.lastOscState !== true) return
        if (this.isEnabled()) return
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        this.start(this.oscService as OscServiceLike)
      }, 250)
      return
    }
    // Fire-and-forget. Don't await — keeps the OSC handler synchronous
    // (the EventEmitter dispatch is sync; start()'s promises resolve
    // asynchronously and status pushes ride the existing callback).
    // eslint-disable-next-line @typescript-eslint/no-floating-promises
    this.start(this.oscService as OscServiceLike)
  }

  private dispatchOscStop(): void {
    if (!this.isEnabled() && this.engineState !== 'starting' && this.engineState !== 'preparing' && this.engineState !== 'loading-model') {
      debug.info('[whisper] OSC /State=0 ignored — not enabled')
      return
    }
    if (this.engineState === 'stopping') {
      // Already stopping — flag the desired final state so that if
      // a /State=1 arrives during shutdown we don't accidentally
      // bail out, and if /State=0 arrives again nothing extra fires.
      this.pendingOscStop = true
      debug.info('[whisper] OSC /State=0 already in stopping — flagging pendingOscStop')
      return
    }
    this.stop()
  }

  setOscService(osc: OscServiceLike): void {
    this.oscService = osc
  }

  isEnabled(): boolean {
    return this.isRunning || this.engineState === 'running'
  }

  // ── Preflight: two-tier (cheap + live spawn test) ──
  //
  // Tier 1: cheap `fs.existsSync()` — catches obvious missing-file
  //   cases. Returns false in prod if the worker path resolves into
  //   the asar virtual FS (catches the regression that caused the
  //   "Starting..." hang).
  //
  // Tier 2: actually spawn a throwaway worker, send `{type:'preflight'}`,
  //   wait up to 3s for it to reply, then terminate. This is the
  //   only way to catch asar-path issues where the file exists
  //   virtually inside the asar but `new Worker(asarPath)` silently
  //   fails or hangs.
  preflight(): WhisperPreflightResult {
    // Re-resolve rather than trusting the constructor's snapshot: a
    // failed lookup at startup otherwise sticks for the whole session.
    if (!this.workerFile || !fs.existsSync(this.workerFile)) {
      this.workerFile = resolveWorkerFile()
    }
    if (!this.workerFile) {
      return {
        ok: false,
        bundledLibsOk: false,
        bridgePath: null,
        lastError: app.isPackaged
          ? 'whisper-worker.js is missing from this installation. Reinstall ARC-OSC Client to restore it.'
          : 'whisper-worker.js not found. Run `npm run build` to bundle the worker.'
      }
    }
    const fileExists = fs.existsSync(this.workerFile)
    if (!fileExists) {
      return {
        ok: false,
        bundledLibsOk: false,
        bridgePath: this.workerFile,
        lastError: `Worker file not found on disk: ${this.workerFile}`
      }
    }
    return {
      ok: fileExists,
      bundledLibsOk: fileExists,
      bridgePath: this.workerFile,
      lastError: null
    }
  }

  /**
   * Live preflight — actually spawn a throwaway worker to verify the
   * worker file can be loaded by Node's Worker constructor (which
   * differs from `fs.existsSync` for asar-packaged paths).
   *
   * Returns detailed diagnostics: ok=true if the worker reported back
   * `ready` within the 3s budget.
   *
   * IMPORTANT: if the addon already has a live worker (`isRunning`),
   * we skip the spawn entirely. The binding loaded successfully when
   * that worker spawned (which is what preflight is trying to verify),
   * so a second `new Worker()` load of the same N-API binary is at
   * best redundant and at worst crashes the GPU process via
   * double-`dlopen` of a thread-unsafe native library. This was the
   * cause of the "crashed once I went to the Whisper page" report
   * when autostart-on + page-mount triggered two worker spawns.
   */
  async runLivePreflight(): Promise<WhisperPreflightResult> {
    const cheap = this.preflight()
    if (!cheap.ok || !cheap.bridgePath) return cheap

    if (this.isRunning && this.worker !== null) {
      // Binding already loaded — prove of life is the running worker.
      debug.info(`[preflight] skipping probe — live worker already running`)
      return {
        ok: true,
        bundledLibsOk: true,
        bridgePath: cheap.bridgePath,
        lastError: null
      }
    }

    const workerPath = cheap.bridgePath
    debug.info(`[preflight] spawning probe worker from ${workerPath}`)

    let probe: Worker | null = null
    try {
      probe = new Worker(workerPath)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      debug.error(`[preflight] probe worker failed to spawn: ${message}`)
      return {
        ok: false,
        bundledLibsOk: false,
        bridgePath: workerPath,
        lastError: `Worker failed to spawn (likely asar path issue): ${message}`
      }
    }

    return new Promise<WhisperPreflightResult>((resolve) => {
      let settled = false
      const finishOk = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        try {
          probe?.terminate()
        } catch {
          /* swallow */
        }
        resolve({ ok: true, bundledLibsOk: true, bridgePath: workerPath, lastError: null })
      }
      const finishFail = (lastError: string): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        try {
          probe?.terminate()
        } catch {
          /* swallow */
        }
        resolve({ ok: false, bundledLibsOk: false, bridgePath: workerPath, lastError })
      }

      probe!.on('message', (raw: unknown) => {
        if (isWorkerEvent(raw)) {
          if (raw.type === 'ready' || raw.type === 'status') {
            debug.info(`[preflight] probe worker replied: type=${raw.type}`)
            finishOk()
          }
        }
      })
      probe!.on('error', (err) => {
        debug.error(`[preflight] probe worker error: ${err.message}`)
        finishFail(err.message)
      })
      probe!.on('exit', (code) => {
        if (!settled) {
          // Worker exited before we saw 'ready' or 'status:ready' —
          // most likely the asar path issue or a startup crash.
          finishFail(`Worker exited with code ${code} before reporting ready`)
        }
      })

      // Send the preflight ping so the worker has something to do.
      try {
        probe!.postMessage({ type: 'preflight' })
      } catch (err) {
        finishFail(
          `postMessage failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }

      const timeout = setTimeout(() => {
        finishFail('Worker did not respond within 3s — likely an asar/virtual-FS path issue')
      }, 3_000)
    })
  }

  // ── Lifecycle ──

  async start(oscService: OscServiceLike): Promise<boolean> {
    this.oscService = oscService
    this.lastError = null
    if (this.isRunning) return true

    debug.info('[whisper] start: begin')

    // ── Step 1: validate worker file ──
    if (!this.workerFile || !fs.existsSync(this.workerFile)) {
      this.workerFile = resolveWorkerFile()
    }
    if (!this.workerFile) {
      this.lastError = app.isPackaged
        ? 'whisper-worker.js is missing from this installation. Reinstall ARC-OSC Client to restore it.'
        : 'whisper-worker.js not found. Run `npm run build` to bundle the worker.'
      this.engineState = 'preparing'
      this.pushStatus()
      debug.error(`[whisper] start: failed at preparing — ${this.lastError}`)
      return false
    }

    // ── Step 2: validate model file ──
    const modelPath = this.resolveModelPath()
    if (!modelPath) {
      this.lastError = 'No Whisper model configured. Download one first.'
      this.engineState = 'loading-model'
      this.modelState = 'missing'
      this.pushStatus()
      debug.error(`[whisper] start: failed at loading-model — ${this.lastError}`)
      return false
    }

    // ── Step 3: spawn worker thread ──
    // Bump the generation so any handler bound to a previous worker
    // becomes a no-op when that worker eventually exits (otherwise the
    // old exit-handler fires engineState changes that race with the
    // new worker's lifecycle and can leave the UI stuck).
    this.workerGeneration += 1
    const myGeneration = this.workerGeneration
    // A new worker supersedes any stop still in flight; drop its watchdog so
    // it cannot settle the state of the worker we are about to create.
    this.clearStopWatchdog()
    this.stoppingGeneration = -1
    try {
      // Log which path we're loading so prod asar path issues are
      // immediately obvious in the Electron log.
      debug.info(`[whisper] start: spawning worker from ${this.workerFile} (gen=${myGeneration})`)
      this.worker = new Worker(this.workerFile)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // Common cause in prod: worker file path resolves into the
      // asar virtual FS (`app.asar/...`) which Worker constructor
      // cannot load. The asar-detection in resolveWorkerFile() should
      // prevent this, but if a future packaging change slips past
      // it, this error fires within a synchronous try/catch.
      this.lastError = `Failed to spawn whisper worker: ${message}`
      this.engineState = 'error'
      this.pushStatus()
      debug.error(`[whisper] start: failed at spawn — ${message}`)
      return false
    }

    // Pushed BEFORE wiring handlers so the user sees the state
    // transition the moment the spawn succeeds.
    this.engineState = 'starting'
    this.pushStatus()

    // ── Step 4: wire worker IPC channels ──
    this.worker.on('message', (raw: unknown) => {
      if (isWorkerEvent(raw)) {
        this.handleWorkerEvent(raw)
      } else {
        debug.warn(`[whisper] unknown worker message: ${JSON.stringify(raw).slice(0, 120)}`)
      }
    })
    this.worker.on('error', (err) => {
      debug.error(`[whisper] worker error: ${err.message}`)
      this.lastError = err.message
      this.engineState = 'error'
      this.pushStatus()
    })
    this.worker.on('exit', (code) => {
      // CRITICAL: ignore exit events from a generation that has been
      // superseded. stop() + start() (within the 500ms grace) creates
      // worker #2, which bumps workerGeneration. worker #1's eventual
      // 'exit' would otherwise clobber worker #2's lifecycle events
      // (engineState races, UI stuck on 'starting worker...').
      if (myGeneration !== this.workerGeneration) {
        debug.info(`[whisper] worker gen=${myGeneration} exited after supersession; ignoring`)
        return
      }
      // Capture state BEFORE clearing, so we can disambiguate
      // "worker was running and died" from "worker exited during
      // init before we set isRunning = true" from "user called stop()".
      const wasRunning = this.isRunning
      const wasStarting = this.pendingInitResolve !== null
      // A deliberate stop must never surface as an error, even when it lands
      // mid-init (where pendingInitResolve is still set).
      const deliberateStop = this.stoppingGeneration === myGeneration
      this.isRunning = false
      this.worker = null
      // If this was the worker stop() asked to go, its exit is the
      // confirmation we were waiting for — settle now rather than waiting
      // for the watchdog.
      if (deliberateStop) {
        this.stoppingGeneration = -1
        this.clearStopWatchdog()
      }
      // Any in-flight init promise is now dead — reject it.
      if (this.pendingInitResolve) {
        const r = this.pendingInitResolve
        this.pendingInitResolve = null
        r(false)
      }
      if (deliberateStop) {
        debug.info(`[whisper] worker gen=${myGeneration} exited after a requested stop (code=${code})`)
        this.engineState = 'stopped'
      } else if (wasRunning && code !== 0) {
        debug.error(`[whisper] worker gen=${myGeneration} exited unexpectedly while running (code=${code})`)
        this.engineState = 'error'
        this.lastError = `Worker exited unexpectedly (code=${code})`
      } else if (wasStarting || (wasRunning && code === 0)) {
        // Worker exited cleanly while we were just starting — treat
        // as an error so the user knows init didn't complete.
        debug.error(`[whisper] worker gen=${myGeneration} exited during init/while running (code=${code})`)
        this.engineState = 'error'
        this.lastError = `Worker exited unexpectedly during start (code=${code})`
      } else {
        // Worker hadn't reached `running` yet (still in `starting`). No error.
        debug.info(`[whisper] worker gen=${myGeneration} exited cleanly (code=${code})`)
        this.engineState = 'stopped'
      }
      this.pushStatus()
    })

    // ── Step 5: send init, await 'ready' with 15s timeout ──
    const initOk = await new Promise<boolean>((resolve) => {
      this.pendingInitResolve = resolve
      // Commands are NOT sent to the worker — matching happens in main
      // (see matchCommands) reading live config at fire time, so edits
      // apply without an engine restart.
      this.sendWorker({
        type: 'init',
        modelPath,
        language: 'en'
      })
      // Tightened from 60s → 15s: model load for tiny.en takes ~2-4s
      // on a warm disk; if the worker hasn't reported ready in 15s,
      // it has either hung or never spawned (asar path issue in prod).
      setTimeout(() => {
        if (this.pendingInitResolve === resolve) {
          this.pendingInitResolve = null
          this.lastError =
            'Worker init timed out after 15s. Most likely the worker file path is wrong. ' +
            'Run with --enable-logging to see which candidate path was picked. ' +
            `(picked: ${this.workerFile ?? 'none'})`
          this.engineState = 'error'
          this.pushStatus()
          debug.error(`[whisper] start: timed out after 15s awaiting worker ready`)
          resolve(false)
        }
      }, 15_000)
    })
    if (!initOk) {
      // Worker is still alive (we haven't received exit). Try a
      // best-effort terminate so it doesn't sit there uselessly.
      try {
        this.worker?.terminate()
      } catch {
        /* swallow */
      }
      this.worker = null
      debug.error('[whisper] start: init failed — see lastError')
      return false
    }

    // ── Step 6: configure gate thresholds, mark running ──
    this.sendWorker({
      type: 'configure',
      minInputLevel: this.currentMinInputLevel,
      minUtteranceMs: this.currentMinUtteranceMs,
      maxUtteranceMs: 30_000
    })

    this.modelState = 'ready'
    this.isRunning = true
    this.engineState = 'running'
    this.pushStatus()
    debug.info('[whisper] start: complete, engineState=running')

    // ── Step 7: tell renderer to open the mic + start the AudioWorklet ──
    this.onCaptureControl?.({
      action: 'start',
      deviceId: this.currentInputDeviceId,
      gain: this.currentInputGain
    })
    return true
  }

  stop(): void {
    // Any in-flight gradual ramp must die with the engine even when the engine
    // itself is already stopped — a ramp started moments before the user hit
    // Stop would otherwise keep pushing OSC with nothing left to cancel it.
    this.clearRamps()
    // If we're not even running, no-op. Avoid spurious 'stopping'
    // state pushes when stop() is called redundantly.
    if (!this.isRunning && this.engineState === 'stopped') {
      return
    }
    // Transition to 'stopping' first so the UI can show "Stopping..."
    // while the worker is being asked to exit cleanly.
    this.isRunning = false
    this.engineState = 'stopping'
    this.pushStatus()
    debug.info('[whisper] stop: requested, engineState=stopping')

    // Tell the renderer to stop mic capture immediately so the user
    // doesn't see the level meter continue to animate.
    this.onCaptureControl?.({ action: 'stop' })

    // Snapshot the worker reference. Deliberately do NOT bump the generation:
    // start() already bumps it when the next worker is created, which is what
    // makes a stopped worker's late exit a no-op. Bumping here made the exit
    // handler ignore the very worker stop() asked to kill, so nothing ever
    // moved the state off 'stopping' and the Start button stayed disabled.
    const workerToStop = this.worker
    const stopGen = this.workerGeneration
    this.worker = null

    if (!workerToStop) {
      // No worker alive — we can short-circuit straight to 'stopped'.
      this.clearStopWatchdog()
      this.stoppingGeneration = -1
      this.engineState = 'stopped'
      this.pushStatus()
      return
    }

    // Record which generation is being torn down. The exit handler no longer
    // reports state for a superseded generation (it cannot tell a stop from a
    // stop+start), so this is what tells the watchdog whether the worker we
    // asked to stop has actually gone.
    this.stoppingGeneration = stopGen
    this.armStopWatchdog(stopGen)

    try {
      workerToStop.postMessage({ type: 'shutdown' })
    } catch (err) {
      // Worker may already be in an error state. Fall through to
      // terminate after the grace period.
      debug.warn(`[whisper] stop: shutdown send failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    // Give the worker 500ms to shut down cleanly, then force-terminate it.
    // workerToStop is a captured reference, so terminating it can never touch a
    // worker created by a later start(). Skipped only when a new start() has
    // already superseded this stop and will have its own lifecycle to manage.
    setTimeout(() => {
      if (stopGen !== this.workerGeneration) return // supersession
      try {
        workerToStop.terminate()
      } catch {
        // already gone
      }
    }, 500)
  }

  /**
   * Settle engineState if the worker we asked to stop never reports its exit.
   * A worker that is wedged in inference (or whose terminate() is blocked on a
   * native call) never fires 'exit', and because stop() bumps the generation
   * the exit handler would ignore it anyway. Without this the UI stays on
   * "Stopping..." forever and cannot start again.
   */
  private armStopWatchdog(stopGen: number): void {
    this.clearStopWatchdog()
    this.stopWatchdog = setTimeout(() => {
      this.stopWatchdog = null
      if (this.stoppingGeneration !== stopGen) return
      if (stopGen !== this.workerGeneration) return
      this.stoppingGeneration = -1
      this.isRunning = false
      this.engineState = 'stopped'
      this.pushStatus()
      debug.warn(`[whisper] stop: worker gen=${stopGen} did not exit within the watchdog window — settling to stopped`)
    }, STOP_WATCHDOG_MS)
  }

  private clearStopWatchdog(): void {
    if (this.stopWatchdog) {
      clearTimeout(this.stopWatchdog)
      this.stopWatchdog = null
    }
  }

  // ── Public audio entry point (called from the whisper-audio-chunk
  // IPC handler in main/index.ts) ──

  acceptAudio(chunk: Buffer, sampleRate: number, level: number): void {
    // Forward audio chunks as long as the worker is alive. Don't gate
    // on `isRunning` here — chunks from the renderer's mic start
    // arriving as soon as capture-control fires (which is BEFORE
    // start() finishes awaiting the worker's "ready" event). The worker
    // buffers them through the gate; chunks arriving pre-ready are
    // dropped at the gate boundary (no model loaded yet to infer on).
    if (!this.worker) return
    // Transfer the buffer (zero-copy). Node will move ownership to the
    // worker; we must not touch `chunk` after this call. Note that
// `chunk.buffer` is typed as `ArrayBuffer | SharedArrayBuffer` by
// Node's Buffer definitions, but in practice the renderer-side
// ArrayBuffer always arrives as a plain ArrayBuffer (never a SAB).
// We copy into a fresh ArrayBuffer so the type is unambiguous.
    const ab = new ArrayBuffer(chunk.byteLength)
    new Uint8Array(ab).set(chunk)
    try {
      this.worker.postMessage(
        {
          type: 'waveform',
          chunk: ab,
          sampleRate,
          level
        } satisfies WorkerCommandWaveform,
        [ab]
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      debug.warn(`[whisper] failed to forward audio chunk to worker: ${message}`)
    }
  }

  // ── Status / config ──

  getStatus(): WhisperStatusEvent & {
    enabled: boolean
    bridgePath: string | null
    inputDeviceId: string | null
    inputGain: number
    minInputLevel: number
  } {
    // `engineState` (not `state`) matches the renderer's WhisperStatus
    // type — see pushStatus() for the full rationale.
    return {
      enabled: this.isRunning,
      engineState: this.engineState,
      modelState: this.modelState,
      modelPath: this.modelPath,
      lastError: this.lastError,
      bridgePath: this.workerFile,
      inputDeviceId: this.currentInputDeviceId,
      inputGain: this.currentInputGain,
      minInputLevel: this.currentMinInputLevel,
      oscDriven: this.oscDriven
    }
  }

  getConfig(): WhisperConfig {
    return configManager.getWhisperConfig()
  }

  updateConfig(config: Partial<WhisperConfig>): boolean {
    const ok = configManager.updateWhisperConfig(config)
    if (ok) {
      const cfg = configManager.getWhisperConfig()
      const previousModelPath = this.modelPath
      const previousGain = this.currentInputGain
      const previousMinUtteranceMs = this.currentMinUtteranceMs
      this.modelPath = cfg.modelPath ?? null
      this.currentInputDeviceId = cfg.inputDeviceId ?? null
      this.currentInputGain = cfg.inputGain ?? 1.0
      this.currentMinInputLevel = cfg.minInputLevel ?? MIN_INPUT_LEVEL
      this.currentMinUtteranceMs = cfg.minUtteranceMs ?? 350
      // When the model path changed (custom model applied or cleared),
      // re-validate the file and push the new state immediately.
      // Without this the UI kept showing the stale modelState until a
      // restart, and the applied path was never verified.
      if (previousModelPath !== this.modelPath) {
        this.refreshModelState()
        this.pushStatus()
      }
      // Push the updated gate configuration to the running worker.
      if (this.isRunning) {
        this.sendWorker({
          type: 'configure',
          minInputLevel: this.currentMinInputLevel,
          minUtteranceMs: this.currentMinUtteranceMs,
          maxUtteranceMs: 30_000
        })
        // Live-apply a changed input gain to the running AudioWorklet.
        // The renderer's capture handler treats action 'update' with an
        // explicit gain as a setGain (level events flow over the
        // dedicated onWhisperLevel channel, so no feedback loop).
        if (previousGain !== this.currentInputGain) {
          this.onCaptureControl?.({
            action: 'update',
            gain: this.currentInputGain
          })
        }
      }
    }
    return ok
  }

  setInputDevice(deviceId: string | null): boolean {
    const previousDeviceId = this.currentInputDeviceId
    this.currentInputDeviceId = deviceId
    configManager.updateWhisperConfig({ inputDeviceId: deviceId })

    // If the device actually changed AND the engine is running, tell
    // the renderer to reopen the AudioWorklet's MediaStream on the
    // new device. Without this push the level meter keeps responding
    // to the OLD microphone's input, so the user thinks their new mic
    // pick is broken. We deliberately do NOT bounce engineState — a
    // mic swap is a hot-swap of the audio source, not a restart of
    // the inference engine. The UI stays "running/green" throughout.
    if (this.isRunning && previousDeviceId !== deviceId) {
      debug.info(`[whisper] setInputDevice: ${previousDeviceId ?? 'default'} -> ${deviceId ?? 'default'}; re-opening capture`)
      this.onCaptureControl?.({
        action: 'start',
        deviceId,
        gain: this.currentInputGain
      })
      // Push the new status so the renderer's `<select>` and the
      // device-id-driven UI bits re-render with the fresh value.
      // engineState stays 'running' — this is NOT a state change.
      this.pushStatus()
    }
    return true
  }

  // ── Model download (Node-owned) ──

  async downloadModel(): Promise<{ success: boolean; error?: string; modelPath?: string }> {
    const dest = path.join(app.getPath('userData'), 'whisper-models')
    try {
      await fsp.mkdir(dest, { recursive: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { success: false, error: `Failed to create model dir: ${message}` }
    }
    const modelPath = path.join(dest, MODEL_NAME)
    this.onDownloadProgress?.({ state: 'downloading', percent: 0, downloadedBytes: 0, totalBytes: 0 })
    try {
      await this.downloadFile(MODEL_URL, modelPath, (downloaded, total) => {
        this.onDownloadProgress?.({
          state: 'downloading',
          percent: total ? Math.round((downloaded / total) * 100) : 0,
          downloadedBytes: downloaded,
          totalBytes: total
        })
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.lastError = `Model download failed: ${message}`
      this.onDownloadProgress?.({ state: 'error', message })
      return { success: false, error: message }
    }
    // Validate the file
    try {
      const stat = await fsp.stat(modelPath)
      if (stat.size < MODEL_MIN_BYTES) {
        await fsp.unlink(modelPath).catch(() => {
          /* swallow */
        })
        const msg = `Downloaded model is too small (${stat.size} bytes < ${MODEL_MIN_BYTES} sanity floor). Rejecting.`
        this.lastError = msg
        this.onDownloadProgress?.({ state: 'error', message: msg })
        return { success: false, error: msg }
      }
      const fh = await fsp.open(modelPath, 'r')
      try {
        const buf = Buffer.alloc(4)
        await fh.read(buf, 0, 4, 0)
        const magic = buf.readUInt32LE(0)
        if (magic !== GGML_MAGIC) {
          await fh.close()
          await fsp.unlink(modelPath).catch(() => {
            /* swallow */
          })
          const msg = `Downloaded file is not a valid ggml model (bad magic 0x${magic.toString(16)})`
          this.lastError = msg
          this.onDownloadProgress?.({ state: 'error', message: msg })
          return { success: false, error: msg }
        }
      } finally {
        await fh.close()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.lastError = `Model validation failed: ${message}`
      this.onDownloadProgress?.({ state: 'error', message })
      return { success: false, error: message }
    }
    this.modelState = 'ready'
    this.modelPath = modelPath
    configManager.updateWhisperConfig({ modelPath })
    this.onDownloadProgress?.({ state: 'ready', percent: 100, message: 'Model downloaded and verified' })
    this.pushStatus()
    return { success: true, modelPath }
  }

  private downloadFile(
    url: string,
    dest: string,
    onProgress: (downloaded: number, total: number) => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = (u: string): void => {
        https
          .get(u, (res) => {
            if (
              res.statusCode &&
              res.statusCode >= 300 &&
              res.statusCode < 400 &&
              res.headers.location
            ) {
              request(res.headers.location)
              return
            }
            if (res.statusCode !== 200) {
              reject(new Error(`HTTP ${res.statusCode}`))
              return
            }
            const total = parseInt(res.headers['content-length'] || '0', 10)
            const file = fs.createWriteStream(dest)
            let downloaded = 0
            let lastProgressAt = 0
            res.on('data', (chunk: Buffer) => {
              downloaded += chunk.length
              const now = Date.now()
              if (now - lastProgressAt > 250) {
                lastProgressAt = now
                onProgress(downloaded, total)
              }
            })
            res.pipe(file)
            file.on('finish', () => {
              file.close()
              onProgress(downloaded, total)
              resolve()
            })
            file.on('error', (err) => {
              fs.unlink(dest, () => {
                /* swallow */
              })
              reject(err)
            })
            res.on('error', (err) => {
              fs.unlink(dest, () => {
                /* swallow */
              })
              reject(err)
            })
          })
          .on('error', reject)
      }
      request(url)
    })
  }

  // ── Internal ──

  private sendWorker(cmd: WorkerCommand): void {
    if (!this.worker) {
      debug.warn(`[whisper] cannot send cmd — worker not running: ${cmd.type}`)
      return
    }
    try {
      this.worker.postMessage(cmd)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      debug.warn(`[whisper] failed to write to worker: ${message}`)
    }
  }

  private handleWorkerEvent(evt: WorkerEvent): void {
    switch (evt.type) {
      case 'ready':
        if (this.pendingInitResolve) {
          const r = this.pendingInitResolve
          this.pendingInitResolve = null
          r(true)
        }
        this.modelState = 'ready'
        this.pushStatus()
        break
      case 'status':
        if (evt.state === 'ready') {
          this.modelState = 'ready'
        } else if (evt.state === 'error') {
          this.engineState = 'error'
          this.lastError = evt.message ?? this.lastError
        }
        this.pushStatus()
        break
      case 'level':
        // Dedicated level callback — used to be routed through
        // `onCaptureControl({action:'update', gain: <level>})` which
        // the renderer's whisperCapture.ts listener mistakenly applied
        // as a SETGAIN to the AudioWorklet, causing a feedback loop
        // (loud mic → high level → setGain(high) → clipped samples →
        // higher level → …). The dedicated channel keeps capture-
        // control separate from level reporting.
        // Throttle by TIME (not value) so a steady level still updates
        // the UI meter at ~15 Hz. Value-based throttle (`!==`) made
        // the meter look frozen when the input level was constant.
        const now = Date.now()
        if (now - this.lastEmittedLevelAt >= 65) {
          this.lastEmittedLevelAt = now
          this.lastEmittedLevel = evt.value
          this.onLevel?.(evt.value)
        }
        break
      case 'result':
        this.onResult?.({
          isFinal: true,
          text: evt.text,
          confidence: evt.confidence
        })
        // Command matching lives in MAIN (not the worker) so the worker
        // stays a pure whisper.cpp transcription shim. Matching reads the
        // live config at fire time, so command edits apply immediately
        // without restarting the engine.
        this.matchCommands(evt.text)
        break
      case 'error':
        this.lastError = evt.message
        debug.error(`[whisper] worker: ${this.lastError}`)
        this.pushStatus()
        break
    }
  }

  // ── Command matching + firing (main process) ─────────────────────

  // Match the utterance against enabled commands and fire the first hit.
  // Match order follows config order; forward phrase takes precedence over
  // reverse phrase within a command (same semantics the worker had).
  private matchCommands(text: string): void {
    const commands = configManager.getWhisperConfig().commands
    for (const cmd of commands) {
      if (!cmd || !cmd.enabled) continue
      if (cmd.phrase && WhisperAddon.textMatches(text, cmd.phrase, cmd.matchType)) {
        this.fireCommand(cmd, 'forward', text)
        return
      }
      if (cmd.reversePhrase && WhisperAddon.textMatches(text, cmd.reversePhrase, cmd.matchType)) {
        this.fireCommand(cmd, 'reverse', text)
        return
      }
    }
  }

  private static textMatches(text: string, phrase: string, matchType: 'exact' | 'contains'): boolean {
    if (matchType === 'contains') {
      return text.toLowerCase().indexOf(phrase.toLowerCase()) >= 0
    }
    return text.toLowerCase().trim() === phrase.toLowerCase()
  }

  // Fire a matched command: send each parameter via oscService, then notify
  // the renderer so the transcript shows the command badge.
  // Active gradual ramps, keyed by `${address}\u0000${direction}`. A repeat of
  // the same command replaces its ramp instead of stacking a second one, so
  // saying "lights up" twice does not double the send rate.
  private ramps = new Map<string, ReturnType<typeof setInterval>>()
  // Delayed parameter fires for progressive commands, keyed the same way so a
  // repeat of the command replaces its pending timers instead of stacking.
  private pending = new Map<string, ReturnType<typeof setTimeout>>()

  /** Stop every in-flight gradual ramp and pending timeline fire. */
  private clearRamps(): void {
    for (const timer of this.ramps.values()) clearInterval(timer)
    this.ramps.clear()
    for (const timer of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
  }

  private fireCommand(cmd: WhisperCommand, direction: 'forward' | 'reverse', transcript = ''): void {
    if (!this.oscService) return
    // Value extraction: pull a number out of the utterance once per command so
    // every flagged parameter gets the same value.
    let extracted: number | null = null
    if (cmd.extractValue) {
      const phrase = direction === 'forward' ? cmd.phrase : (cmd.reversePhrase || cmd.phrase)
      const spokenValues = resolveSpokenValues(configManager.getWhisperConfig().spokenValues, cmd.spokenValues)
      const found = extractSpokenValue(transcript, phrase, spokenValues)
      if (found) {
        extracted = found.number
        debug.info(`[whisper] extracted value ${found.number} from "${found.raw}" [cmd: ${cmd.name}]`)
      }
    }
    for (let paramIndex = 0; paramIndex < cmd.parameters.length; paramIndex++) {
      const p = cmd.parameters[paramIndex]
      // Reverse resolution: explicit reverseValue wins; otherwise bool
      // params AUTO-INVERT the forward value (the UI's "Auto (inverted)"
      // option promises this and previously lied — main sent the same
      // value on reverse). Non-bool params fall back to the forward value.
      let value: string | number | boolean = p.value
      if (direction === 'reverse') {
        if (p.reverseValue !== undefined && p.reverseValue !== null) {
          value = p.reverseValue
        } else if (p.type === 'bool' && typeof p.value === 'boolean') {
          value = !p.value
        }
      }
      if (extracted !== null && p.useExtractedValue) {
        value = p.type === 'i' ? Math.round(extracted) : extracted
      }
      // Only a timeline command honours per-parameter offsets. A normal
      // command fires everything at once even if a stale startMs is stored.
      // No hard ceiling: a long timeline is allowed, it just schedules more
      // timers (the UI warns above 30s).
      const startMs = cmd.timeline
        ? Math.max(0, Math.round(p.startMs ?? 0))
        : 0
      if (startMs > 0) {
        const key = `${cmd.id}\u0000${paramIndex}\u0000${direction}`
        const existing = this.pending.get(key)
        if (existing) clearTimeout(existing)
        const timer = setTimeout(() => {
          this.pending.delete(key)
          this.sendParam(cmd, p, direction, value)
        }, startMs)
        this.pending.set(key, timer)
        continue
      }
      this.sendParam(cmd, p, direction, value)
    }
    this.onResult?.({
      isFinal: true,
      text: '',
      confidence: 1.0,
      matchedCommandId: cmd.id,
      matchedCommandName: cmd.name,
      matchedDirection: direction
    })
  }

  /** Send one parameter, ramping it when the param is a gradual numeric. */
  private sendParam(
    cmd: WhisperCommand,
    p: WhisperCommandParam,
    direction: 'forward' | 'reverse',
    value: string | number | boolean
  ): void {
    if (!this.oscService) return
    // Gradual only makes sense for a numeric target. Bool/string params are
    // discrete, so they always fire in one step regardless of the setting.
    const numeric = p.type === 'f' || p.type === 'i'
    if (p.mode === 'gradual' && numeric) {
      const target = typeof value === 'number' ? value : Number(value)
      if (Number.isFinite(target)) {
        // Ramp from the value this direction would otherwise have started
        // at: forward starts from the reverse value, reverse from the
        // forward value. Falling back to 0 keeps a fresh param sane.
        const from = this.resolveRampStart(p, direction, target)
        this.startRamp(p, direction, from, target, p.durationMs)
        return
      }
      debug.warn(`[whisper] gradual command ${cmd.name}: non-numeric target ${JSON.stringify(value)}, sending in one step`)
    }
    debug.info(
      `[whisper] OSC → ${p.address} = ${JSON.stringify(value)} (${direction}) [cmd: ${cmd.name}]`
    )
    // Pass a fully-typed OSC arg list (matches the OscServiceLike
    // interface). The concrete OscService.sendOscArgs sanitizes
    // NaN/Infinity numeric values and maps bool args to T/F tags.
    try {
      this.oscService.sendOscArgs(p.address, [{ type: p.type, value: value as number | string | boolean }])
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      debug.warn(`[whisper] OSC send failed for ${p.address}: ${message}`)
    }
  }

  /**
   * Where a ramp should start from. Forward ramps up from the reverse value and
   * reverse ramps down from the forward value, which is what makes "lights up"
   * / "lights down" behave as a pair without the user configuring a start.
   */
  private resolveRampStart(p: WhisperCommandParam, direction: 'forward' | 'reverse', target: number): number {
    const opposite = direction === 'forward' ? p.reverseValue : p.value
    if (typeof opposite === 'number' && Number.isFinite(opposite)) return opposite
    if (typeof opposite === 'string' && opposite.trim() !== '') {
      const parsed = Number(opposite)
      if (Number.isFinite(parsed)) return parsed
    }
    return 0
  }

  /**
   * Ramp a numeric parameter from `from` to `to` over `durationMs`, emitting a
   * value on every tick so the parameter eases rather than snapping. The final
   * tick always sends the exact target so float rounding cannot leave the
   * parameter a hair short.
   */
  private startRamp(
    p: WhisperCommandParam,
    direction: 'forward' | 'reverse',
    from: number,
    to: number,
    durationMs: number | undefined
  ): void {
    const osc = this.oscService
    if (!osc) return
    const requested = typeof durationMs === 'number' && Number.isFinite(durationMs) ? durationMs : 0
    const duration = Math.min(GRADUAL_MAX_MS, Math.max(GRADUAL_MIN_MS, Math.round(requested)))
    const key = `${p.address}\u0000${direction}`
    // Replace rather than stack: a repeat of the same command restarts its ramp.
    const existing = this.ramps.get(key)
    if (existing) clearInterval(existing)

    // Ints must step through whole numbers or the receiver sees a float type
    // for an int parameter.
    const round = p.type === 'i' ? Math.round : (n: number) => n
    const startedAt = Date.now()
    const step = () => {
      const elapsed = Date.now() - startedAt
      const t = elapsed >= duration ? 1 : elapsed / duration
      const value = round(from + (to - from) * t)
      try {
        osc.sendOscArgs(p.address, [{ type: p.type, value }])
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        debug.warn(`[whisper] gradual OSC send failed for ${p.address}: ${message}`)
      }
      if (t >= 1) {
        const timer = this.ramps.get(key)
        if (timer) clearInterval(timer)
        this.ramps.delete(key)
      }
    }
    // Send the start value immediately so the ramp visibly begins on the tick
    // the command fired rather than one frame later.
    step()
    if (this.ramps.has(key)) return
    this.ramps.set(key, setInterval(step, GRADUAL_TICK_MS))
    debug.info(
      `[whisper] OSC ramp → ${p.address} ${from}→${to} over ${duration}ms (${direction})`
    )
  }

  private pushStatus(): void {
    // `engineState` (not `state`) is the field name the renderer's
    // WhisperStatus type + useWhisper composable expect. Using `state`
    // here caused engineState to silently stay at its default ('stopped')
    // on every push. `enabled: boolean` must also be present — the
    // renderer reads `status.enabled` to drive the Start/Stop button
    // label and the toggle condition.
    this.onStatusChange?.({
      enabled: this.isRunning,
      engineState: this.engineState,
      modelState: this.modelState,
      modelPath: this.modelPath,
      lastError: this.lastError,
      message: this.lastError,
      inputDeviceId: this.currentInputDeviceId,
      inputGain: this.currentInputGain,
      minInputLevel: this.currentMinInputLevel,
      oscDriven: this.oscDriven
    })
  }

  private resolveModelPath(): string | null {
    if (!this.modelPath) return null
    if (!fs.existsSync(this.modelPath)) return null
    return this.modelPath
  }
}

// ── Capture-control payload shape (consumed by whisperCapture.ts) ──

export interface WhisperCaptureControl {
  action: 'start' | 'stop' | 'update' | 'device-list'
  deviceId?: string | null
  gain?: number
  devices?: ReadonlyArray<{ id: string; name: string }>
}

// ── Backwards-compatible top-level exports (kept identical to the
//    previous C#-supervised addon so consumers don't need to change) ──

export function preflightWhisper(): WhisperPreflightResult {
  const addon = new WhisperAddon()
  return addon.preflight()
}

export default WhisperAddon

export const MODEL_LIST = MODEL_LIST_URL
export { WHISPER_SAMPLE_RATE }