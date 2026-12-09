<script setup lang="ts">
// Logic lives in the sibling OscPage.ts factory — keep this block thin.
import { createOscPageState } from './OscPage'
const {
  queryRunning,
  queryRestarting,
  localPort,
  targetPort,
  targetAddress,
  oscQueryBindAddress,
  forcedOscMode,
  forcedOscModeError,
  discoveredVrchat,
  selectedVrchatIp,
  additionalConnections,
  unsubscriptions,
  blockedParams,
  updateOscPorts,
  setForcedOscMode,
  refreshDiscoveredVrchat,
  selectVrchat,
  addConnection,
  removeConnection,
  toggleConnection,
  toggleConnectionForwarding,
  updateConnection,
  addUnsubscription,
  removeUnsubscription,
  requestUnsuppress,
  clearAllSuppressions,
  isClearOnCooldown,
  MAX_ADDITIONAL_CONNECTIONS,
  newUnsubPath,
  blockedExpanded,
  oscAddress,
  oscValue,
  oscType,
  sendMessage,
  incomingConnections,
  outgoingConnections,
  queryStatusText,
  blockedEmpty,
  blockedCountLabel,
  hasSuppressedParams,
  cooldownLabel,
  handleAddUnsub,
  handleSendOsc,
  canUnsuppress,
  connectionCardTitle,
  blockedBadges
} = createOscPageState()
</script>

<template>
  <div class="page-view osc-page-legacy">
    <div class="header">
      <h1>OSC Settings</h1>
      <p>Configure and test OSC communication</p>
    </div>

    <div class="card">
      <h3>Send OSC Message</h3>
      <div class="osc-sender">
        <div class="form-group">
          <label for="osc-address">Address</label>
          <input id="osc-address" v-model="oscAddress" type="text" placeholder="/avatar/parameters/example" />
        </div>
        <div class="form-group">
          <label for="osc-value">Value</label>
          <input id="osc-value" v-model="oscValue" type="text" placeholder="1.0" @keypress.enter="handleSendOsc" />
        </div>
        <div class="form-group">
          <label for="osc-type">Type</label>
          <select id="osc-type" v-model="oscType">
            <option value="float">Float</option>
            <option value="int">Int</option>
            <option value="bool">Bool</option>
          </select>
        </div>
        <button class="btn btn-primary" type="button" @click="handleSendOsc">Send</button>
      </div>
      <small v-if="sendMessage">{{ sendMessage }}</small>
    </div>

    <div class="card">
      <h3>OSC Configuration</h3>
      <div class="osc-settings-group">
        <h4 class="osc-settings-heading">Legacy OSC (for non-OSC-Query apps)</h4>
        <div class="form-group">
          <label for="local-port-settings">Legacy Incoming OSC Port</label>
          <input id="local-port-settings" v-model.number="localPort" type="number" min="1" max="65535" />
        </div>
      </div>
      <div class="osc-settings-group">
        <h4 class="osc-settings-heading">Outgoing OSC Target</h4>
        <div class="form-group">
          <label for="target-address-settings">Target IP Address</label>
          <input id="target-address-settings" v-model="targetAddress" type="text" />
        </div>
        <div class="form-group">
          <label for="target-port-settings">Target Port</label>
          <input id="target-port-settings" v-model.number="targetPort" type="number" min="1" max="65535" />
        </div>
      </div>
      <div class="osc-settings-group">
        <h4 class="osc-settings-heading">OSC-Query Binding</h4>
        <div class="form-group">
          <label for="oscquery-bind-address-settings">Bind Address <small class="osc-settings-hint">(0.0.0.0 = all interfaces, local OSC delivery; for remote VRChat, enter this PC's LAN IP)</small></label>
          <input id="oscquery-bind-address-settings" v-model="oscQueryBindAddress" type="text" />
        </div>
      </div>
      <div class="osc-settings-group">
        <h4 class="osc-settings-heading">Forced OSC Mode</h4>
        <div class="form-group">
          <label for="forced-osc-mode">
            <input
              id="forced-osc-mode"
              type="checkbox"
              :checked="forcedOscMode"
              @change="setForcedOscMode(($event.target as HTMLInputElement).checked)"
            />
            Use direct VRChat ports (disable OSCQuery)
          </label>
          <small class="osc-settings-hint">
            Sends to VRChat on port 9000 and receives on the Legacy Incoming OSC Port above.
            OSCQuery discovery and advertisement are turned off. This can conflict with other
            OSC apps that already hold the receive port; ARC will refuse to enable if the port is taken.
          </small>
          <p v-if="forcedOscModeError" class="osc-forced-error">{{ forcedOscModeError }}</p>
        </div>
      </div>
      <div class="osc-settings-group">
        <h4 class="osc-settings-heading">VRChat Instance</h4>
        <p class="osc-settings-copy">
          When more than one VRChat runs on your network, pick the one ARC should listen to.
          Packets from any other machine are ignored.
        </p>
        <div class="form-group">
          <button class="btn" type="button" @click="refreshDiscoveredVrchat">Refresh discovered VRChat</button>
        </div>
        <div v-if="discoveredVrchat.length === 0">
          <p class="osc-empty-state">No VRChat instances discovered yet</p>
        </div>
        <div v-else class="form-group">
          <label for="vrchat-instance-select">Selected VRChat</label>
          <select
            id="vrchat-instance-select"
            :value="selectedVrchatIp ?? ''"
            @change="selectVrchat(($event.target as HTMLSelectElement).value || null)"
          >
            <option value="">Automatic (no lock)</option>
            <option v-for="instance in discoveredVrchat" :key="instance.name" :value="instance.ip">
              {{ instance.name }} — {{ instance.ip }}{{ instance.local ? ' (this PC)' : ' (remote)' }}
            </option>
          </select>
        </div>
      </div>
      <button class="btn btn-primary" type="button" @click="updateOscPorts">Update OSC Configuration</button>
    </div>

    <div class="card">
      <h3>Additional OSC Connections</h3>
      <p class="osc-settings-copy">
        Configure additional OSC endpoints for advanced routing. Create separate incoming connections to receive OSC data from multiple sources,
        and outgoing connections to send data to multiple applications.
      </p>
      <div class="osc-connection-controls osc-connection-controls-legacy">
        <div class="osc-controls-row">
          <div class="osc-actions-group">
            <button class="btn btn-success osc-action-button" type="button" :disabled="additionalConnections.length >= MAX_ADDITIONAL_CONNECTIONS" @click="addConnection('incoming')">+ Add Incoming</button>
            <button class="btn btn-success osc-action-button" type="button" :disabled="additionalConnections.length >= MAX_ADDITIONAL_CONNECTIONS" @click="addConnection('outgoing')">+ Add Outgoing</button>
          </div>
          <div class="osc-count-group">
            <span class="connection-count-text">{{ additionalConnections.length }}/{{ MAX_ADDITIONAL_CONNECTIONS }} additional connections</span>
          </div>
        </div>
      </div>

      <div v-if="additionalConnections.length === 0">
        <p class="osc-empty-state">No additional connections configured</p>
      </div>
      <div v-else class="osc-connection-columns">
        <div class="osc-connection-column">
          <h5 class="osc-column-heading osc-column-heading-incoming">📥 Incoming <span class="osc-column-count">({{ incomingConnections.length }})</span></h5>
          <p v-if="incomingConnections.length === 0" class="osc-column-empty">No incoming connections</p>
          <div v-for="(conn, index) in incomingConnections" :key="conn.id" class="osc-connection-item osc-legacy-item">
            <div class="osc-connection-header">
              <h6>{{ connectionCardTitle(conn.name, 'Incoming', index + 1) }}</h6>
              <button class="btn btn-danger btn-small" type="button" @click="removeConnection(conn.id)">Remove</button>
            </div>
            <div class="osc-connection-grid">
              <div class="form-group">
                <label>Name</label>
                <input :value="conn.name" type="text" @input="(e: Event) => updateConnection(conn.id, 'name', (e.target as HTMLInputElement).value)" />
              </div>
              <div class="form-group">
                <label>Port</label>
                <input :value="conn.port ?? ''" type="number" min="1" max="65535" @input="(e: Event) => updateConnection(conn.id, 'port', (e.target as HTMLInputElement).value)" />
              </div>
              <div class="form-group">
                <label>Address</label>
                <input :value="conn.address" type="text" @input="(e: Event) => updateConnection(conn.id, 'address', (e.target as HTMLInputElement).value)" />
              </div>
            </div>
            <div class="osc-connection-toggles">
              <label class="toggle-inline">
                <input type="checkbox" :checked="conn.enabled" @change="toggleConnection(conn.id, !conn.enabled)" />
                <span>Enabled</span>
              </label>
            </div>
          </div>
        </div>

        <div class="osc-connection-column">
          <h5 class="osc-column-heading osc-column-heading-outgoing">📤 Outgoing <span class="osc-column-count">({{ outgoingConnections.length }})</span></h5>
          <p v-if="outgoingConnections.length === 0" class="osc-column-empty">No outgoing connections</p>
          <div v-for="(conn, index) in outgoingConnections" :key="conn.id" class="osc-connection-item osc-legacy-item">
            <div class="osc-connection-header">
              <h6>{{ connectionCardTitle(conn.name, 'Outgoing', index + 1) }}</h6>
              <button class="btn btn-danger btn-small" type="button" @click="removeConnection(conn.id)">Remove</button>
            </div>
            <div class="osc-connection-grid">
              <div class="form-group">
                <label>Name</label>
                <input :value="conn.name" type="text" @input="(e: Event) => updateConnection(conn.id, 'name', (e.target as HTMLInputElement).value)" />
              </div>
              <div class="form-group">
                <label>Port</label>
                <input :value="conn.port ?? ''" type="number" min="1" max="65535" @input="(e: Event) => updateConnection(conn.id, 'port', (e.target as HTMLInputElement).value)" />
              </div>
              <div class="form-group">
                <label>Address</label>
                <input :value="conn.address" type="text" @input="(e: Event) => updateConnection(conn.id, 'address', (e.target as HTMLInputElement).value)" />
              </div>
            </div>
            <div class="osc-connection-toggles">
              <label class="toggle-inline">
                <input type="checkbox" :checked="conn.enabled" @change="toggleConnection(conn.id, !conn.enabled)" />
                <span>Enabled</span>
              </label>
              <label class="toggle-inline">
                <input type="checkbox" :checked="conn.enableWebSocketForwarding" @change="toggleConnectionForwarding(conn.id, !conn.enableWebSocketForwarding)" />
                <span>WebSocket Forwarding</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>OSC-Query Service</h3>
      <p class="osc-settings-copy">
        Automatic service discovery for VRChat using OSC-Query protocol. <strong>By default, all OSC data is received (/*)</strong>.
      </p>
      <p class="oscquery-status-text" :class="queryRestarting ? 'is-restarting' : queryRunning ? 'is-active' : 'is-inactive'">
        {{ queryRestarting ? '↻' : queryRunning ? '✓' : '●' }} {{ queryStatusText }}
      </p>

      <div class="oscquery-box oscquery-legacy-box">
        <h4 class="oscquery-legacy-title">Path Unsubscription (Ignore Specific Paths)</h4>
        <p class="oscquery-legacy-copy">
          Add OSC paths to ignore if they're causing performance issues or you don't need them.
          Examples: <code>/avatar/parameters/MyParam</code> or use wildcards like <code>/avatar/parameters/FT/*</code>
        </p>
        <div class="oscquery-form-row oscquery-form-row-legacy">
          <input v-model="newUnsubPath" type="text" placeholder="/avatar/parameters/example or /path/*" @keypress.enter="handleAddUnsub" />
          <button class="btn btn-warning oscquery-add-button" type="button" @click="handleAddUnsub">Add to Ignore List</button>
        </div>
        <div v-if="unsubscriptions.length === 0" class="oscquery-list-shell">
          <p class="oscquery-empty-state">No paths are being ignored. All OSC data is being received.</p>
        </div>
        <div v-else class="oscquery-list-shell">
          <div v-for="path in unsubscriptions" :key="path" class="oscquery-unsub-item legacy-unsub-item">
            <span class="mono">{{ path }}</span>
            <button class="btn btn-success btn-small" type="button" @click="removeUnsubscription(path)">Remove (Listen Again)</button>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>Blocked Parameters</h3>
      <div class="blocked-params-toolbar">
        <span class="blocked-count-label"><strong>{{ blockedCountLabel }}</strong></span>
        <button class="btn btn-secondary blocked-toggle-button" type="button" @click="blockedExpanded = !blockedExpanded">
          {{ blockedExpanded ? '▼ Collapse' : '▶ Expand' }}
        </button>
        <div v-if="hasSuppressedParams" class="clear-suppressed-area">
          <button
            class="btn btn-danger btn-small clear-suppressed-btn"
            type="button"
            :disabled="isClearOnCooldown"
            @click="clearAllSuppressions()"
          >Clear All Suppressed</button>
          <span class="clear-suppressed-description">Use this if your panel isn&rsquo;t working &mdash; controls not responding visually, or not functioning at all.</span>
          <span class="clear-suppressed-warning">&#9888; Cannot be undone &mdash; system will auto re-block spam if needed</span>
          <span v-if="isClearOnCooldown" class="clear-suppressed-cooldown">{{ cooldownLabel }}</span>
        </div>      </div>
      <div id="blocked-parameters-list">
        <p v-if="blockedEmpty" class="blocked-empty-state">No blocked parameters. All data is being forwarded normally.</p>
        <div
          v-show="blockedExpanded"
          v-for="param in blockedParams"
          v-else
          :key="param.path + param.source"
          class="legacy-blocked-item"
          :class="{ clickable: canUnsuppress(param) }"
          @click="canUnsuppress(param) && requestUnsuppress(param.path)"
        >
          <span class="legacy-blocked-path mono">{{ param.path }}</span>
          <span class="legacy-blocked-badges">
            <span v-for="badge in blockedBadges(param)" :key="badge" class="legacy-blocked-badge" :class="`legacy-blocked-badge-${badge.toLowerCase().replace(/ /g, '-')}`">{{ badge }}</span>
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.osc-connection-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

.osc-connection-column {
  min-height: 100px;
}

.osc-column-heading {
  margin: 0 0 15px 0;
  font-size: 1.1em;
  display: flex;
  align-items: center;
  padding-bottom: 8px;
}

.osc-column-heading-incoming {
  color: #27ae60;
  border-bottom: 2px solid #27ae60;
}

.osc-column-heading-outgoing {
  color: #e74c3c;
  border-bottom: 2px solid #e74c3c;
}

.osc-column-count {
  font-size: 0.8em;
  margin-left: 10px;
  color: #666;
}

.osc-column-empty {
  text-align: center;
  color: #999;
  font-style: italic;
  padding: 20px;
  border: 2px dashed #ddd;
  border-radius: 5px;
  margin-top: 10px;
}

.osc-legacy-item {
  margin-bottom: 15px;
}

.osc-settings-group {
  margin-bottom: 10px;
}

.osc-settings-group:last-of-type {
  margin-bottom: 16px;
}

.osc-settings-heading {
  margin: 5px 0;
  font-size: 1em;
}

.osc-connection-controls-legacy {
  margin-bottom: 20px;
}

.osc-controls-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.osc-actions-group {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.osc-action-button {
  margin-right: 0;
}

.osc-count-group {
  display: flex;
  align-items: center;
  gap: 15px;
}

.osc-empty-state {
  text-align: center;
  color: #999;
  font-style: italic;
  padding: 40px;
}

.osc-forced-error {
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: var(--hairline) solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--font-size-sm);
}

.oscquery-status-text {
  margin-bottom: 15px;
  font-size: 0.85em;
  font-weight: 500;
}

.blocked-toggle-button {
  padding: 2px 8px;
  font-size: 11px;
}

.oscquery-form-row-legacy {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

.oscquery-add-button {
  white-space: nowrap;
}

.oscquery-list-shell {
  margin-top: 15px;
}

.blocked-params-toolbar {
  margin-bottom: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.clear-suppressed-description {
  font-size: 0.78em;
  font-weight: 400;
  color: var(--text-muted, #6b7280);
}
.clear-suppressed-area {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}
.clear-suppressed-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.clear-suppressed-warning {
  font-size: 0.72em;
  color: #b45309;
  font-style: italic;
}
.clear-suppressed-cooldown {
  font-size: 0.72em;
  color: #6b7280;
  font-weight: 600;
}

.legacy-blocked-item.clickable {
  cursor: pointer;
}

@media (max-width: 900px) {
  .osc-connection-columns {
    grid-template-columns: 1fr;
  }

  .legacy-unsub-item,
  .legacy-blocked-item {
    flex-direction: column;
    align-items: flex-start;
  }
}
</style>
