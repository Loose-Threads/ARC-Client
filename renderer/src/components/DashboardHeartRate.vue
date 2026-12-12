<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useHyperate } from '../composables/useHyperate'
import { useHeartRateChart } from '../composables/useHeartRateChart'
import HeartRateChart from './HeartRateChart.vue'

/**
 * Compact heart-rate card for the main dashboard.
 *
 * Shows the current BPM large and a chart the user can zoom and pan, the same
 * way the full HypeRate page works. The dashboard is where an owner actually
 * sits, so a chart they cannot inspect was the wrong trade: the card keeps a
 * small default window (5 minutes) but the wheel and drag behave exactly as
 * they do on the full page.
 *
 * The window is driven by the shared `useHeartRateChart` composable rather than
 * a local literal, so zooming here cannot drift from the page's own range
 * handling.
 */
const DEFAULT_PRESET = '5m'

/**
 * Windows offered on the dashboard card.
 *
 * The card is a glanceable summary, so it offers the short windows an owner
 * actually watches during a session. The full HypeRate page keeps the long
 * ranges (6h through 30d) and the custom picker.
 */
const DASHBOARD_PRESETS = ['1m', '5m', '10m', '15m'] as const

const { status, trackers } = useHyperate()
const {
  chartData,
  stats,
  isLive,
  timeRange,
  trackerId,
  selectedRange,
  setRange,
  onZoom,
  onPanOffset,
  goLive,
  pause,
  fetchDataNow
} = useHeartRateChart()

const ready = ref(false)

const configured = computed(() => {
  const list = status.value?.trackers
  return Array.isArray(list) && list.length > 0
})

/** The primary tracker, falling back to the first one configured. */
const primaryTrackerId = computed(() => {
  const list = trackers.value ?? []
  const primary = list.find((t) => t.isPrimary)
  return primary?.deviceId ?? list[0]?.deviceId ?? ''
})

const hasData = computed(() => chartData.value.length > 1)

const currentBpm = computed(() => {
  const last = chartData.value[chartData.value.length - 1]
  return last?.value ?? 0
})

/** Human label for the window currently on screen. */
const windowLabel = computed(() => {
  const spanMs = timeRange.value.toMs - timeRange.value.fromMs
  const minutes = Math.round(spanMs / 60_000)
  if (minutes < 1) return `${Math.max(1, Math.round(spanMs / 1000))}s`
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  return `${hours}h`
})

async function prime(): Promise<void> {
  if (!configured.value) return
  try {
    // Point the shared composable at the primary tracker before the first
    // fetch — without this the card queries an empty tracker id and renders
    // "waiting for data" forever.
    if (primaryTrackerId.value) trackerId.value = primaryTrackerId.value
    setRange(DEFAULT_PRESET)
    fetchDataNow()
  } catch { /* the card degrades to "no data" rather than blocking the page */ }
  ready.value = true
}

onMounted(async () => {
  await prime()
})

watch(configured, async (isConfigured) => {
  if (isConfigured && !ready.value) await prime()
})

watch(primaryTrackerId, (next) => {
  if (next && next !== trackerId.value) trackerId.value = next
})

function toggleLive(): void {
  if (isLive.value) pause()
  else goLive()
}
</script>

<template>
  <section class="dashboard-heartrate card">
    <header class="dashboard-heartrate-header">
      <h3>Heart Rate</h3>
      <button
        v-if="hasData"
        type="button"
        class="heartrate-state"
        :class="{ live: isLive }"
        :title="isLive ? 'Pause the rolling window' : 'Resume the rolling window'"
        @click="toggleLive"
      >{{ isLive ? 'Live' : 'Paused' }}</button>
    </header>

    <p v-if="!configured" class="dashboard-heartrate-empty">
      No HypeRate tracker configured. Add one on the HypeRate page.
    </p>

    <template v-else>
      <div class="heartrate-readout">
        <span class="heartrate-value">{{ currentBpm || '—' }}</span>
        <span class="heartrate-unit">BPM</span>
      </div>

      <div v-if="hasData" class="heartrate-sparkline">
        <HeartRateChart
          :data="chartData"
          :is-live="isLive"
          :min-bpm="stats.min"
          :max-bpm="stats.max"
          :avg-bpm="stats.avg"
          :range-from="timeRange.fromMs"
          :range-to="timeRange.toMs"
          compact
          @pan="onPanOffset"
          @zoom="onZoom"
        />
      </div>
      <p v-else class="dashboard-heartrate-empty">
        Waiting for data from the tracker.
      </p>

      <div class="heartrate-ranges">
        <button
          v-for="preset in DASHBOARD_PRESETS"
          :key="preset"
          type="button"
          class="heartrate-range"
          :class="{ active: selectedRange === preset }"
          @click="setRange(preset)"
        >{{ preset }}</button>
      </div>

      <p class="heartrate-window">
        Last {{ windowLabel }} · scroll to zoom, drag to pan
      </p>
    </template>
  </section>
</template>

<style scoped>
.dashboard-heartrate {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.dashboard-heartrate-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.dashboard-heartrate-header h3 {
  margin: 0;
  font-size: 0.9rem;
}

.heartrate-state {
  font-size: 0.68rem;
  padding: 0.1rem 0.4rem;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--surface-raised, rgba(255, 255, 255, 0.06));
  color: inherit;
  opacity: 0.8;
  cursor: pointer;
}

.heartrate-state.live {
  border-color: var(--color-success, #4ade80);
  color: var(--color-success, #4ade80);
  opacity: 1;
}

.heartrate-readout {
  display: flex;
  align-items: baseline;
  gap: 0.35rem;
}

.heartrate-value {
  font-size: 2.1rem;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.heartrate-unit {
  font-size: 0.72rem;
  opacity: 0.6;
  letter-spacing: 0.05em;
}

.heartrate-sparkline {
  height: 150px;
  min-height: 150px;
  /* The canvas paints its own background; a border here would draw a second
     box inside the card. */
  border-radius: 6px;
  overflow: hidden;
}

.heartrate-window {
  margin: 0;
  font-size: 0.66rem;
  opacity: 0.55;
}

.heartrate-ranges {
  display: flex;
  gap: 0.25rem;
}

.heartrate-range {
  flex: 1;
  padding: 0.15rem 0;
  font-size: 0.66rem;
  border-radius: 5px;
  border: 1px solid var(--border-subtle, #3a3a4a);
  background: transparent;
  color: inherit;
  opacity: 0.7;
  cursor: pointer;
}

.heartrate-range:hover {
  opacity: 1;
}

.heartrate-range.active {
  border-color: var(--accent, #7c5cff);
  color: var(--accent, #7c5cff);
  opacity: 1;
}

.dashboard-heartrate-empty {
  margin: 0.25rem 0;
  font-size: 0.74rem;
  opacity: 0.65;
}
</style>
