import { ref, computed, onMounted, onUnmounted, onScopeDispose, watch } from 'vue'
import { useElectronAPI } from './useElectronAPI'
export interface HRDataPoint {
  time: number
  value: number
}
export interface HRStats {
  min: number | null
  max: number | null
  avg: number | null
  count: number
  firstAt: number | null
  lastAt: number | null
}
export interface TimeRange {
  fromMs: number
  toMs: number
}
const RANGE_PRESETS: Record<string, TimeRange> = {
  '60s': { fromMs: 60_000, toMs: 0 },
  '1m': { fromMs: 60_000, toMs: 0 },
  '5m': { fromMs: 5 * 60_000, toMs: 0 },
  '10m': { fromMs: 10 * 60_000, toMs: 0 },
  '15m': { fromMs: 15 * 60_000, toMs: 0 },
  '1h': { fromMs: 60 * 60_000, toMs: 0 },
  '6h': { fromMs: 6 * 60 * 60_000, toMs: 0 },
  '24h': { fromMs: 24 * 60 * 60_000, toMs: 0 },
  '7d': { fromMs: 7 * 24 * 60 * 60_000, toMs: 0 },
  '30d': { fromMs: 30 * 24 * 60 * 60_000, toMs: 0 }
}
const STEP_MS: Record<string, number> = {
  'Raw': 0,
  '2s': 2_000,
  '4s': 4_000,
  '6s': 6_000,
  '8s': 8_000,
  '10s': 10_000,
  '20s': 20_000,
  '30s': 30_000
}
const STEP_OPTIONS = ['Auto', 'Raw', '2s', '4s', '6s', '8s', '10s', '20s', '30s']
const AUTO_TARGET_POINTS = 500
const MAX_QUERY_POINTS = 2000
const MIN_RANGE_MS = 5_000
const MAX_RANGE_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_PRESET = '60s'
export function useHeartRateChart() {
  const api = useElectronAPI()
  const chartData = ref<HRDataPoint[]>([])
  const stats = ref<HRStats>({ min: null, max: null, avg: null, count: 0, firstAt: null, lastAt: null })
  const isLive = ref(true)
  const selectedRange = ref('60s')
  const selectedStep = ref('Auto')
  const customFrom = ref<number | null>(null)
  const customTo = ref<number | null>(null)
  const trackerId = ref<string>('')
  const loading = ref(false)
  const retentionDays = ref(-1)
  const captureRate = ref(2000)
  const isCustomRange = ref(false)
  const customFromInput = ref('')
  const customToInput = ref('')
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let fetchDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let fetchSeq = 0
  // Date.now() is not a reactive dependency, so a computed that read it
  // directly would freeze the rolling window at the instant it was first
  // evaluated — every poll would then re-query that same stale slice and the
  // chart would never advance. nowMs is bumped before each read instead.
  const nowMs = ref(Date.now())
  const timeRange = computed<TimeRange>(() => {
    if (customFrom.value !== null && customTo.value !== null) {
      return { fromMs: customFrom.value, toMs: customTo.value }
    }
    const preset = RANGE_PRESETS[selectedRange.value] || RANGE_PRESETS[DEFAULT_PRESET]
    const now = nowMs.value
    return { fromMs: now - preset.fromMs, toMs: preset.toMs === 0 ? now : now + preset.toMs }
  })
  /** Re-read the window against the current clock, advancing a live range.
   *  While paused the clock is left where it stopped, so a preset window
   *  freezes instead of quietly sliding on. */
  function currentRange(): TimeRange {
    if (isLive.value) nowMs.value = Date.now()
    return timeRange.value
  }
  function computeMaxPoints(range: TimeRange): number | undefined {
    if (selectedStep.value === 'Auto') {
      const rangeMs = range.toMs - range.fromMs
      return Math.min(AUTO_TARGET_POINTS, Math.max(30, Math.ceil(rangeMs / 2000)))
    }
    if (selectedStep.value === 'Raw') return undefined
    const stepMs = STEP_MS[selectedStep.value]
    const rangeMs = range.toMs - range.fromMs
    return Math.min(MAX_QUERY_POINTS, Math.max(1, Math.ceil(rangeMs / stepMs)))
  }
  async function fetchDataImmediate() {
    if (!trackerId.value) return
    const range = currentRange()
    const seq = ++fetchSeq
    loading.value = true
    try {
      const maxPoints = computeMaxPoints(range)
      const result = await api.hyperateGetHistory(trackerId.value, range.fromMs, range.toMs, maxPoints)
      if (seq !== fetchSeq) return
      chartData.value = result?.readings ?? []
      const st = await api.hyperateGetStats(trackerId.value, range.fromMs, range.toMs)
      if (seq !== fetchSeq) return
      stats.value = st ?? stats.value
    } catch {}
    if (seq === fetchSeq) loading.value = false
  }
  function fetchData() {
    if (fetchDebounceTimer) clearTimeout(fetchDebounceTimer)
    fetchDebounceTimer = setTimeout(fetchDataImmediate, 150)
  }
  function fetchDataNow() {
    if (fetchDebounceTimer) { clearTimeout(fetchDebounceTimer); fetchDebounceTimer = null }
    void fetchDataImmediate()
  }
  async function fetchHistoryConfig() {
    try {
      const cfg = await api.hyperateGetHistoryConfig()
      retentionDays.value = cfg?.retentionDays ?? -1
    } catch {}
  }
  async function setRetention(days: number) {
    retentionDays.value = days
    await api.hyperateSetHistoryConfig({ retentionDays: days })
  }
  async function fetchCaptureRate() {
    try {
      const cfg = await api.hyperateGetCaptureRate()
      captureRate.value = cfg?.rateMs ?? 2000
    } catch {}
  }
  async function setCaptureRate(ms: number) {
    captureRate.value = ms
    await api.hyperateSetCaptureRate({ rateMs: ms })
  }
  function toDatetimeLocal(ms: number): string {
    const d = new Date(ms)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  }
  function fromDatetimeLocal(str: string): number {
    return new Date(str).getTime()
  }
  function activateCustomRange() {
    isCustomRange.value = true
    selectedRange.value = ''
    const now = Date.now()
    customFromInput.value = toDatetimeLocal(now - 60 * 60_000)
    customToInput.value = toDatetimeLocal(now)
    if (isLive.value) isLive.value = false
  }
  function applyCustomRange() {
    if (!customFromInput.value || !customToInput.value) return
    const fromMs = fromDatetimeLocal(customFromInput.value)
    const toMs = fromDatetimeLocal(customToInput.value)
    if (isNaN(fromMs) || isNaN(toMs) || fromMs >= toMs) return
    isCustomRange.value = true
    selectedRange.value = ''
    isLive.value = false
    customFrom.value = fromMs
    customTo.value = toMs
    void fetchData()
  }
  function setNow() {
    customToInput.value = toDatetimeLocal(Date.now())
    applyCustomRange()
  }
  function setRange(preset: string) {
    selectedRange.value = preset
    isCustomRange.value = false
    customFrom.value = null
    customTo.value = null
    // Picking a preset is a "keep watching this window" action, not a pause.
    // The old code forced isLive = false here, which is why the Live button
    // flipped back to Paused after every range click.
    isLive.value = true
    fetchDataNow()
  }
  function setCustomRange(fromMs: number, toMs: number) {
    customFrom.value = fromMs
    customTo.value = toMs
    isLive.value = false
    fetchData()
  }
  function goLive() {
    // Resume live at whatever range the user already picked. The old code
    // hard-reset selectedRange to '60s' and selectedStep to 'Auto', so hitting
    // Live silently threw away a 5m/15m/1h selection. Only fall back to the
    // default when no preset is selected (e.g. after a custom range).
    isLive.value = true
    isCustomRange.value = false
    customFrom.value = null
    customTo.value = null
    if (!RANGE_PRESETS[selectedRange.value]) selectedRange.value = DEFAULT_PRESET
    fetchDataNow()
  }
  /**
   * Freeze the window where it is. Without this the only way to stop the clock
   * was to pick a preset, which is why the button read "Live" permanently and
   * appeared to snap the range back to 60s on the way in. The selected preset
   * stays highlighted; only the clock stops.
   *
   * nowMs is deliberately not advanced here: the window freezes at the exact
   * slice the chart is already drawn against, so the line does not jump when
   * the user hits pause.
   */
  function pause() {
    if (!isLive.value) return
    isLive.value = false
  }
  function setStep(step: string) {
    selectedStep.value = step
    fetchDataNow()
  }
  function onPanOffset(offsetMs: number) {
    if (isLive.value) return
    const range = currentRange()
    setCustomRange(range.fromMs + offsetMs, range.toMs + offsetMs)
  }
  /** Size of the live preset window, or null when a custom range is active. */
  function liveWindowMs(): number | null {
    // An explicit custom range (from the Custom picker) has no live window to
    // snap back to — only a window derived from a preset by zoom/pan does.
    if (isCustomRange.value) return null
    const preset = RANGE_PRESETS[selectedRange.value]
    if (!preset) return null
    return preset.fromMs
  }
  function onZoom(factor: number, centerTimeMs: number) {
    const range = currentRange()
    const rangeMs = range.toMs - range.fromMs
    if (rangeMs <= 0) return
    // Zooming out while already live has nowhere to go — the live window is
    // the fully zoomed-out state.
    if (isLive.value && factor > 1) return
    const clampedCenter = Math.max(range.fromMs, Math.min(range.toMs, centerTimeMs))
    let newRangeMs = rangeMs * factor
    if (newRangeMs < MIN_RANGE_MS) newRangeMs = MIN_RANGE_MS
    if (newRangeMs > MAX_RANGE_MS) newRangeMs = MAX_RANGE_MS
    if (newRangeMs === rangeMs) return
    // Zooming out to (or past) the live window snaps back to live.
    const liveMs = liveWindowMs()
    if (factor > 1 && liveMs !== null && newRangeMs >= liveMs) {
      goLive()
      return
    }
    const ratio = (clampedCenter - range.fromMs) / rangeMs
    let newFrom = clampedCenter - newRangeMs * ratio
    let newTo = clampedCenter + newRangeMs * (1 - ratio)
    if (newTo - newFrom < MIN_RANGE_MS) {
      const mid = (newFrom + newTo) / 2
      newFrom = mid - MIN_RANGE_MS / 2
      newTo = mid + MIN_RANGE_MS / 2
    }
    setCustomRange(newFrom, newTo)
  }
  // One timer, not two. The interval depends on isLive: 2s while live,
  // 5s otherwise. Previously both timers ran and each guarded on isLive,
  // so one was always waking up to do nothing.
  const LIVE_INTERVAL_MS = 2000
  const IDLE_INTERVAL_MS = 5000
  function startPolling() {
    stopPolling()
    pollTimer = setInterval(() => {
      void fetchData()
    }, isLive.value ? LIVE_INTERVAL_MS : IDLE_INTERVAL_MS)
  }
  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (fetchDebounceTimer) {
      clearTimeout(fetchDebounceTimer)
      fetchDebounceTimer = null
    }
  }
  // Only the interval changes with isLive. stopPolling() also cancels the
  // pending debounced fetch, so calling it here would swallow the fetch that
  // setCustomRange() just scheduled — the chart would sit on the old window
  // until the next poll tick.
  watch(isLive, () => {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = setInterval(() => {
      void fetchData()
    }, isLive.value ? LIVE_INTERVAL_MS : IDLE_INTERVAL_MS)
  })
  // The graph must follow whichever tracker the user selected — without this
  // the chart keeps showing the previous tracker's history after a switch.
  watch(trackerId, (next, prev) => {
    if (next === prev) return
    chartData.value = []
    stats.value = { min: null, max: null, avg: null, count: 0, firstAt: null, lastAt: null }
    if (next) fetchDataNow()
  })
  onMounted(() => {
    void fetchHistoryConfig()
    void fetchCaptureRate()
    fetchDataNow()
    startPolling()
  })
  onUnmounted(() => {
    stopPolling()
  })
  // onUnmounted only fires inside a component. Registering the same cleanup on
  // the enclosing effect scope means a caller that disposes the scope (a test,
  // or any future non-component use) cannot leave the poll timer running.
  onScopeDispose(stopPolling)
  return {
    chartData,
    stats,
    isLive,
    selectedRange,
    selectedStep,
    isCustomRange,
    customFromInput,
    customToInput,
    customFrom,
    customTo,
    trackerId,
    loading,
    retentionDays,
    timeRange,
    fetchData,
    fetchDataNow,
    setRange,
    setCustomRange,
    activateCustomRange,
    applyCustomRange,
    setNow,
    goLive,
    pause,
    setStep,
    onPanOffset,
    onZoom,
    setRetention,
    captureRate,
    setCaptureRate,
    RANGE_PRESETS,
    STEP_OPTIONS,
    toDatetimeLocal
  }
}
