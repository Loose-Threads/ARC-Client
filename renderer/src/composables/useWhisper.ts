import { ref, computed, onUnmounted } from 'vue'
import { useElectronAPI } from './useElectronAPI'
import { onWhisperLevel, listInputDevices } from '../services/whisperCapture'

export interface WhisperCommandParam {
  address: string
  type: 'f' | 'i' | 'bool' | 's'
  value: string | number | boolean
  reverseValue?: string | number | boolean | null
  // 'normal' fires in one step; 'gradual' ramps a numeric parameter over
  // durationMs so a light or blend shape eases instead of snapping.
  mode?: 'normal' | 'gradual'
  durationMs?: number
  // Offset into the command timeline (ms) before this parameter fires.
  startMs?: number
  // Take the value extracted from the transcript instead of the configured one.
  useExtractedValue?: boolean
}

export interface WhisperSpokenValue {
  // What the user says after the phrase, e.g. "big" or "five".
  key: string
  // The number to send when that key is heard.
  value: number
}

export interface WhisperCommand {
  id: string
  name: string
  phrase: string
  reversePhrase?: string
  matchType: 'exact' | 'contains'
  enabled: boolean
  // Capture a number from the utterance for parameters flagged useExtractedValue.
  extractValue?: boolean
  // User-defined spoken keys. The phrase comes first, then the spoken value.
  spokenValues?: WhisperSpokenValue[]
  // When true the command is timeline-based: parameters fire at their own
  // startMs within durationMs. When false every parameter fires immediately.
  timeline?: boolean
  // Total timeline length (ms) for a timeline command.
  durationMs?: number
  parameters: WhisperCommandParam[]
}

export interface WhisperPreflightResult {
  ok: boolean
  bundledLibsOk: boolean
  dllPath: string | null
  lastError: string | null
}

export interface WhisperStatus {
  enabled: boolean
  // Mirrors main/containers/whisper/whisper.ts's WhisperEngineState
  // union, including the new 'preparing' / 'starting' / 'stopping'
  // phases. The renderer treats 'preparing' / 'loading-model' / 'starting'
  // all as "not yet listening" (button disabled, label "Starting...").
  engineState:
    | 'stopped'
    | 'preparing'
    | 'loading-model'
    | 'starting'
    | 'running'
    | 'stopping'
    | 'error'
  modelState: 'missing' | 'invalid' | 'downloading' | 'extracting' | 'ready'
  modelPath: string | null
  modelListUrl: string
  sampleRate: number | null
  inputDeviceId: string | null
  minInputLevel: number
  inputGain: number
  minUtteranceMs: number
  bundledLibsOk?: boolean
  nativeLibraryLoaded?: boolean
  lastError: string | null
  // True when an inbound OSC message at ARCOSC/Whisper/State or
  // /Whisper/AutoStart was the last thing to flip Whisper's enabled
  // state or autostart flag. Surfaced so the Autostart toggle can
  // grey out + show a tooltip explaining it's under OSC control.
  oscDriven?: boolean
}

export interface WhisperTranscriptEntry {
  text: string
  confidence: number
  at: number
  matchedCommandName?: string
  matchedDirection?: 'forward' | 'reverse'
  droppedByConfidence?: boolean
}

export interface WhisperDownloadProgress {
  state: 'downloading' | 'extracting' | 'done' | 'error'
  percent: number
  downloadedBytes: number
  totalBytes: number
  error?: string
}

export interface WhisperInputDevice {
  deviceId: string
  label: string
}

const MAX_TRANSCRIPT_ENTRIES = 50
const COLLAPSE_STORAGE_KEY = 'whisper.collapsedIds'
const COLLAPSE_INITIALIZED_KEY = 'whisper.collapseInitialized'

const defaultStatus: WhisperStatus = {
  enabled: false,
  engineState: 'stopped',
  modelState: 'missing',
  modelPath: null,
  modelListUrl: 'https://huggingface.co/ggerganov/whisper.cpp/tree/main',
  sampleRate: null,
  inputDeviceId: null,
  minInputLevel: 1,
  inputGain: 1,
  minUtteranceMs: 350,
  bundledLibsOk: true,
  nativeLibraryLoaded: true,
  lastError: null,
  oscDriven: false
}

// Module-level singleton state so IPC listeners register exactly once and
// transcript/status survive page navigation
const status = ref<WhisperStatus>({ ...defaultStatus })
const commands = ref<WhisperCommand[]>([])
// Global spoken keys shared by every command. The phrase comes first, then
// the key, so "set my scale big" maps "big" to whatever number is configured.
const spokenValues = ref<WhisperSpokenValue[]>([])
const autostart = ref(false)
// Whisper has no per-chunk partial results — emit a single placeholder string
// the UI can show while the engine is "listening for an utterance"
const utteranceHint = ref('')
const transcript = ref<WhisperTranscriptEntry[]>([])
const inputLevel = ref(0)
const downloadProgress = ref<WhisperDownloadProgress | null>(null)
const devices = ref<WhisperInputDevice[]>([])
const lastFired = ref<{ id: string; name: string; direction: 'forward' | 'reverse'; at: number } | null>(null)
const collapsedIds = ref<Set<string>>(new Set())
const lastSavedAt = ref<number>(0)
const dirtyCommandIds = ref<Set<string>>(new Set())
const savingCommandIds = ref<Set<string>>(new Set())

function safeReadStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function safeWriteStorage(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* ignore */ }
}
function loadCollapsedIds(): Set<string> {
  const raw = safeReadStorage(COLLAPSE_STORAGE_KEY)
  if (!raw) return new Set()
  try {
    const arr = JSON.parse(raw) as unknown
    if (Array.isArray(arr)) return new Set(arr.filter((v): v is string => typeof v === 'string'))
  } catch { /* ignore */ }
  return new Set()
}
function saveCollapsedIds(): void {
  safeWriteStorage(COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(collapsedIds.value)))
}
function ensureCollapsedOnFirstLoad(list: WhisperCommand[]): void {
  if (safeReadStorage(COLLAPSE_INITIALIZED_KEY)) return
  collapsedIds.value = new Set(list.map(c => c.id))
  saveCollapsedIds()
  safeWriteStorage(COLLAPSE_INITIALIZED_KEY, '1')
}

function registerListeners(): Array<() => void> {
  const api = useElectronAPI()
  // Only mark registered AFTER the bridge is reachable and listeners
  // are actually attached. Previously the flag was set before the
  // onWhisperUpdate call — if useElectronAPI() threw on an early
  // mount, the flag stayed true forever and every whisper-update push
  // from the main process was silently dropped, leaving the UI stuck
  // on whatever status was last pulled. Navigating away/back masked it
  // because WhisperPage's onMounted calls refreshStatus() again.
  const unsubscribers: Array<() => void> = []
  unsubscribers.push(api.onWhisperUpdate((data: any) => {
    if (data.type === 'status') {
      const { type: _type, ...rest } = data
      status.value = { ...defaultStatus, ...rest }
    } else if (data.type === 'result') {
      if (data.isFinal) {
        transcript.value = [
          {
            text: data.text,
            confidence: data.confidence ?? 0,
            at: Date.now(),
            matchedCommandName: data.matchedCommandName,
            matchedDirection: data.matchedDirection,
            droppedByConfidence: data.droppedByConfidence
          },
          ...transcript.value
        ].slice(0, MAX_TRANSCRIPT_ENTRIES)
        if (data.matchedCommandName) {
          // Keyed by command ID (not name) so two commands that share a
          // name don't both flash when only one fired. Falls back to name
          // matching for old push payloads that lack matchedCommandId.
          lastFired.value = {
            id: typeof data.matchedCommandId === 'string' ? data.matchedCommandId : '',
            name: data.matchedCommandName,
            direction: data.matchedDirection,
            at: Date.now()
          }
        }
      }
    } else if (data.type === 'download-progress') {
      downloadProgress.value = {
        state: data.state,
        percent: data.percent ?? 0,
        downloadedBytes: data.downloadedBytes ?? 0,
        totalBytes: data.totalBytes ?? 0,
        error: data.error
      }
      // Main process emits state:'ready' on successful download; the
      // renderer's downloadProgress type only declared 'done'. Accept
      // both so the bar auto-clears.
      if (data.state === 'done' || data.state === 'ready') {
        void refreshStatus()
        setTimeout(() => {
          if (downloadProgress.value?.state === data.state) downloadProgress.value = null
        }, 1500)
      }
    }
  }))
  unsubscribers.push(onWhisperLevel((level: number) => {
    inputLevel.value = level
  }))
  return unsubscribers
}

async function refreshStatus() {
  const api = useElectronAPI()
  const s = await api.whisperGetStatus()
  if (s) {
    status.value = { ...defaultStatus, ...s }
  }
}

async function refreshConfig() {
  const api = useElectronAPI()
  const config = await api.whisperGetConfig()
  if (config) {
    commands.value = config.commands || []
    spokenValues.value = normalizeSpokenValues((config as any).spokenValues)
    dirtyCommandIds.value = new Set()
    ensureCollapsedOnFirstLoad(commands.value)
  }
}

async function refreshAutostart() {
  const api = useElectronAPI()
  const result = await api.whisperGetAutostart()
  autostart.value = !!(result && result.enabled)
}

async function refreshDevices() {
  try {
    devices.value = await listInputDevices()
  } catch {
    devices.value = []
  }
}

// Mirrors GRADUAL_MAX_MS in main/containers/whisper/whisper.ts. Kept as a
// literal rather than shared because the renderer must not import main-process
// modules (it would pull node:worker_threads into the browser bundle).
export const GRADUAL_MAX_MS = 15_000
export const GRADUAL_MIN_MS = 100
export const GRADUAL_DEFAULT_MS = 2_000
// Soft ceiling for a timeline command. The UI warns above this but does not
// block it — a long timeline is allowed, it just schedules more timers.
export const TIMELINE_WARN_MS = 30_000
export const TIMELINE_DEFAULT_MS = 10_000

/** Clamp a ramp length into the range the UI offers and the addon accepts. */
export function clampGradualDuration(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return GRADUAL_DEFAULT_MS
  return Math.min(GRADUAL_MAX_MS, Math.max(GRADUAL_MIN_MS, Math.round(raw)))
}

/** Normalise a timeline length. No hard ceiling — only a non-negative integer. */
export function clampTimelineDuration(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return TIMELINE_DEFAULT_MS
  return Math.max(0, Math.round(raw))
}

/** Normalise a parameter's offset within the command timeline. */
export function clampTimelineOffset(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
  return Math.max(0, Math.round(raw))
}

/** Drop blank keys and non-numeric values so a half-typed row never persists. */
export function normalizeSpokenValues(raw: unknown): WhisperSpokenValue[] {
  if (!Array.isArray(raw)) return []
  const out: WhisperSpokenValue[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const key = typeof (entry as any).key === 'string' ? (entry as any).key.trim() : ''
    const value = Number((entry as any).value)
    if (!key || !Number.isFinite(value)) continue
    out.push({ key, value })
  }
  return out
}

function coerceValue(raw: string | number | boolean | null | undefined, type: WhisperCommandParam['type']): string | number | boolean | undefined {  if (raw === undefined || raw === null || raw === '') return undefined
  if (type === 'f') {
    const parsed = parseFloat(String(raw))
    return Number.isNaN(parsed) ? undefined : parsed
  }
  if (type === 'i') {
    const parsed = parseInt(String(raw), 10)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  if (type === 'bool') {
    if (typeof raw === 'boolean') return raw
    if (raw === 'true') return true
    if (raw === 'false') return false
    return undefined
  }
  return String(raw)
}

function buildPayload() {
  return {
    spokenValues: normalizeSpokenValues(spokenValues.value),
    commands: JSON.parse(JSON.stringify(commands.value.map(normalizeCommand)))
  }
}

async function persistAll(): Promise<void> {
  const api = useElectronAPI()
  const payload = buildPayload()
  await api.whisperUpdateConfig(payload)
  lastSavedAt.value = Date.now()
}

export function normalizeCommand(command: WhisperCommand): WhisperCommand {  return {
    id: command.id,
    name: command.name.trim(),
    phrase: command.phrase.trim(),
    reversePhrase: command.reversePhrase?.trim() || undefined,
    matchType: command.matchType,
    enabled: !!command.enabled,
    extractValue: !!command.extractValue,
    // Legacy per-command keys are preserved so an old config does not lose
    // them on save; the UI edits the global list instead.
    spokenValues: normalizeSpokenValues(command.spokenValues),
    timeline: !!command.timeline,
    durationMs: clampTimelineDuration(command.durationMs),
    parameters: command.parameters
      .filter(param => param.address.trim())
      .map(param => ({
        address: param.address.trim(),
        type: param.type,
        value: coerceValue(param.value, param.type) ?? (param.type === 'bool' ? false : param.type === 's' ? '' : 0),
        reverseValue: param.type === 'bool'
          ? (param.reverseValue === undefined || param.reverseValue === null || param.reverseValue === '' ? null : coerceValue(param.reverseValue, param.type))
          : coerceValue(param.reverseValue, param.type),
        // Gradual is numeric-only. Bool and string parameters are discrete, so
        // storing 'gradual' on them would be a setting that silently does
        // nothing — normalise them back to 'normal'.
        mode: param.mode === 'gradual' && (param.type === 'f' || param.type === 'i') ? 'gradual' : 'normal',
        durationMs: clampGradualDuration(param.durationMs),
        startMs: clampTimelineOffset(param.startMs),
        useExtractedValue: !!param.useExtractedValue
      }))
  }
}

export function useWhisper() {
  const api = useElectronAPI()
  const unsubscribers = registerListeners()
  onUnmounted(() => {
    for (const unsubscribe of unsubscribers) unsubscribe()
  })
  collapsedIds.value = loadCollapsedIds()

  // Mirrors the worker's 1% floor — a 0 threshold no longer means
  // "always open", so the meter must not report an open gate for it.
  const gateOpen = computed(() =>
    inputLevel.value >= Math.max(1, status.value.minInputLevel)
  )
  // True when ARCOSC/Whisper/State or /Whisper/AutoStart was the
  // last thing to flip Whisper. Drives the Autostart toggle grey-out
  // in WhisperPage (sets aria-disabled + tooltip). Cleared when the
  // user explicitly starts/stops from the UI (main/index.ts calls
  // whisperAddon.clearOscDriven on whisper-start/-stop).
  const oscDriven = computed(() => status.value.oscDriven === true)
  // Hint text the page shows in place of Vosk's live partial. Whisper doesn't
  // emit partials; the UI gets "Listening — utterance will appear when you stop speaking".
  const partial = computed({
    get: () => utteranceHint.value,
    set: (v: string) => { utteranceHint.value = v }
  })

  async function refresh() {
    downloadProgress.value = null
    lastFired.value = null
    await Promise.all([refreshStatus(), refreshConfig(), refreshAutostart(), refreshDevices()])
  }

  async function preflight(): Promise<WhisperPreflightResult> {
    const api = useElectronAPI()
    try {
      const result = await api.whisperPreflight()
      if (!result) {
        return { ok: false, bundledLibsOk: false, dllPath: null, lastError: 'Preflight IPC returned no result' }
      }
      return result as WhisperPreflightResult
    } catch (err) {
      return { ok: false, bundledLibsOk: false, dllPath: null, lastError: (err as Error).message }
    }
  }

  async function toggle(): Promise<{ success: boolean; error?: string }> {
    if (status.value.enabled) {
      const result = await api.whisperStop()
      // Always pull after a state change — the push event is the
      // first-source signal, but a final pull guarantees the UI
      // reflects truth even if the push was dropped (e.g. early mount
      // before listeners were registered).
      await refreshStatus()
      return result ?? { success: false }
    }
    const result = await api.whisperStart()
    await refreshStatus()
    return result ?? { success: false }
  }

  async function setAutostart(enabled: boolean) {
    const result = await api.whisperSetAutostart(enabled)
    if (result?.success) {
      autostart.value = enabled
    }
    return result
  }

  async function downloadModel() {
    downloadProgress.value = { state: 'downloading', percent: 0, downloadedBytes: 0, totalBytes: 0 }
    const result = await api.whisperDownloadModel()
    if (!result?.success) {
      downloadProgress.value = { state: 'error', percent: 0, downloadedBytes: 0, totalBytes: 0, error: result?.error }
    }
    await refreshStatus()
    return result
  }

  async function setInputDevice(deviceId: string | null) {
    const result = await api.whisperSetInputDevice(deviceId)
    await refreshStatus()
    return result
  }

  async function updateSettings(partialConfig: { minInputLevel?: number; inputGain?: number; modelPath?: string | null; minUtteranceMs?: number }) {
    const result = await api.whisperUpdateConfig(partialConfig)
    await refreshStatus()
    return result
  }

  function toggleCollapse(commandId: string) {
    const next = new Set(collapsedIds.value)
    if (next.has(commandId)) next.delete(commandId)
    else next.add(commandId)
    collapsedIds.value = next
    saveCollapsedIds()
  }

  function markDirty(commandId: string): void {
    if (!dirtyCommandIds.value.has(commandId)) {
      dirtyCommandIds.value = new Set([...dirtyCommandIds.value, commandId])
    }
  }

  function markClean(commandId: string): void {
    if (dirtyCommandIds.value.has(commandId)) {
      const next = new Set(dirtyCommandIds.value)
      next.delete(commandId)
      dirtyCommandIds.value = next
    }
  }

  function isDirty(commandId: string): boolean {
    return dirtyCommandIds.value.has(commandId)
  }

  function isSaving(commandId: string): boolean {
    return savingCommandIds.value.has(commandId)
  }

  async function saveCommand(commandId: string): Promise<{ success: boolean; error?: string }> {
    const api = useElectronAPI()
    const target = commands.value.find(c => c.id === commandId)
    if (!target) return { success: false, error: 'Command not found' }
    savingCommandIds.value = new Set([...savingCommandIds.value, commandId])
    try {
      await persistAll()
      markClean(commandId)
      return { success: true }
    } catch (err) {
      return { success: false, error: (err as Error).message }
    } finally {
      const next = new Set(savingCommandIds.value)
      next.delete(commandId)
      savingCommandIds.value = next
    }
  }

  async function saveAllDirty(): Promise<void> {
    const ids = Array.from(dirtyCommandIds.value)
    for (const id of ids) {
      await saveCommand(id)
    }
  }

  async function discardAllDirty(): Promise<void> {
    await refreshConfig()
  }

  function fireInput(commandId: string): void { markDirty(commandId) }

  async function commitCommands(next: WhisperCommand[]) {
    commands.value = next
    try {
      await persistAll()
      dirtyCommandIds.value = new Set()
    } catch (err) {
      await refreshConfig()
      throw err
    }
  }

  function clearTranscript() {
    transcript.value = []
  }

  /** Persist the global spoken-key list without touching command dirty state. */
  async function saveSpokenValues(): Promise<{ success: boolean; error?: string }> {
    try {
      await persistAll()
      return { success: true }
    } catch (err) {
      return { success: false, error: (err as Error).message }
    }
  }

  return {
    status,
    commands,
    spokenValues,
    autostart,
    partial,
    transcript,
    inputLevel,
    gateOpen,
    oscDriven,
    downloadProgress,
    devices,
    lastFired,
    collapsedIds,
    dirtyCommandIds,
    savingCommandIds,
    lastSavedAt,
    refresh,
    refreshStatus,
    refreshConfig,
    refreshDevices,
    preflight,
    toggle,
    setAutostart,
    downloadModel,
    setInputDevice,
    updateSettings,
    saveCommands: commitCommands,
    saveCommand,
    saveAllDirty,
    discardAllDirty,
    toggleCollapse,
    fireInput,
    isDirty,
    isSaving,
    normalizeCommand,
    clearTranscript,
    saveSpokenValues
  }
}