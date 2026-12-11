<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useOscStatus } from './composables/useOscStatus'
import { useServerConnection, type PanelInfo } from './composables/useServerConnection'
import { useSettings } from './composables/useSettings'
import { useUpdater } from './composables/useUpdater'
import { useVRChatAPI } from './composables/useVRChatAPI'
import CrashReportModal from './components/CrashReportModal.vue'
import FirstRunDataDirModal from './components/FirstRunDataDirModal.vue'
import VisitorPanel from './components/VisitorPanel.vue'

const route = useRoute()
const extrasOpen = ref(false)
const vrchatOpen = ref(false)

const {
  snowEnabled,
  runtimeDisplay,
  clientVersion,
  toggleSnow
} = useSettings()

const { hasUpdate: updaterHasUpdate } = useUpdater()

const {
  oscEnabled,
  oscToggling,
  oscPort,
  oscStatus,
  toggleOsc
} = useOscStatus()

const {
  connectionStatus,
  isConnected,
  isAuthenticated,
  currentAvatar,
  panelConnectionsData,
  pendingPanelToggles,
  setPanelState,
  loading,
  savedUsername,
  savedPassword,
  savePasswordChecked,
  authenticate,
  disconnect,
  unloadAvatar,
  toggleSavePassword,
  savePassword,
  wsForwardingEnabled,
  toggleWsForwarding
} = useServerConnection()

useVRChatAPI()

// ── Notice banner toast system ──────────────────────────────────
interface Notice {
  id: string
  level: 'info' | 'warn' | 'error'
  title: string
  body: string
  dismissible: boolean
  ttlMs: number
}
const notices = ref<Notice[]>([])
function removeNotice(id: string) {
  const idx = notices.value.findIndex(n => n.id === id)
  if (idx !== -1) notices.value.splice(idx, 1)
}
window.electronAPI.onNoticeBanner((data: Notice) => {
  if (!data?.id || !data?.title || !data?.body) return
  const notice: Notice = {
    id: data.id,
    level: data.level === 'warn' || data.level === 'error' ? data.level : 'info',
    title: data.title,
    body: data.body,
    dismissible: data.dismissible !== false,
    ttlMs: typeof data.ttlMs === 'number' && data.ttlMs > 0 ? data.ttlMs : 8000,
  }
  notices.value.push(notice)
  if (notice.ttlMs < Infinity) {
    setTimeout(() => removeNotice(notice.id), notice.ttlMs)
  }
})

const username = ref('')
const password = ref('')
const vrchatPaths = ['/vrchat-api', '/auto-inviter', '/autostatus', '/calendar']

watch(savedUsername, (value) => {
  if (!username.value) {
    username.value = value
  }
}, { immediate: true })

watch(savedPassword, (value) => {
  if (!password.value) {
    password.value = value
  }
}, { immediate: true })

watch(() => route.path, (path) => {
  if (path !== '/logs' && path !== '/settings' && path !== '/' && path !== '/osc') {
    // extrasOpen.value = true
  }
  if (vrchatPaths.includes(path)) {
    vrchatOpen.value = true
  }
}, { immediate: true })

// Throttled active-page telemetry (500ms trailing, immediate initial)
let lastPageEmit = 0
watch(() => route.path, (path) => {
  const now = Date.now()
  if (now - lastPageEmit >= 500) {
    lastPageEmit = now
    window.electronAPI.setActivePage(path)
  }
}, { immediate: true })

const serverStatusClass = computed(() => {
  if (connectionStatus.value === 'connected') return 'status-connected'
  if (connectionStatus.value === 'connecting') return 'status-connecting'
  return 'status-disconnected'
})

const oscStatusClass = computed(() => {
  if (oscStatus.value === 'connected') return 'status-connected'
  if (oscStatus.value === 'stopping' || oscToggling.value) return 'status-stopping'
  return 'status-disconnected'
})

const wsStatusClass = computed(() => wsForwardingEnabled.value ? 'status-connected' : 'status-disconnected')

const serverStatusText = computed(() => {
  if (connectionStatus.value === 'connected') return 'Connected'
  if (connectionStatus.value === 'connecting') return 'Connecting'
  if (connectionStatus.value === 'error') return 'Connection Error'
  return 'Disconnected'
})

const oscStatusText = computed(() => {
  if (oscStatus.value === 'connected') return `OSC Status: Enabled :${oscPort.value}`
  if (oscStatus.value === 'stopping') return 'OSC Status: Stopping'
  if (oscStatus.value === 'error') return 'OSC Status: Error'
  return 'OSC Status: Off'
})

const isOscActive = computed(() => oscStatus.value === 'connected' || oscToggling.value)
const oscButtonLabel = computed(() => {
  if (oscToggling.value) {
    return oscEnabled.value ? 'Disabling OSC...' : 'Enabling OSC...'
  }
  return isOscActive.value ? 'Disable OSC' : 'Enable OSC'
})
const wsButtonLabel = computed(() => `${wsForwardingEnabled.value ? 'Disable' : 'Enable'} ARC Server Transmit`)

const wsForwardingText = computed(() => `ARC Server Transmit: ${wsForwardingEnabled.value ? 'Enabled' : 'Off'}`)

const routeViewId = computed(() => {
  const ids: Record<string, string> = {
    '/osc': 'osc-view',
    '/logs': 'logs-view',
    '/settings': 'settings-view',
    '/hyperate': 'Hyperate-view',
    '/oscleash': 'osc-leash-view',
    '/oscgoesbrrr': 'oscgoesbrrr-view',
    '/autostatus': 'auto-status-view',
    '/vrchat-api': 'vrchatapi-view',
    '/feedback': 'arcfeedback-view',
    '/chatbox': 'chatbox-view',
    '/calendar': 'calendar-view',
    '/openshock': 'openshock-view',
    '/arclink': 'arclink-view',
    '/lovense': 'lovense-view',
    '/whisper': 'whisper-view',
    '/vrc-timeline': 'vrc-timeline-view',
    '/auto-inviter': 'auto-inviter-view',
    '/soundboard': 'soundboard-view',
    '/rave-safe': 'rave-safe-view'
  }
  return ids[route.path] ?? 'main-view'
})

const authButtonLabel = computed(() => {
  if (loading.value) return 'Connecting...'
  if (isAuthenticated.value && isConnected.value) return 'Disconnect'
  return 'Connect & Login'
})

function isActive(path: string) {
  return route.path === path
}

async function handleAuth() {
  if (isAuthenticated.value && isConnected.value) {
    await disconnect()
    return
  }
  await authenticate(username.value.trim().toLowerCase(), password.value)
}

function handleKeypress(event: KeyboardEvent) {
  if (event.key === 'Enter') {
    void handleAuth()
  }
}

async function handleSavePasswordToggle() {
  await toggleSavePassword(!savePasswordChecked.value, password.value)
}

async function handlePasswordInput() {
  await savePassword(password.value)
}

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

function linksBreakdown(panel: PanelInfo): string {
  const parts: string[] = []
  if (panel.friendLinkCount > 0) parts.push(`F:${panel.friendLinkCount}`)
  if (panel.publicLinkCount > 0) parts.push(`P:${panel.publicLinkCount}`)
  return parts.length > 0 ? ` (${parts.join(' ')})` : ''
}
</script>

<template>
  <div class="app-container">
    <div class="sidebar">
      <div class="sidebar-section">
        <div class="sidebar-status-header">
          <h3>Connection Status</h3>
          <div class="sidebar-actions">
            <button class="snow-toggle" :class="{ disabled: !snowEnabled }" type="button" title="Toggle Snow Overlay" @click="toggleSnow()">❄️</button>
          </div>
        </div>
        <div class="runtime-timer runtime-center">
          <span>Runtime:</span>
          <span class="runtime-value">{{ runtimeDisplay }}</span>
        </div>
        <div class="connection-status">
          <span class="status-indicator" :class="serverStatusClass"></span>
          <span>{{ serverStatusText }}</span>
        </div>
        <div class="connection-status">
          <span class="status-indicator" :class="oscStatusClass"></span>
          <span>{{ oscStatusText }}</span>
        </div>
        <div class="connection-status">
          <span class="status-indicator" :class="wsStatusClass"></span>
          <span>{{ wsForwardingText }}</span>
        </div>
        <button class="btn sidebar-button" :class="isOscActive ? 'btn-danger' : 'btn-primary'" type="button" :disabled="oscToggling" @click="toggleOsc">
          {{ oscButtonLabel }}
        </button>
        <button class="btn sidebar-button" :class="wsForwardingEnabled ? 'btn-danger' : 'btn-primary'" type="button" @click="toggleWsForwarding">
          {{ wsButtonLabel }}
        </button>
      </div>

      <div class="sidebar-section navigation-section">
        <h3>Navigation</h3>
        <router-link to="/" class="btn btn-primary nav-link" :class="{ active: isActive('/') }">Main View</router-link>
        <router-link to="/osc" class="btn btn-primary nav-link" :class="{ active: isActive('/osc') }">OSC</router-link>
        <div class="tree-item">
          <button class="btn btn-primary tree-toggle extras-toggle modules-toggle" :class="{ expanded: extrasOpen }" type="button" @click="extrasOpen = !extrasOpen">
            <span class="arrow">&#9656;</span>
            <span>Modules</span>
          </button>
          <div class="tree-content" :class="{ expanded: extrasOpen }">
            <div class="tree-items">
              <router-link to="/feedback" class="tree-child" :class="{ active: isActive('/feedback') }">ARC Feedback</router-link>
              <router-link to="/arclink" class="tree-child" :class="{ active: isActive('/arclink') }">ARC Link</router-link>
              <router-link to="/chatbox" class="tree-child" :class="{ active: isActive('/chatbox') }">Chatbox</router-link>
              <router-link to="/hyperate" class="tree-child" :class="{ active: isActive('/hyperate') }">Hyperate</router-link>
              <router-link to="/lovense" class="tree-child" :class="{ active: isActive('/lovense') }">Lovense</router-link>
              <router-link to="/openshock" class="tree-child" :class="{ active: isActive('/openshock') }">OpenShock</router-link>
              <router-link to="/oscleash" class="tree-child" :class="{ active: isActive('/oscleash') }">OSC Leash</router-link>
              <router-link to="/rave-safe" class="tree-child" :class="{ active: isActive('/rave-safe') }">Rave Safe</router-link>
              <router-link to="/arc-presets" class="tree-child" :class="{ active: isActive('/arc-presets') }">ARC Presets</router-link>
              <router-link to="/soundboard" class="tree-child" :class="{ active: isActive('/soundboard') }">SoundBoard</router-link>
              <router-link to="/oscgoesbrrr" class="tree-child" :class="{ active: isActive('/oscgoesbrrr') }">OscGoesBrrr</router-link>
              <router-link to="/vrc-timeline" class="tree-child" :class="{ active: isActive('/vrc-timeline') }">VRC Timeline</router-link>
              <router-link to="/whisper" class="tree-child" :class="{ active: isActive('/whisper') }">Whisper</router-link>
              <div class="tree-item nested-tree-item">
                <button class="tree-toggle nested-toggle" :class="{ expanded: vrchatOpen }" type="button" @click="vrchatOpen = !vrchatOpen">
                  <span class="arrow">&#9656;</span>
                  <span>VRChat API</span>
                </button>
                <div class="tree-content" :class="{ expanded: vrchatOpen }">
                  <div class="tree-items">
                    <router-link to="/vrchat-api" class="tree-child" :class="{ active: isActive('/vrchat-api') }">Account Info</router-link>
                    <router-link to="/auto-inviter" class="tree-child" :class="{ active: isActive('/auto-inviter') }">Auto-Inviter</router-link>
                    <router-link to="/autostatus" class="tree-child" :class="{ active: isActive('/autostatus') }">Auto-Status</router-link>
                    <router-link to="/calendar" class="tree-child" :class="{ active: isActive('/calendar') }">Calendar Viewing</router-link>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <router-link to="/logs" class="btn btn-primary nav-link" :class="{ active: isActive('/logs') }">Logs</router-link>
        <router-link to="/settings" class="btn btn-primary nav-link nav-link-with-badge" :class="{ active: isActive('/settings') }">
          Settings
          <span v-if="updaterHasUpdate" class="nav-update-dot" title="An update is available"></span>
        </router-link>
      </div>

      <div v-if="isAuthenticated && isConnected" class="sidebar-section">
        <h3>Avatar - (Server Side)</h3>
        <div class="avatar-info">
          <div id="avatar-name" class="avatar-name-sidebar">{{ currentAvatar?.displayName ?? 'No avatar detected' }}</div>
          <div id="avatar-id" class="avatar-id-sidebar">{{ currentAvatar ? currentAvatar.id : 'ID: Not available' }}</div>
        </div>
        <button v-if="currentAvatar" class="btn btn-warning sidebar-button" type="button" @click="unloadAvatar">Unload Avatar</button>
      </div>

      <div class="sidebar-section" id="auth-section">
        <h3>Authentication</h3>
        <div class="form-group">
          <div class="sidebar-label">Username</div>
          <input v-model="username" type="text" @keypress="handleKeypress" />
        </div>
        <div class="form-group">
          <div class="sidebar-password-row">
            <span>Password</span>
            <label class="sidebar-checkbox-label">
              <input type="checkbox" :checked="savePasswordChecked" @change="handleSavePasswordToggle" />
              <span>Save?</span>
            </label>
          </div>
          <input v-model="password" type="password" @keypress="handleKeypress" @input="handlePasswordInput" />
        </div>
        <button class="btn" :class="isAuthenticated && isConnected ? 'btn-danger' : 'btn-success'" type="button" :disabled="loading" @click="handleAuth">
          {{ authButtonLabel }}
        </button>
      </div>

      <div class="sidebar-section sidebar-footer">
        <span class="sidebar-version">v{{ clientVersion || '—' }}</span>
      </div>
    </div>

    <div v-if="route.path === '/'" id="main-view" class="main-content view-transition">
      <div class="header">
        <h1>ARC-OSC Client</h1>
        <p>Real-time OSC communication with VRChat</p>
      </div>
      <div class="tabs">
        <button class="tab active" type="button">My Panels</button>
      </div>
      <div id="panels" class="tab-content active">
        <div class="card">
          <h3>Panel Dashboard</h3>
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
              <div class="panel-stats">
                <div class="panel-stat">
                  <span class="panel-stat-value">{{ panel.connectionCount }}</span>
                  <span class="panel-stat-label">Connections</span>
                </div>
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
            </div>
          </div>
        </div>
      </div>
    </div>
    <router-view v-else v-slot="{ Component }">
      <component :is="Component" :id="routeViewId" class="main-content view-transition" />
    </router-view>

    <VisitorPanel v-if="isAuthenticated && isConnected" />
  </div>

  <!-- Notice toast banners -->
  <div class="notice-container">
    <div
      v-for="notice in notices"
      :key="notice.id"
      class="notice-banner"
      :class="[`notice-${notice.level}`]"
    >
      <div class="notice-content">
        <strong class="notice-title">{{ notice.title }}</strong>
        <span class="notice-body">{{ notice.body }}</span>
      </div>
      <button
        v-if="notice.dismissible"
        class="notice-dismiss"
        type="button"
        @click="removeNotice(notice.id)"
      >×</button>
    </div>
  </div>

  <div v-if="snowEnabled" class="snow-overlay">
    <div v-for="index in 50" :key="index" class="snow"></div>
  </div>

  <!-- Crash report modal — shown after an automatic restart -->
  <CrashReportModal />

  <!-- First-run data folder prompt -->
  <FirstRunDataDirModal />
</template>

<style scoped>
.nav-link {
  display: block;
  width: 100%;
  margin-bottom: 10px;
  font-family: inherit;
  text-align: center;
  text-decoration: none;
  letter-spacing: 0.06em;
  font-weight: 700;
  text-transform: uppercase;
  font-size: 0.85em;
}

.nav-link-with-badge {
  position: relative;
}

.nav-update-dot {
  position: absolute;
  top: 6px;
  right: 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--surface-1, #1a1a1a);
}

.sidebar-footer {
  margin-top: auto;
  padding-top: 8px;
  text-align: center;
}

.sidebar-version {
  font-size: 0.75em;
  color: var(--text-tertiary);
  font-family: var(--font-mono);
  letter-spacing: 0.04em;
}

.sidebar-status-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.sidebar-actions {
  display: flex;
  align-items: center;
}

.runtime-center {
  display: flex;
  justify-content: center;
  gap: 6px;
  margin-bottom: 15px;
}

.runtime-value {
  min-width: 64px;
}

.sidebar-button {
  width: 100%;
  margin-top: 10px;
}

.extras-toggle,
.modules-toggle {
  justify-content: center;
  width: 100%;
  margin-bottom: 10px;
  font-family: inherit;
  letter-spacing: 0.06em;
  font-weight: 700;
  text-transform: uppercase;
  font-size: 0.85em;
}

:deep(.tree-content.expanded) {
  max-height: 1200px;
}

.nested-tree-item {
  margin-top: 5px;
  margin-bottom: 0;
}

.nested-toggle {
  justify-content: flex-start;
}

.avatar-name-sidebar {
  font-weight: bold;
  margin-bottom: 5px;
}

.avatar-id-sidebar {
  font-size: 0.85em;
  color: #bdc3c7;
  word-break: break-all;
}

.sidebar-label {
  margin-bottom: 5px;
  font-weight: bold;
  color: #ecf0f1;
}

.sidebar-password-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 5px;
  font-weight: bold;
  color: #ecf0f1;
}

.sidebar-checkbox-label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-weight: normal;
  font-size: 0.9em;
  cursor: pointer;
}

.sidebar-checkbox-label input {
  width: auto;
  margin: 0;
  padding: 0;
}

/* ── Notice banner toast styles ─────────────────────────────── */
.notice-container {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}

.notice-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 6px;
  min-width: 280px;
  max-width: 360px;
  pointer-events: all;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
  font-size: 0.875rem;
}

.notice-info {
  background: #1e3a5f;
  border-left: 4px solid #3498db;
  color: #ecf0f1;
}

.notice-warn {
  background: #3d2e00;
  border-left: 4px solid #f39c12;
  color: #fde8a4;
}

.notice-error {
  background: #3d0000;
  border-left: 4px solid #e74c3c;
  color: #fadbd8;
}

.notice-content {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
}

.notice-title {
  font-size: 0.9rem;
}

.notice-body {
  opacity: 0.9;
  line-height: 1.4;
}

.notice-dismiss {
  background: none;
  border: none;
  color: inherit;
  font-size: 1.1rem;
  cursor: pointer;
  padding: 0 2px;
  opacity: 0.7;
  line-height: 1;
  flex-shrink: 0;
}

.notice-dismiss:hover {
  opacity: 1;
}

</style>
