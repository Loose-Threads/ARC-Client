// ====
// WhisperPage state factory — sibling script module for WhisperPage.vue.
// Owns all page-local reactive state, computed labels, and handlers so the
// .vue file stays a thin template. Shared cross-page state lives in
// composables/useWhisper.ts; this file only orchestrates it for the page.
// Call createWhisperPageState() once from <script setup>.
// ====
import { computed, onMounted, ref, watch } from 'vue'
import { useWhisper, clampGradualDuration, clampTimelineDuration, clampTimelineOffset, GRADUAL_DEFAULT_MS, TIMELINE_DEFAULT_MS, type WhisperCommand, type WhisperCommandParam, type WhisperPreflightResult } from '../composables/useWhisper'
import { useElectronAPI } from '../composables/useElectronAPI'

export function createWhisperPageState() {
  const api = useElectronAPI()
  const {
    status,
    commands,
    autostart,
    transcript,
    inputLevel,
    gateOpen,
    oscDriven,
    downloadProgress,
    devices,
    lastFired,
    collapsedIds,
    lastSavedAt,
    refresh,
    refreshStatus,
    preflight,
    toggle,
    setAutostart,
    downloadModel,
    setInputDevice,
    updateSettings,
    saveCommands,
    saveCommand,
    fireInput,
    saveAllDirty,
    discardAllDirty,
    toggleCollapse,
    isDirty,
    isSaving,
    clearTranscript
  } = useWhisper()
  const busy = ref(false)
  const preflightResult = ref<WhisperPreflightResult | null>(null)
  const showDiscardConfirm = ref(false)
  const minLevelDraft = ref(1)
  const gainDraft = ref(100)
  const minUtteranceDraft = ref(350)
  const modelDirDraft = ref('')
  const modelDirError = ref('')
  const modelPathDraft = ref('')
  const advancedOpen = ref(false)
  watch(status, (s) => {
    minLevelDraft.value = Math.max(1, s.minInputLevel)
    gainDraft.value = Math.round(s.inputGain * 100)
    minUtteranceDraft.value = s.minUtteranceMs
  }, { immediate: true })
  const anyDirty = computed(() => commands.value.some(c => isDirty(c.id)))
  const dirtyCount = computed(() => commands.value.filter(c => isDirty(c.id)).length)
  const statusClass = computed(() => {
    const s = status.value
    if (s.engineState === 'error') return 'status-error'
    if (s.engineState === 'running') return 'status-connected'
    // preparing / loading-model / starting all show the "busy" indicator
    if (s.engineState === 'preparing' || s.engineState === 'loading-model' || s.engineState === 'starting') {
      return 'status-connecting'
    }
    return 'status-disconnected'
  })
  const isStartingOrPreparing = computed(() => {
    const e = status.value.engineState
    return e === 'preparing' || e === 'loading-model' || e === 'starting'
  })
  const statusText = computed(() => {
    const s = status.value
    if (s.engineState === 'error') return `Error: ${s.lastError || 'Unknown error'}`
    if (s.engineState === 'preparing') return 'Preparing engine...'
    if (s.engineState === 'loading-model') return 'Loading model...'
    if (s.engineState === 'starting') return 'Starting worker...'
    if (s.engineState === 'stopping') return 'Stopping...'
    if (s.engineState === 'running') return `Listening${s.sampleRate ? ` (${s.sampleRate} Hz)` : ''}`
    return 'Stopped'
  })
  const toggleButtonLabel = computed(() => {
    const e = status.value.engineState
    if (e === 'preparing' || e === 'loading-model' || e === 'starting') return 'Starting...'
    if (e === 'stopping') return 'Stopping...'
    return status.value.enabled ? 'Stop Whisper' : 'Start Whisper'
  })
  const modelStateText = computed(() => {
    switch (status.value.modelState) {
      case 'ready': return 'Model ready'
      case 'missing': return 'No model installed'
      case 'invalid': return 'Model file invalid (missing ggml magic or below 50 MB)'
      case 'downloading': return 'Downloading model...'
      case 'extracting': return 'Extracting model...'
      default: return status.value.modelState
    }
  })
  const downloading = computed(() =>
    downloadProgress.value?.state === 'downloading' || downloadProgress.value?.state === 'extracting'
  )
  // The bundled tiny model is only worth offering when there is no usable
  // model on disk. Once a model is ready the download button is noise.
  const canDownloadModel = computed(() => status.value.modelState !== 'ready' && !downloading.value)
  const downloadLabel = computed(() => {
    const progress = downloadProgress.value
    if (!progress) return ''
    if (progress.state === 'extracting') return 'Extracting...'
    if (progress.state === 'downloading') {
      const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
      return progress.totalBytes > 0
        ? `Downloading ${mb(progress.downloadedBytes)} / ${mb(progress.totalBytes)} MB`
        : 'Downloading...'
    }
    if (progress.state === 'error') return `Download failed: ${progress.error || 'unknown error'}`
    return ''
  })
  const hasCommands = computed(() => commands.value.length > 0)
  function isCollapsed(commandId: string): boolean {
    return collapsedIds.value.has(commandId)
  }
  function toggleAdvanced() {
    advancedOpen.value = !advancedOpen.value
  }
  function firedRecently(command: WhisperCommand): 'forward' | 'reverse' | null {
    const fired = lastFired.value
    if (!fired) return null
    // Prefer ID match — duplicate command names must not cross-flash.
    // Fall back to name for payloads that lack an ID.
    if (fired.id) {
      if (fired.id !== command.id) return null
    } else if (fired.name !== command.name) {
      return null
    }
    if (Date.now() - fired.at > 5000) return null
    return fired.direction
  }
  function timeLabel(at: number): string {
    return new Date(at).toLocaleTimeString()
  }
  function newParam(): WhisperCommandParam {
    return { address: '/avatar/parameters/', type: 'f', value: '1', reverseValue: null, startMs: 0, useExtractedValue: false }
  }
  function newCommand(): WhisperCommand {
    return {
      id: crypto.randomUUID(),
      name: `Command ${commands.value.length + 1}`,
      phrase: '',
      reversePhrase: '',
      matchType: 'contains',
      enabled: true,
      extractValue: false,
      spokenValues: [],
      timeline: false,
      durationMs: TIMELINE_DEFAULT_MS,
      parameters: [newParam()]
    }
  }
  async function addCommand() {
    try {
      await saveCommands([...commands.value, newCommand()])
    } catch (err) {
      console.error('Failed to add command', err)
    }
  }
  async function removeCommand(command: WhisperCommand) {
    try {
      await saveCommands(commands.value.filter(c => c.id !== command.id))
    } catch (err) {
      console.error('Failed to remove command', err)
    }
  }
  async function addParam(command: WhisperCommand) {
    command.parameters.push(newParam())
    try {
      await saveCommand(command.id)
    } catch (err) {
      console.error('Failed to add parameter', err)
    }
  }
  async function removeParam(command: WhisperCommand, paramIndex: number) {
    if (paramIndex < 0 || paramIndex >= command.parameters.length) return
    command.parameters.splice(paramIndex, 1)
    try {
      await saveCommand(command.id)
    } catch (err) {
      console.error('Failed to remove parameter', err)
    }
  }
  function setParamStart(commandId: string, paramIndex: number, ms: number) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    param.startMs = clampTimelineOffset(ms)
    fireInput(commandId)
  }
  function setParamUseExtracted(commandId: string, paramIndex: number, checked: boolean) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    param.useExtractedValue = checked
    fireInput(commandId)
  }
  function setCommandExtractValue(commandId: string, checked: boolean) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    command.extractValue = checked
    fireInput(commandId)
  }
  function setCommandDuration(commandId: string, ms: number) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    command.durationMs = clampTimelineDuration(ms)
    fireInput(commandId)
  }
  function addSpokenValue(commandId: string) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    if (!Array.isArray(command.spokenValues)) command.spokenValues = []
    command.spokenValues.push({ key: '', value: 0 })
    fireInput(commandId)
  }
  function setSpokenValueKey(commandId: string, index: number, key: string) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const entry = command.spokenValues?.[index]
    if (!entry) return
    entry.key = key
    fireInput(commandId)
  }
  function setSpokenValueNumber(commandId: string, index: number, value: number) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const entry = command.spokenValues?.[index]
    if (!entry) return
    entry.value = Number.isFinite(value) ? value : 0
    fireInput(commandId)
  }
  function removeSpokenValue(commandId: string, index: number) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command || !Array.isArray(command.spokenValues)) return
    command.spokenValues.splice(index, 1)
    fireInput(commandId)
  }
  function setReverseBool(commandId: string, paramIndex: number, raw: string) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    if (raw === '') param.reverseValue = null
    else if (raw === 'true') param.reverseValue = true
    else if (raw === 'false') param.reverseValue = false
    else param.reverseValue = undefined
    fireInput(commandId)
  }
  function onBoolValueChange(commandId: string, paramIndex: number, value: boolean) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    param.value = value
    fireInput(commandId)
  }
  function onParamTypeChange(commandId: string, paramIndex: number, newType: WhisperCommandParam['type']) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    param.type = newType
    if (newType === 'bool') {
      if (typeof param.value !== 'boolean') param.value = false
      if (param.reverseValue !== null && param.reverseValue !== undefined && typeof param.reverseValue !== 'boolean') {
        param.reverseValue = null
      }
    } else if (typeof param.value === 'boolean') {
      param.value = newType === 's' ? '' : 0
    }
    fireInput(commandId)
  }
  function reverseBoolDisplay(param: WhisperCommandParam): string {
    if (param.type !== 'bool') return ''
    if (param.reverseValue === undefined || param.reverseValue === null) return ''
    return param.reverseValue ? 'true' : 'false'
  }
  // Gradual ramps: the durations the UI offers. 15s is the documented ceiling
  // and clampGradualDuration enforces it, so the list cannot drift past it.
  const GRADUAL_DURATION_OPTIONS = [500, 1000, 2000, 3000, 4000, 5000, 8000, 10000, 15000]
  // Timeline lengths for progressive commands. 30s is the ceiling main clamps to.
  const TIMELINE_DURATION_OPTIONS = [2000, 5000, 10000, 15000, 20000, 30000]
  function formatDuration(ms: number): string {
    if (ms % 1000 === 0) return `${ms / 1000}s`
    return `${(ms / 1000).toFixed(1)}s`
  }
  /** Position of a parameter's fire point as a percentage of the command timeline. */
  function timelinePercent(command: WhisperCommand, param: WhisperCommandParam): number {
    const total = clampTimelineDuration(command.durationMs)
    if (total <= 0) return 0
    const offset = clampTimelineOffset(param.startMs)
    return Math.min(100, Math.max(0, (offset / total) * 100))
  }
  /** Width of a gradual ramp bar as a percentage of the command timeline. */
  function rampPercent(command: WhisperCommand, param: WhisperCommandParam): number {
    const total = clampTimelineDuration(command.durationMs)
    if (total <= 0) return 0
    const ramp = clampGradualDuration(param.durationMs)
    return Math.min(100, Math.max(0, (ramp / total) * 100))
  }
  function isTimeline(command: WhisperCommand): boolean {
    return command.timeline === true
  }
  /** Ruler tick positions (percent) for the dope sheet. */
  function timelineTicks(command: WhisperCommand): number[] {
    const total = clampTimelineDuration(command.durationMs)
    const step = total <= 5000 ? 1000 : total <= 15000 ? 2000 : 5000
    const ticks: number[] = []
    for (let ms = 0; ms <= total; ms += step) {
      ticks.push(total > 0 ? (ms / total) * 100 : 0)
    }
    return ticks
  }
  function setCommandTimeline(commandId: string, enabled: boolean) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    command.timeline = enabled
    if (enabled && command.durationMs === undefined) {
      command.durationMs = TIMELINE_DEFAULT_MS
    }
    fireInput(commandId)
  }
  function setParamMode(commandId: string, paramIndex: number, mode: 'normal' | 'gradual') {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    param.mode = mode
    // Seed a duration the first time gradual is picked so the Time dropdown
    // is never blank.
    if (mode === 'gradual' && param.durationMs === undefined) {
      param.durationMs = GRADUAL_DEFAULT_MS
    }
    fireInput(commandId)
  }
  function setParamDuration(commandId: string, paramIndex: number, ms: number) {
    const command = commands.value.find(c => c.id === commandId)
    if (!command) return
    const param = command.parameters[paramIndex]
    if (!param) return
    param.durationMs = clampGradualDuration(ms)
    fireInput(commandId)
  }
  async function discardDirty() {
    showDiscardConfirm.value = false
    await discardAllDirty()
  }
  async function saveBlock(commandId: string) {
    await saveCommand(commandId)
  }
  async function saveAllDirtyBlocks() {
    await saveAllDirty()
  }
  async function handleToggle() {
    if (busy.value) return
    busy.value = true
    try {
      await toggle()
    } finally {
      busy.value = false
    }
  }
  async function handleToggleAutostart() {
    // OSC has taken over control of the autostart flag — the UI
    // toggle must no-op until OSC releases it via /Whisper/AutoStart=1
    // (which leaves oscDriven true) or the user starts/stops via
    // the main toggle (which clears oscDriven in main/index.ts).
    if (oscDriven.value) return
    await setAutostart(!autostart.value)
  }
  // Disable the Autostart toggle while an OSC address is driving
  // Whisper. Drives `:disabled` on the toggle slider in the template
  // and a tooltip so the user can see *why* it's greyed.
  const autostartDisabled = computed(() => oscDriven.value === true)
  const autostartDisabledReason = computed(() =>
    oscDriven.value ? 'OSC address /avatar/parameters/ARCOSC/Whisper/AutoStart is currently controlling this. Use the Whisper Start/Stop button to reclaim.' : ''
  )
  async function handleDeviceChange(event: Event) {
    const value = (event.target as HTMLSelectElement).value
    await setInputDevice(value || null)
  }
  async function commitAudioSettings() {
    await updateSettings({
      minInputLevel: Math.max(1, minLevelDraft.value),
      inputGain: gainDraft.value / 100,
      minUtteranceMs: minUtteranceDraft.value
    })
  }
  async function applyModelDir() {
    modelDirError.value = ''
    const file = modelPathDraft.value.trim()
    if (!file) {
      modelDirError.value = 'Enter a path to a .bin model file.'
      return
    }
    const result = await updateSettings({ modelPath: file })
    if (!result?.success) {
      modelDirError.value = result?.error || 'Could not save the model path'
      return
    }
    // The path is saved either way, but an invalid file must not look like a
    // successful apply — the status push already carries the new modelState.
    if (status.value.modelState !== 'ready') {
      modelDirError.value = status.value.modelState === 'missing'
        ? 'No file exists at that path.'
        : 'File is not a valid Whisper ggml model (missing ggml magic or below 50 MB).'
      return
    }
    modelPathDraft.value = ''
  }
  async function clearModelPath() {
    modelDirError.value = ''
    modelPathDraft.value = ''
    await updateSettings({ modelPath: null })
  }
  function openModelList() {
    void api.openExternal(status.value.modelListUrl)
  }
  onMounted(async () => {
    try {
      preflightResult.value = await preflight()
    } catch {
      preflightResult.value = { ok: false, bundledLibsOk: false, dllPath: null, lastError: 'Preflight IPC failed' }
    }
    await refresh()
    void refreshStatus()
  })
  return {
    // composable state
    status,
    commands,
    autostart,
    transcript,
    inputLevel,
    gateOpen,
    downloadProgress,
    devices,
    lastSavedAt,
    refresh,
    refreshStatus,
    downloadModel,
    saveAllDirty,
    saveBlock,
    toggleCollapse,
    isDirty,
    isSaving,
    clearTranscript,
    // page-local state
    busy,
    preflightResult,
    showDiscardConfirm,
    minLevelDraft,
    gainDraft,
    minUtteranceDraft,
    modelDirDraft,
    modelDirError,
    modelPathDraft,
    advancedOpen,
    // computed
    anyDirty,
    dirtyCount,
    statusClass,
    isStartingOrPreparing,
    statusText,
    toggleButtonLabel,
    modelStateText,
    downloading,
    downloadLabel,
    canDownloadModel,
    hasCommands,
    // helpers
    isCollapsed,
    toggleAdvanced,
    firedRecently,
    timeLabel,
    reverseBoolDisplay,
    fireInput,
    GRADUAL_DURATION_OPTIONS,
    TIMELINE_DURATION_OPTIONS,
    clampGradualDuration,
    clampTimelineDuration,
    clampTimelineOffset,
    formatDuration,
    timelinePercent,
    rampPercent,
    isTimeline,
    timelineTicks,
    // handlers
    addCommand,
    removeCommand,
    addParam,
    removeParam,
    setParamStart,
    setParamUseExtracted,
    setCommandExtractValue,
    setCommandDuration,
    setCommandTimeline,
    addSpokenValue,
    setSpokenValueKey,
    setSpokenValueNumber,
    removeSpokenValue,
    setReverseBool,
    onBoolValueChange,
    onParamTypeChange,
    setParamMode,
    setParamDuration,
    discardDirty,
    saveAllDirtyBlocks,
    handleToggle,
    handleToggleAutostart,
    handleDeviceChange,
    commitAudioSettings,
    applyModelDir,
    clearModelPath,
    openModelList
  }
}
