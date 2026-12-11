<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useHyperate } from '../composables/useHyperate'
import { useHeartRateChart } from '../composables/useHeartRateChart'
import HeartRateChart from './HeartRateChart.vue'

/**
 * Compact heart-rate card for the main dashboard.
 *
 * Shows the current BPM large and a fixed 120-second sparkline. It deliberately
 * does NOT reuse the full HypeRate page's range controls — the dashboard answers
 * "what is my heart rate right now", and the full page exists for everything else.
 *
 * The 120-second window is a fixed literal, not a user setting, because a
 * dashboard card whose window the user can change becomes a second copy of the
 * chart page.
 */
const WINDOW_SECONDS = 120

const { status, heartRate } = useHyperate()
const {
  chartData,
  stats,
  isLive,
  setRange,
  fetchData
} = useHeartRateChart()

const ready = ref(false)

const configured = computed(() => {
  const trackers = status.value?.trackers
  return Array.isArray(trackers) && trackers.length > 0
})

/** Points inside the last 120 seconds, for the sparkline. */
const windowed = computed(() => {
  const cutoff = Date.now() - WINDOW_SECONDS * 1000
  return chartData.value.filter((point) => point.time >= cutoff)
})

const hasData = computed(() => windowed.value.length > 1)

const currentBpm = computed(() => {
  if (heartRate.value > 0) return heartRate.value
  const last = windowed.value[windowed.value.length - 1]
  return last?.value ?? 0
})

const rangeTo = computed(() => Date.now())
const rangeFrom = computed(() => Date.now() - WINDOW_SECONDS * 1000)

async function prime(): Promise<void> {
  if (!configured.value) return
  try {
    // '5m' is the smallest preset that covers the 120-second card window; the
    // sparkline trims to 120s locally so the card stays a fixed window without
    // needing a bespoke preset.
    setRange('5m')
    await fetchData()
  } catch { /* the card degrades to "no data" rather than blocking the page */ }
  ready.value = true
}

let stopTicker: ReturnType<typeof setInterval> | null = null

onMounted(async () => {
  await prime()
  // Keep the sparkline rolling without re-fetching every second — the composable
  // polls on its own schedule; this only advances the visible window.
  stopTicker = setInterval(() => { if (isLive.value) void fetchData() }, 15_000)
})

onUnmounted(() => {
  if (stopTicker) clearInterval(stopTicker)
  stopTicker = null
})

watch(configured, async (isConfigured) => {
  if (isConfigured && !ready.value) await prime()
})
</script>

<template>
  <section class="dashboard-heartrate card">
    <header class="dashboard-heartrate-header">
      <h3>Heart Rate</h3>
      <span v-if="hasData" class="heartrate-state">{{ isLive ? 'Live' : 'Paused' }}</span>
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
          :data="windowed"
          :is-live="isLive"
          :min-bpm="stats.min"
          :max-bpm="stats.max"
          :avg-bpm="stats.avg"
          :range-from="rangeFrom"
          :range-to="rangeTo"
        />
      </div>
      <p v-else class="dashboard-heartrate-empty">
        Waiting for data from the tracker.
      </p>

      <p class="heartrate-window">Last {{ WINDOW_SECONDS }} seconds</p>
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
  background: var(--surface-raised, rgba(255, 255, 255, 0.06));
  opacity: 0.8;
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
  height: 96px;
  min-height: 96px;
}

.heartrate-window {
  margin: 0;
  font-size: 0.66rem;
  opacity: 0.55;
}

.dashboard-heartrate-empty {
  margin: 0.25rem 0;
  font-size: 0.74rem;
  opacity: 0.65;
}
</style>
