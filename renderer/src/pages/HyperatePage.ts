// ====
// HyperatePage state factory — sibling script module for HyperatePage.vue.
// Owns tracker add/edit UI state, status labels, and heart-rate display
// computed values. Charts come from useHeartRateChart, trackers from
// useHyperate, theme observation from useTheme().
// Call createHyperatePageState() once from <script setup>.
// ====
import { computed, ref, watch } from 'vue'
import { useHyperate, type HyperateTracker } from '../composables/useHyperate'
import { useHeartRateChart } from '../composables/useHeartRateChart'
import { useTheme } from '../composables/useTheme'

export function createHyperatePageState() {
  const {
    status,
    trackers,
    autostart,
    heartRate,
    toggle,
    toggleAutostart,
    addTracker,
    removeTracker,
    setPrimary,
    updateTrackerName
  } = useHyperate()
  const {
    chartData,
    stats,
    isLive,
    selectedRange,
    selectedStep,
    isCustomRange,
    customFromInput,
    customToInput,
    trackerId,
    loading,
    retentionDays,
    timeRange,
    setRange,
    goLive,
    pause,
    setStep,
    activateCustomRange,
    applyCustomRange,
    setNow,
    onPanOffset,
    onZoom,
    setRetention,
    captureRate,
    setCaptureRate,
    STEP_OPTIONS,
    toDatetimeLocal
  } = useHeartRateChart()
  const { isDarkTheme } = useTheme()
  const newDeviceId = ref('')
  const newDeviceName = ref('')
  const editingTrackerId = ref<string | null>(null)
  const editName = ref('')
  const primaryTracker = computed(() => trackers.value.find((tracker) => tracker.isPrimary) ?? null)
  // Chart tracker selection. `trackerId` lives in useHeartRateChart and is the
  // tracker whose history is plotted; it defaults to the primary but the user
  // can point it at any saved tracker. Watching the joined ID list rather than
  // the tracker objects keeps this off the per-heartbeat update path.
  const selectedChartTrackerId = ref<string>('')
  const trackerIdKey = computed(() => trackers.value.map((t) => `${t.deviceId}:${t.isPrimary ? 1 : 0}`).join('|'))
  watch(trackerIdKey, () => {
    const list = trackers.value
    if (list.length === 0) {
      selectedChartTrackerId.value = ''
      trackerId.value = ''
      return
    }
    if (selectedChartTrackerId.value && list.some((t) => t.deviceId === selectedChartTrackerId.value)) {
      return
    }
    const primary = list.find((t) => t.isPrimary)
    selectedChartTrackerId.value = primary?.deviceId ?? list[0].deviceId
  }, { immediate: true })
  watch(selectedChartTrackerId, (id) => {
    if (id && trackerId.value !== id) trackerId.value = id
  }, { immediate: true })
  const statusClass = computed(() => {
    const currentStatus = status.value
    if (!currentStatus.hasApiKey) return 'status-error'
    if (currentStatus.enabled && currentStatus.connected) return 'status-connected'
    if (currentStatus.stopping) return 'status-stopping'
    if (currentStatus.enabled && (currentStatus.reconnecting || currentStatus.lastError)) return 'status-error'
    if (currentStatus.enabled) return 'status-connecting'
    return 'status-disconnected'
  })
  const statusText = computed(() => {
    const currentStatus = status.value
    if (!currentStatus.hasApiKey) return 'No API Key - rebuild with secrets.json'
    if (currentStatus.enabled && currentStatus.connected) return 'Connected and Active'
    if (currentStatus.stopping) return 'Stopping...'
    if (currentStatus.enabled && currentStatus.reconnecting) {
      let message = `Reconnecting (${currentStatus.reconnectAttempts}/${currentStatus.maxReconnectAttempts})...`
      if (currentStatus.lastError) {
        message += ` - ${currentStatus.lastError}`
      }
      return message
    }
    if (currentStatus.enabled && currentStatus.lastError) return `Error: ${currentStatus.lastError}`
    if (currentStatus.enabled) return 'Connecting...'
    return 'Stopped'
  })
  const toggleButtonLabel = computed(() => {
    const currentStatus = status.value
    if (!currentStatus.hasApiKey) return 'Missing API Key'
    if (currentStatus.stopping) return 'Stopping...'
    if (currentStatus.enabled) return 'Stop HypeRate'
    return 'Start HypeRate'
  })
  const toggleButtonDisabled = computed(() => !status.value.hasApiKey || status.value.stopping)
  const currentHeartRate = computed(() => {
    if (status.value.enabled && heartRate.value > 0) return String(heartRate.value)
    if (status.value.enabled && primaryTracker.value && primaryTracker.value.lastHeartRate > 0) {
      return String(primaryTracker.value.lastHeartRate)
    }
    return '--'
  })
  const primaryTrackerLabel = computed(() => {
    if (!primaryTracker.value) return 'No primary tracker set'
    return `Primary: ${primaryTracker.value.name || primaryTracker.value.deviceId}`
  })
  async function handleAddTracker() {
    const deviceId = newDeviceId.value.trim()
    if (!deviceId) {
      return
    }
    await addTracker(deviceId, newDeviceName.value.trim() || undefined)
    newDeviceId.value = ''
    newDeviceName.value = ''
  }
  function openEditModal(tracker: HyperateTracker) {
    editingTrackerId.value = tracker.deviceId
    editName.value = tracker.name || ''
  }
  function closeEditModal() {
    editingTrackerId.value = null
    editName.value = ''
  }
  async function saveEdit() {
    if (!editingTrackerId.value) {
      return
    }
    await updateTrackerName(editingTrackerId.value, editName.value.trim())
    closeEditModal()
  }
  function formatLastUpdate(tracker: HyperateTracker) {
    return tracker.lastUpdate ? new Date(tracker.lastUpdate).toLocaleTimeString() : 'Never'
  }
  // Label for the chart's data source. The select already shows the tracker
  // name, so the hint reports how many samples were actually recorded for the
  // current range — that is what confirms the graph is showing this tracker's
  // data rather than a stale selection.
  const chartTrackerLabel = computed(() => {
    if (!selectedChartTrackerId.value) return 'No tracker selected'
    const count = stats.value.count
    if (count === 0) return 'No recorded data in this range'
    return `${count.toLocaleString()} recorded sample${count === 1 ? '' : 's'} in range`
  })
  return {
    // useHyperate state
    status,
    trackers,
    autostart,
    heartRate,
    toggle,
    toggleAutostart,
    addTracker,
    removeTracker,
    setPrimary,
    // useHeartRateChart state
    chartData,
    stats,
    isLive,
    selectedRange,
    selectedStep,
    isCustomRange,
    customFromInput,
    customToInput,
    loading,
    retentionDays,
    timeRange,
    setRange,
    goLive,
    pause,
    setStep,
    activateCustomRange,
    applyCustomRange,
    setNow,
    onPanOffset,
    onZoom,
    setRetention,
    captureRate,
    setCaptureRate,
    STEP_OPTIONS,
    toDatetimeLocal,
    // theme
    isDarkTheme,
    // page-local state
    newDeviceId,
    newDeviceName,
    editingTrackerId,
    editName,
    // computed
    primaryTracker,
    trackerId,
    selectedChartTrackerId,
    chartTrackerLabel,
    statusClass,
    statusText,
    toggleButtonLabel,
    toggleButtonDisabled,
    currentHeartRate,
    primaryTrackerLabel,
    // handlers
    handleAddTracker,
    openEditModal,
    closeEditModal,
    saveEdit,
    formatLastUpdate
  }
}
