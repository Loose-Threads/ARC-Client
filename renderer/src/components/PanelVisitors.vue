<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useVisitorRoster, formatDuration, type VisitorEntry } from '../composables/useVisitorRoster'

/**
 * Inline visitor list for one panel.
 *
 * This replaced a fixed side panel with three tabs. The side panel was more chrome
 * than the feature warranted, and the tabs hid the live list behind a click. The
 * list now lives where the panel already is, so the owner reads it in place.
 *
 * Ban is deliberately NOT a per-row button. A one-click ban beside every live
 * connection is a footgun; it goes through a picker and a confirm step.
 */
const props = defineProps<{
  panelId: string
  panelName: string
}>()

const {
  visitorsForPanel,
  historyForPanel,
  isNotifyEnabled,
  isPending,
  refresh,
  disconnectVisitor,
  banVisitor,
  setNotify,
  loading
} = useVisitorRoster()

const expanded = ref(false)
const showHistory = ref(false)
const confirmBanCallsign = ref<string | null>(null)
const nowMs = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  ticker = setInterval(() => { nowMs.value = Date.now() }, 1000)
})

onUnmounted(() => {
  if (ticker) clearInterval(ticker)
  ticker = null
})

const live = computed<VisitorEntry[]>(() => visitorsForPanel(props.panelId))
const history = computed<VisitorEntry[]>(() => historyForPanel(props.panelId))
const liveCount = computed(() => live.value.length)
const historyCount = computed(() => history.value.length)
const notifyOn = computed(() => isNotifyEnabled(props.panelId))

/** A live row's duration, ticking locally between server pushes. */
function durationOf(visitor: VisitorEntry): number {
  if (!visitor.active) return visitor.durationSeconds
  return Math.max(0, Math.floor((nowMs.value - visitor.connectedAt) / 1000))
}

async function toggleExpanded(): Promise<void> {
  expanded.value = !expanded.value
  // Fetch on open: the pushed roster is authoritative, but a panel that has been
  // collapsed for a while should not show a stale list on the first paint.
  if (expanded.value) await refresh()
}

function beginBan(callsign: string): void {
  confirmBanCallsign.value = callsign
}

async function confirmBan(): Promise<void> {
  const callsign = confirmBanCallsign.value
  confirmBanCallsign.value = null
  if (!callsign) return
  await banVisitor(callsign)
}

async function onNotifyToggle(event: Event): Promise<void> {
  const checked = (event.target as HTMLInputElement).checked
  await setNotify(props.panelId, checked)
}
</script>

<template>
  <div class="panel-visitors">
    <button
      type="button"
      class="panel-visitors-summary"
      :aria-expanded="expanded"
      @click="toggleExpanded"
    >
      <span class="panel-visitors-chevron" :class="{ open: expanded }">›</span>
      <span class="panel-visitors-label">Visitors</span>
      <span class="panel-visitors-counts">
        <span :class="['count-live', { none: liveCount === 0 }]">{{ liveCount }} connected</span>
        <span class="count-sep">·</span>
        <span class="count-history">{{ historyCount }} in 48h</span>
      </span>
    </button>

    <div v-show="expanded" class="panel-visitors-body">
      <div class="panel-visitors-toolbar">
        <label class="panel-visitors-notify" title="Notify me when someone connects to this panel. You will see their callsign, never who they are.">
          <input type="checkbox" :checked="notifyOn" @change="onNotifyToggle" />
          <span>Notify on connect</span>
          <span class="info-dot" aria-hidden="true">i</span>
        </label>
        <button
          v-if="historyCount > 0"
          type="button"
          class="panel-visitors-history-toggle"
          @click="showHistory = !showHistory"
        >{{ showHistory ? 'Hide history' : 'Show history' }}</button>
      </div>

      <p v-if="loading && liveCount === 0" class="panel-visitors-empty">Loading…</p>
      <p v-else-if="liveCount === 0" class="panel-visitors-empty">Nobody is connected right now.</p>

      <ul v-else class="visitor-rows">
        <li v-for="visitor in live" :key="visitor.callsign" class="visitor-row">
          <div class="visitor-row-main">
            <span class="visitor-callsign">{{ visitor.callsign }}</span>
            <span class="visitor-meta">
              {{ formatDuration(durationOf(visitor)) }} · {{ visitor.interactions }} interaction{{ visitor.interactions === 1 ? '' : 's' }}
            </span>
          </div>
          <div class="visitor-row-actions">
            <button
              type="button"
              class="visitor-btn"
              :disabled="isPending(visitor.callsign)"
              @click="disconnectVisitor(visitor.callsign)"
            >Disconnect</button>
            <button
              type="button"
              class="visitor-btn visitor-btn-danger"
              :disabled="isPending(visitor.callsign)"
              @click="beginBan(visitor.callsign)"
            >Ban…</button>
          </div>
        </li>
      </ul>

      <!-- Ban confirm: two deliberate clicks, and only for a live connection. -->
      <div v-if="confirmBanCallsign" class="visitor-ban-confirm">
        <p>
          Block <strong>{{ confirmBanCallsign }}</strong> from all your panels for 24 hours?
        </p>
        <div class="visitor-ban-actions">
          <button type="button" class="visitor-btn" @click="confirmBanCallsign = null">Cancel</button>
          <button type="button" class="visitor-btn visitor-btn-danger" @click="confirmBan">Block</button>
        </div>
      </div>

      <template v-if="showHistory">
        <p v-if="historyCount === 0" class="panel-visitors-empty">No recent connections.</p>
        <ul v-else class="visitor-rows visitor-rows-history">
          <li v-for="visitor in history" :key="visitor.callsign" class="visitor-row visitor-row-history">
            <div class="visitor-row-main">
              <span class="visitor-callsign">{{ visitor.callsign }}</span>
              <span class="visitor-meta">
                {{ formatDuration(visitor.durationSeconds) }} · {{ visitor.interactions }} interaction{{ visitor.interactions === 1 ? '' : 's' }}
              </span>
            </div>
          </li>
        </ul>
      </template>
    </div>
  </div>
</template>

<style scoped>
.panel-visitors {
  margin-top: 0.6rem;
  border-top: 1px solid var(--border-subtle, #2f2f3d);
  padding-top: 0.55rem;
}

.panel-visitors-summary {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  width: 100%;
  padding: 0.3rem 0.15rem;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 0.76rem;
  text-align: left;
}

.panel-visitors-chevron {
  display: inline-block;
  transition: transform 0.18s ease;
  opacity: 0.7;
}

.panel-visitors-chevron.open {
  transform: rotate(90deg);
}

.panel-visitors-label {
  font-weight: 600;
}

.panel-visitors-counts {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  opacity: 0.8;
}

.count-live {
  color: var(--color-success, #4ade80);
}

.count-live.none {
  color: inherit;
  opacity: 0.6;
}

.count-sep {
  opacity: 0.4;
}

.panel-visitors-body {
  padding: 0.35rem 0.15rem 0.2rem;
}

.panel-visitors-toolbar {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  margin-bottom: 0.45rem;
}

.panel-visitors-notify {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.7rem;
  cursor: pointer;
  opacity: 0.9;
}

.info-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 0.85rem;
  height: 0.85rem;
  border-radius: 50%;
  border: 1px solid currentColor;
  font-size: 0.55rem;
  font-style: italic;
  opacity: 0.55;
}

.panel-visitors-history-toggle {
  margin-left: auto;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 0.68rem;
  opacity: 0.7;
  cursor: pointer;
  text-decoration: underline;
}

.panel-visitors-empty {
  margin: 0.25rem 0 0.1rem;
  font-size: 0.72rem;
  opacity: 0.6;
}

.visitor-rows {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.visitor-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.45rem;
  border-radius: 6px;
  background: var(--surface-raised, rgba(255, 255, 255, 0.035));
}

.visitor-row-history {
  opacity: 0.6;
}

.visitor-row-main {
  display: flex;
  flex-direction: column;
  gap: 0.05rem;
  min-width: 0;
  flex: 1;
}

.visitor-callsign {
  font-size: 0.78rem;
  font-weight: 600;
}

.visitor-meta {
  font-size: 0.68rem;
  opacity: 0.7;
}

.visitor-row-actions {
  display: flex;
  gap: 0.3rem;
  flex-shrink: 0;
}

.visitor-btn {
  padding: 0.22rem 0.5rem;
  font-size: 0.68rem;
  border-radius: 5px;
  border: 1px solid var(--border-subtle, #3a3a4a);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.visitor-btn:hover:not(:disabled) {
  background: var(--surface-hover, rgba(255, 255, 255, 0.07));
}

.visitor-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.visitor-btn-danger {
  border-color: var(--color-danger, #dc4646);
  color: var(--color-danger, #dc4646);
}

.visitor-ban-confirm {
  margin-top: 0.5rem;
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--color-danger, #dc4646);
  border-radius: 6px;
  font-size: 0.72rem;
}

.visitor-ban-confirm p {
  margin: 0 0 0.45rem;
}

.visitor-ban-actions {
  display: flex;
  gap: 0.35rem;
  justify-content: flex-end;
}

@media (prefers-reduced-motion: reduce) {
  .panel-visitors-chevron {
    transition: none;
  }
}
</style>
