<script setup lang="ts">
import { useServerConnection, type PanelInfo } from '../composables/useServerConnection'
import { useVisitorRoster } from '../composables/useVisitorRoster'
import DashboardHeartRate from '../components/DashboardHeartRate.vue'
import PanelVisitors from '../components/PanelVisitors.vue'

const {
  isConnected,
  isAuthenticated,
  panelConnectionsData,
  pendingPanelToggles,
  setPanelState
} = useServerConnection()

const { visitorsForPanel, historyForPanel } = useVisitorRoster()

function safetyStatuses(panel: PanelInfo): boolean[] {
  return [panel.safetyEnabled, panel.safety2Enabled, panel.safety3Enabled, panel.safety4Enabled, panel.safety5Enabled]
}

function togglePanelLock(panel: PanelInfo) {
  setPanelState('panel', !panel.panelEnabled)
}

function toggleSafety(panel: PanelInfo, index: number) {
  const kind = `safety${index + 1}` as const
  const currentValue = safetyStatuses(panel)[index]
  setPanelState(kind, !currentValue)
}

function liveCount(panelId: string): number {
  return visitorsForPanel(panelId).length
}

function historyCount(panelId: string): number {
  return historyForPanel(panelId).length
}

function linksBreakdown(panel: PanelInfo): string {
  const parts: string[] = []
  if (panel.friendLinkCount > 0) parts.push(`F:${panel.friendLinkCount}`)
  if (panel.publicLinkCount > 0) parts.push(`P:${panel.publicLinkCount}`)
  return parts.length > 0 ? ` (${parts.join(' ')})` : ''
}
</script>

<template>
  <div class="page-view dashboard-view">
    <div class="header">
      <h1>ARC-OSC Client</h1>
      <p>Real-time OSC communication with VRChat</p>
    </div>

    <div class="dashboard-grid">
      <!-- Left: panels -->
      <div class="dashboard-column">
        <div class="dashboard-panels">
          <h3>Panels</h3>
          <div class="panels-grid">
            <p v-if="!isAuthenticated || !isConnected" class="panels-loading">
              Connect and authenticate to view your panels
            </p>
            <p v-else-if="Object.keys(panelConnectionsData).length === 0" class="panels-loading">
              No panels found. Create panels in the ARC dashboard.
            </p>
            <div v-for="(panel, panelId) in panelConnectionsData" v-else :key="panelId" class="panel-card">
              <div class="panel-card-header">
                <h4 class="panel-name">{{ panel.panelName }}</h4>
                <div class="panel-card-badges">
                  <button type="button" class="panel-lock-badge" :class="[panel.panelEnabled ? 'unlocked' : 'locked', { pending: pendingPanelToggles.has('panel') }]" :disabled="!isConnected || !isAuthenticated || pendingPanelToggles.has('panel')" :aria-pressed="panel.panelEnabled" :title="panel.panelEnabled ? 'Click to lock panel' : 'Click to unlock panel'" @click="togglePanelLock(panel)">
                    {{ panel.panelEnabled ? 'Unlocked' : 'Locked' }}
                  </button>
                  <span class="panel-status-badge" :class="panel.isActive ? 'active' : 'inactive'">
                    {{ panel.isActive ? 'Active' : 'Inactive' }}
                  </span>
                </div>
              </div>

              <div class="panel-inline-stats">
                <span class="panel-inline-pill" :class="{ live: liveCount(panelId) > 0 }">
                  {{ liveCount(panelId) }} connected
                </span>
                <span class="panel-inline-pill muted">{{ historyCount(panelId) }} in 48h</span>
              </div>

              <div class="safety-bubbles-row">
                <span class="safety-label">Safety</span>
                <div class="safety-bubbles">
                  <button v-for="(enabled, i) in safetyStatuses(panel)" :key="i" type="button" class="safety-bubble" :class="[enabled ? 'enabled' : 'disabled', { pending: pendingPanelToggles.has(`safety${i + 1}`) }]" :disabled="!isConnected || !isAuthenticated || pendingPanelToggles.has(`safety${i + 1}`)" :aria-pressed="enabled" :title="enabled ? `Click to disengage safety ${i + 1}` : `Click to engage safety ${i + 1}`" @click="toggleSafety(panel, i)">
                    {{ i + 1 }}
                  </button>
                </div>
              </div>

              <div class="access-indicators-row">
                <span class="access-indicator" :class="panel.isPublic ? 'public' : 'private'">
                  {{ panel.isPublic ? 'Public' : 'Private' }}
                </span>
                <span class="access-indicator" :class="panel.hasPassword ? 'active' : 'inactive'">Pass</span>
                <span class="access-indicator" :class="panel.allowFriends ? 'friends' : 'inactive'">Friends</span>
                <span v-if="panel.activeLinkCount > 0" class="access-indicator links">
                  L:{{ panel.activeLinkCount }}{{ linksBreakdown(panel) }}
                </span>
                <span v-else class="access-indicator inactive">Links</span>
              </div>

              <PanelVisitors :panel-id="panelId" :panel-name="panel.panelName" />
            </div>
          </div>
        </div>
      </div>

      <!-- Right: your own vitals -->
      <div class="dashboard-column dashboard-column-narrow">
        <DashboardHeartRate />
      </div>
    </div>
  </div>
</template>

<style scoped>
.dashboard-view {
  padding-bottom: 1.5rem;
}

.dashboard-grid {
  display: grid;
  grid-template-columns: 1fr minmax(16rem, 22rem);
  gap: 1rem;
  align-items: start;
}

@media (max-width: 900px) {
  .dashboard-grid {
    grid-template-columns: 1fr;
  }
}

.dashboard-column {
  min-width: 0;
}

.dashboard-panels h3 {
  margin: 0 0 0.6rem;
  font-size: 0.9rem;
}

/* The panel cards are already bordered surfaces; wrapping them in a .card put
   a box inside a box. The heading sits directly above the grid instead. */
.dashboard-panels .panels-grid {
  margin-top: 0;
}

.panel-inline-stats {
  display: flex;
  gap: 0.4rem;
  margin: 0.45rem 0 0.55rem;
}

.panel-inline-pill {
  font-size: 0.68rem;
  padding: 0.12rem 0.45rem;
  border-radius: 999px;
  background: var(--surface-raised, rgba(255, 255, 255, 0.05));
  opacity: 0.85;
}

.panel-inline-pill.live {
  color: var(--color-success, #4ade80);
  opacity: 1;
}

.panel-inline-pill.muted {
  opacity: 0.55;
}
</style>
