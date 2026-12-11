<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  useVisitorRoster,
  formatDuration,
  formatBanExpiry,
  type VisitorEntry,
  type VisitorBan
} from '../composables/useVisitorRoster'

const {
  activeVisitors,
  recentVisitors,
  activeCount,
  bans,
  loading,
  lastError,
  isNotifyEnabled,
  isPending,
  refresh,
  disconnectVisitor,
  banVisitor,
  unbanVisitor,
  setNotify
} = useVisitorRoster()

const open = ref(false)
const showHistory = ref(false)
const showBans = ref(false)

/** Seconds since mount, so live rows tick without a server round trip. */
const nowMs = ref(Date.now())
setInterval(() => { nowMs.value = Date.now() }, 1000)

/**
 * A live row's duration, computed from the local clock.
 *
 * The server's `durationSeconds` is only accurate at the moment the roster was
 * pushed. Recomputing from `connectedAt` keeps the column ticking between
 * pushes without asking the server every second.
 */
function liveDuration(visitor: VisitorEntry): number {
  if (!visitor.active) return visitor.durationSeconds
  return Math.max(0, Math.floor((nowMs.value - visitor.connectedAt) / 1000))
}

function liveInteractions(visitor: VisitorEntry): number {
  return visitor.interactions
}

const totalBans = computed(() => bans.value.length)

function toggleOpen(): void {
  open.value = !open.value
  if (open.value) void refresh()
}
</script>

<template>
  <div class="visitor-panel-root" :class="{ open }">
    <button
      type="button"
      class="visitor-panel-handle"
      :aria-expanded="open"
      aria-controls="visitor-panel-body"
      :title="open ? 'Hide panel visitors' : 'Show panel visitors'"
      @click="toggleOpen"
    >
      <span class="visitor-panel-handle-label">Visitors</span>
      <span v-if="activeCount > 0" class="visitor-panel-handle-count">{{ activeCount }}</span>
    </button>

    <section id="visitor-panel-body" class="visitor-panel-body" :aria-hidden="!open">
      <header class="visitor-panel-header">
        <div class="visitor-panel-title-row">
          <h3 class="visitor-panel-title">Panel Visitors</h3>
          <button
            type="button"
            class="visitor-panel-close"
            aria-label="Close visitor panel"
            @click="open = false"
          >×</button>
        </div>
        <p class="visitor-panel-subtitle">
          Callsigns are random per connection — they are not the visitor's identity.
        </p>
      </header>

      <div v-if="lastError" class="visitor-panel-error">{{ lastError }}</div>

      <div class="visitor-panel-tabs">
        <button
          type="button"
          class="visitor-panel-tab"
          :class="{ active: !showHistory && !showBans }"
          @click="showHistory = false; showBans = false"
        >Live ({{ activeCount }})</button>
        <button
          type="button"
          class="visitor-panel-tab"
          :class="{ active: showHistory }"
          @click="showHistory = true; showBans = false"
        >History</button>
        <button
          type="button"
          class="visitor-panel-tab"
          :class="{ active: showBans }"
          @click="showBans = true; showHistory = false"
        >Bans ({{ totalBans }})</button>
      </div>

      <div class="visitor-panel-scroll">
        <!-- Live connections -->
        <template v-if="!showHistory && !showBans">
          <p v-if="loading && activeVisitors.length === 0" class="visitor-panel-empty">
            Loading visitors…
          </p>
          <p v-else-if="activeVisitors.length === 0" class="visitor-panel-empty">
            Nobody is connected to your panels right now.
          </p>
          <ul v-else class="visitor-list">
            <li v-for="visitor in activeVisitors" :key="visitor.callsign" class="visitor-row">
              <div class="visitor-row-main">
                <div class="visitor-row-identity">
                  <span class="visitor-callsign">{{ visitor.callsign }}</span>
                  <span class="visitor-panel-name">{{ visitor.panelName }}</span>
                </div>
                <div class="visitor-row-stats">
                  <span class="visitor-stat" :title="'Connected for'">{{ formatDuration(liveDuration(visitor)) }}</span>
                  <span class="visitor-stat" :title="'Interactions'">{{ liveInteractions(visitor) }} act</span>
                </div>
              </div>
              <div class="visitor-row-actions">
                <label class="visitor-notify" title="Notify me when this callsign connects. You will see the callsign, not who they are.">
                  <input
                    type="checkbox"
                    :checked="isNotifyEnabled(visitor.callsign)"
                    @change="setNotify(visitor.callsign, ($event.target as HTMLInputElement).checked)"
                  />
                  <span>Notify</span>
                </label>
                <button
                  type="button"
                  class="btn btn-small"
                  :disabled="isPending(visitor.callsign)"
                  @click="disconnectVisitor(visitor.callsign)"
                >Disconnect</button>
                <button
                  type="button"
                  class="btn btn-small btn-danger"
                  :disabled="isPending(visitor.callsign)"
                  title="Block this visitor from all your panels for 24 hours"
                  @click="banVisitor(visitor.callsign)"
                >Ban</button>
              </div>
            </li>
          </ul>
        </template>

        <!-- 48-hour history -->
        <template v-else-if="showHistory">
          <p v-if="recentVisitors.length === 0" class="visitor-panel-empty">
            No connections in the last 48 hours.
          </p>
          <ul v-else class="visitor-list">
            <li v-for="visitor in recentVisitors" :key="visitor.callsign" class="visitor-row history">
              <div class="visitor-row-main">
                <div class="visitor-row-identity">
                  <span class="visitor-callsign">{{ visitor.callsign }}</span>
                  <span class="visitor-panel-name">{{ visitor.panelName }}</span>
                </div>
                <div class="visitor-row-stats">
                  <span class="visitor-stat">{{ formatDuration(visitor.durationSeconds) }}</span>
                  <span class="visitor-stat">{{ visitor.interactions }} act</span>
                </div>
              </div>
            </li>
          </ul>
        </template>

        <!-- Ban list -->
        <template v-else>
          <p v-if="bans.length === 0" class="visitor-panel-empty">
            You have not banned any visitors.
          </p>
          <ul v-else class="visitor-list">
            <li v-for="ban in bans" :key="ban.id" class="visitor-row">
              <div class="visitor-row-main">
                <div class="visitor-row-identity">
                  <span class="visitor-callsign">{{ ban.callsign ?? 'Unknown' }}</span>
                  <span class="visitor-panel-name">{{ formatBanExpiry(ban.expiresAt) }}</span>
                </div>
              </div>
              <div class="visitor-row-actions">
                <button type="button" class="btn btn-small" @click="unbanVisitor(ban.id)">Unban</button>
              </div>
            </li>
          </ul>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.visitor-panel-root {
  position: fixed;
  top: 0;
  right: 0;
  height: 100vh;
  display: flex;
  align-items: stretch;
  z-index: 40;
  pointer-events: none;
}

.visitor-panel-handle {
  pointer-events: auto;
  align-self: center;
  writing-mode: vertical-rl;
  text-orientation: mixed;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.9rem 0.35rem;
  border: 1px solid var(--border-color, #3a3a4a);
  border-right: none;
  border-radius: 8px 0 0 8px;
  background: var(--panel-bg, #1e1e2a);
  color: var(--text-color, #e6e6f0);
  cursor: pointer;
  font-size: 0.78rem;
  letter-spacing: 0.04em;
  transition: background 0.15s ease;
}

.visitor-panel-handle:hover {
  background: var(--panel-bg-hover, #2a2a3a);
}

.visitor-panel-handle-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.2rem;
  height: 1.2rem;
  padding: 0 0.25rem;
  border-radius: 999px;
  background: var(--accent-color, #4a9eff);
  color: #fff;
  font-size: 0.7rem;
  writing-mode: horizontal-tb;
}

.visitor-panel-body {
  pointer-events: auto;
  width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--panel-bg, #1e1e2a);
  border-left: 1px solid var(--border-color, #3a3a4a);
  transition: width 0.28s ease, opacity 0.28s ease;
  opacity: 0;
}

.visitor-panel-root.open .visitor-panel-body {
  width: 22rem;
  opacity: 1;
}

.visitor-panel-header {
  padding: 0.9rem 1rem 0.5rem;
  border-bottom: 1px solid var(--border-color, #3a3a4a);
}

.visitor-panel-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.visitor-panel-title {
  margin: 0;
  font-size: 0.95rem;
}

.visitor-panel-close {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 1.1rem;
  cursor: pointer;
  line-height: 1;
}

.visitor-panel-subtitle {
  margin: 0.35rem 0 0;
  font-size: 0.7rem;
  opacity: 0.7;
}

.visitor-panel-error {
  margin: 0.5rem 1rem 0;
  padding: 0.4rem 0.6rem;
  border-radius: 6px;
  background: rgba(220, 70, 70, 0.15);
  color: #ff9c9c;
  font-size: 0.72rem;
}

.visitor-panel-tabs {
  display: flex;
  gap: 0.25rem;
  padding: 0.6rem 1rem 0;
}

.visitor-panel-tab {
  flex: 1;
  padding: 0.3rem 0.4rem;
  font-size: 0.72rem;
  border: 1px solid var(--border-color, #3a3a4a);
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.visitor-panel-tab.active {
  background: var(--accent-color, #4a9eff);
  border-color: var(--accent-color, #4a9eff);
  color: #fff;
}

.visitor-panel-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 0.6rem 1rem 1rem;
}

.visitor-panel-empty {
  font-size: 0.75rem;
  opacity: 0.65;
  margin: 0.6rem 0;
}

.visitor-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.visitor-row {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--border-color, #3a3a4a);
  border-radius: 8px;
}

.visitor-row.history {
  opacity: 0.75;
}

.visitor-row-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
}

.visitor-row-identity {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.visitor-callsign {
  font-weight: 600;
  font-size: 0.82rem;
}

.visitor-panel-name {
  font-size: 0.68rem;
  opacity: 0.65;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.visitor-row-stats {
  display: flex;
  gap: 0.5rem;
  font-size: 0.7rem;
  opacity: 0.8;
  flex-shrink: 0;
}

.visitor-row-actions {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.visitor-notify {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.68rem;
  opacity: 0.85;
  margin-right: auto;
  cursor: pointer;
}

.btn-small {
  padding: 0.2rem 0.5rem;
  font-size: 0.7rem;
  border-radius: 6px;
}

@media (prefers-reduced-motion: reduce) {
  .visitor-panel-body,
  .visitor-panel-handle {
    transition: none;
  }
}
</style>
