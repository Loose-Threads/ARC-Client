<script setup lang="ts">
// Logic lives in the sibling SettingsPage.ts factory — keep this block thin.
import { createSettingsPageState } from './SettingsPage'
import MarkdownBlock from '../components/MarkdownBlock.vue'
const {
  serverUrl,
  activeServer,
  logLevel,
  switchToServer,
  forceMemoryCleanup,
  clearDebugLogs,
  customUrl,
  pendingLogLevel,
  debugStats,
  memoryStats,
  handleCustomServer,
  handleUpdateApplicationSettings,
  loadDebugStats,
  loadMemoryStats,
  forcedOscMode,
  forcedOscModeError,
  setForcedOscMode,
  appearance,
  PRESET_OPTIONS,
  DENSITY_OPTIONS,
  FONT_SCALE_OPTIONS,
  accentInput,
  radiusInput,
  handlePresetChange,
  handleDensityChange,
  handleFontScaleChange,
  handleAccentChange,
  handleResetAccent,
  handleRadiusChange,
  handleReducedMotionChange,
  updaterStatus,
  updaterBusy,
  updaterHasUpdate,
  updaterCanCheck,
  updaterProgressLabel,
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  openReleaseNotes,
  loadReleaseHistory,
  patchNotesOpen,
  togglePatchNotes,
  formatReleaseDate,
  releaseHistory,
  releaseHistoryLoading,
  releaseHistoryError,
  handleUpdateChannelChange,
  dataDir,
  dataDirBusy,
  dataDirMessage,
  handleChooseDataDir,
  handleOpenDataDir,
  notificationsStatus,
  notificationsAutostart,
  notificationLogs,
  notificationLogOpen,
  notificationTestMessage,
  toggleNotifications,
  toggleNotificationsAutostart,
  toggleNotificationSource,
  toggleNotificationTarget,
  toggleOvrOption,
  handleNotificationSlider,
  handleNotificationPort,
  sendNotificationTest,
  notificationTargetLabel,
  notificationStatusText,
  notificationStatusClass,
  notificationIcon,
  notificationTime
} = createSettingsPageState()
</script>

<template>
  <div class="page-view">
    <div class="header">
      <h1>Settings</h1>
      <p>Configure your ARC-OSC Client settings</p>
    </div>

    <div class="card">
      <h3>Appearance</h3>
      <p class="description-text">Customize the look and feel of the application. Changes apply instantly.</p>

      <div class="form-group">
        <label for="theme-preset">Theme Preset</label>
        <select id="theme-preset" :value="appearance.preset" @change="handlePresetChange">
          <option v-for="opt in PRESET_OPTIONS" :key="opt.value" :value="opt.value">
            {{ opt.label }} — {{ opt.description }}
          </option>
        </select>
      </div>

      <div class="form-group">
        <label for="theme-density">Density</label>
        <select id="theme-density" :value="appearance.density" @change="handleDensityChange">
          <option v-for="opt in DENSITY_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <small>Adjusts spacing and padding throughout the app.</small>
      </div>

      <div class="form-group">
        <label for="theme-fontscale">Font Size</label>
        <select id="theme-fontscale" :value="appearance.fontScale" @change="handleFontScaleChange">
          <option v-for="opt in FONT_SCALE_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <small>Scales all text proportionally.</small>
      </div>

      <div class="form-group">
        <label for="theme-accent">Accent Color</label>
        <div style="display: flex; align-items: center; gap: 10px;">
          <input
            id="theme-accent"
            type="color"
            :value="accentInput || '#3498db'"
            style="width: 56px; height: 36px; padding: 2px; cursor: pointer;"
            @input="handleAccentChange"
          />
          <input
            type="text"
            :value="accentInput"
            placeholder="#3498db"
            style="flex: 1; max-width: 200px;"
            @input="handleAccentChange"
          />
          <button type="button" class="btn btn-secondary btn-small" @click="handleResetAccent">Use Preset</button>
        </div>
        <small>Overrides the preset accent. Click "Use Preset" to restore.</small>
      </div>

      <div class="form-group">
        <label for="theme-radius">Corner Radius ({{ Math.round(radiusInput * 100) }}%)</label>
        <input
          id="theme-radius"
          type="range"
          min="0"
          max="2"
          step="0.05"
          :value="radiusInput"
          @input="handleRadiusChange"
        />
        <small>Multiplies the preset's corner roundness.</small>
      </div>

      <div class="form-group">
        <label class="toggle-inline">
          <input type="checkbox" :checked="appearance.reducedMotion" @change="handleReducedMotionChange" />
          <span>Reduce motion (disable animations/transitions)</span>
        </label>
      </div>
    </div>

    <div class="card">
      <h3>Updates</h3>
      <p class="description-text">
        ARC-OSC Client updates itself from GitHub Releases. You are running
        <strong> v{{ updaterStatus.currentVersion || '—' }}</strong>.
      </p>

      <div class="form-group">
        <label for="update-channel">Release Channel</label>
        <select id="update-channel" :value="updaterStatus.channel" @change="handleUpdateChannelChange">
          <option value="stable">Stable — tested releases</option>
          <option value="beta">Beta — early builds, may be unstable</option>
        </select>
        <small>Beta builds are published as prereleases and can change behaviour without notice.</small>
      </div>

      <div class="update-status-row">
        <span class="update-state" :class="`update-state-${updaterStatus.state}`">
          <template v-if="updaterStatus.state === 'checking'">Checking for updates…</template>
          <template v-else-if="updaterStatus.state === 'available'">
            Version {{ updaterStatus.availableVersion }} is available
          </template>
          <template v-else-if="updaterStatus.state === 'downloading'">
            Downloading {{ updaterProgressLabel }}
          </template>
          <template v-else-if="updaterStatus.state === 'downloaded'">
            Version {{ updaterStatus.availableVersion }} is ready to install
          </template>
          <template v-else-if="updaterStatus.state === 'up-to-date'">You are up to date</template>
          <template v-else-if="updaterStatus.state === 'error'">
            {{ updaterStatus.message || 'Update failed' }}
          </template>
          <template v-else-if="updaterStatus.state === 'unsupported'">
            {{ updaterStatus.message || 'Updates are only available in an installed build' }}
          </template>
          <template v-else>Not checked yet</template>
        </span>
      </div>

      <div v-if="updaterStatus.state === 'downloading'" class="update-progress">
        <div class="update-progress-bar" :style="{ width: `${updaterStatus.percent}%` }"></div>
      </div>

      <div class="settings-action-row">
        <button
          class="btn btn-secondary"
          type="button"
          :disabled="!updaterCanCheck"
          @click="checkForUpdates"
        >
          {{ updaterBusy && updaterStatus.state === 'checking' ? 'Checking…' : 'Check for updates' }}
        </button>
        <button
          v-if="updaterStatus.state === 'available'"
          class="btn btn-primary"
          type="button"
          :disabled="updaterBusy"
          @click="downloadUpdate"
        >
          Download and install
        </button>
        <button
          v-if="updaterStatus.state === 'downloaded'"
          class="btn btn-primary"
          type="button"
          @click="installUpdate"
        >
          Restart and install
        </button>
        <button
          v-if="updaterHasUpdate"
          class="btn btn-secondary"
          type="button"
          @click="openReleaseNotes"
        >
          Release notes
        </button>
      </div>

      <!-- Patch notes: what changed across versions, readable in the client. -->
      <div class="patch-notes">
        <button
          class="patch-notes-toggle"
          type="button"
          :aria-expanded="patchNotesOpen"
          @click="togglePatchNotes"
        >
          <span class="patch-notes-chevron" :class="{ open: patchNotesOpen }">›</span>
          <span>What's new</span>
          <span class="patch-notes-hint">changes across versions</span>
        </button>

        <div v-if="patchNotesOpen" class="patch-notes-body">
          <p v-if="releaseHistoryLoading" class="patch-notes-muted">Loading release notes…</p>
          <p v-else-if="releaseHistoryError" class="patch-notes-error">{{ releaseHistoryError }}</p>
          <p v-else-if="releaseHistory.length === 0" class="patch-notes-muted">
            No release notes available.
          </p>
          <ol v-else class="patch-notes-list">
            <li v-for="release in releaseHistory" :key="release.version" class="patch-notes-entry">
              <div class="patch-notes-head">
                <span class="patch-notes-version">v{{ release.version }}</span>
                <span v-if="release.prerelease" class="patch-notes-badge">beta</span>
                <span
                  v-if="release.version === updaterStatus.currentVersion"
                  class="patch-notes-badge current"
                >you are here</span>
                <span v-if="release.publishedAt" class="patch-notes-date">
                  {{ formatReleaseDate(release.publishedAt) }}
                </span>
              </div>
              <MarkdownBlock v-if="release.notes" :source="release.notes" class="patch-notes-text" />
              <p v-else class="patch-notes-muted">No notes were published for this release.</p>
            </li>
          </ol>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>Data Folder</h3>
      <p class="description-text">
        Your settings, database, logs and downloaded models live here. Moving it keeps your profile —
        the client copies the data and restarts.
      </p>
      <div class="form-group">
        <label>Current location</label>
        <div class="data-dir-row">
          <code class="data-dir-path">{{ dataDir || 'Resolving…' }}</code>
          <button class="btn btn-secondary btn-small" type="button" @click="handleOpenDataDir">Open</button>
        </div>
      </div>
      <button class="btn btn-secondary" type="button" :disabled="dataDirBusy" @click="handleChooseDataDir">
        {{ dataDirBusy ? 'Choosing…' : 'Change data folder…' }}
      </button>
      <small v-if="dataDirMessage">{{ dataDirMessage }}</small>
    </div>

    <div class="card">
      <h3>Notifications</h3>
      <p class="description-text">
        Send app notifications to a VR overlay. Enable either target or both — each connects
        independently and reconnects when you launch the overlay app.
      </p>
      <div class="connection-status">
        <span class="status-indicator" :class="notificationStatusClass()"></span>
        <span>{{ notificationStatusText() }}</span>
      </div>
      <div class="notif-action-row">
        <button class="btn btn-primary" type="button" @click="toggleNotifications">
          {{ notificationsStatus.enabled ? 'Stop' : 'Start' }}
        </button>
        <div class="autostart-toggle-container">
          <span class="autostart-label">Auto-start:</span>
          <div class="autostart-toggle-slider" role="button" tabindex="0" @click="toggleNotificationsAutostart" @keyup.enter="toggleNotificationsAutostart" @keyup.space.prevent="toggleNotificationsAutostart">
            <div class="autostart-toggle-option disabled" :class="{ active: !notificationsAutostart }">Disabled</div>
            <div class="autostart-toggle-option enabled" :class="{ active: notificationsAutostart }">Enabled</div>
          </div>
        </div>
      </div>

      <h4 class="notif-section-title">Targets</h4>
      <div class="notif-target">
        <label class="notif-check">
          <input type="checkbox" :checked="notificationsStatus.config.xsOverlay.enabled" @change="toggleNotificationTarget('xsOverlay')" />
          <span>XSOverlay</span>
        </label>
        <span class="notif-target-state" :class="{ connected: notificationsStatus.targets.xsOverlay.connected }">
          {{ notificationTargetLabel('xsOverlay') }}
        </span>
        <div class="notif-target-actions">
          <label class="notif-port">
            Port
            <input type="number" min="1" max="65535" :value="notificationsStatus.config.xsOverlay.port" @change="(e: Event) => handleNotificationPort('xsOverlay', e)" />
          </label>
          <button class="btn btn-secondary btn-small" type="button" :disabled="!notificationsStatus.targets.xsOverlay.connected" @click="sendNotificationTest('xsOverlay')">Test</button>
        </div>
      </div>
      <div class="notif-target">
        <label class="notif-check">
          <input type="checkbox" :checked="notificationsStatus.config.ovrToolkit.enabled" @change="toggleNotificationTarget('ovrToolkit')" />
          <span>OVR Toolkit</span>
        </label>
        <span class="notif-target-state" :class="{ connected: notificationsStatus.targets.ovrToolkit.connected }">
          {{ notificationTargetLabel('ovrToolkit') }}
        </span>
        <div class="notif-target-actions">
          <label class="notif-port">
            Port
            <input type="number" min="1" max="65535" :value="notificationsStatus.config.ovrToolkit.port" @change="(e: Event) => handleNotificationPort('ovrToolkit', e)" />
          </label>
          <button class="btn btn-secondary btn-small" type="button" :disabled="!notificationsStatus.targets.ovrToolkit.connected" @click="sendNotificationTest('ovrToolkit')">Test</button>
        </div>
        <div class="notif-suboptions">
          <label class="notif-check">
            <input type="checkbox" :checked="notificationsStatus.config.ovrToolkit.wristNotification" @change="toggleOvrOption('wristNotification')" />
            <span>Also show on wristwatch (stays until dismissed)</span>
          </label>
          <label class="notif-check">
            <input type="checkbox" :checked="notificationsStatus.config.ovrToolkit.batteryReports" @change="toggleOvrOption('batteryReports')" />
            <span>Report OscGoesBrrr device batteries to wristwatch</span>
          </label>
        </div>
      </div>
      <small v-if="notificationTestMessage">{{ notificationTestMessage }}</small>

      <h4 class="notif-section-title">Notify me about</h4>
      <div class="notif-sources">
        <label class="notif-check">
          <input type="checkbox" :checked="notificationsStatus.config.sources.panelConnections" @change="toggleNotificationSource('panelConnections')" />
          <span>Panel connections &amp; disconnections</span>
        </label>
        <label class="notif-check">
          <input type="checkbox" :checked="notificationsStatus.config.sources.avatarChanges" @change="toggleNotificationSource('avatarChanges')" />
          <span>Avatar changes</span>
        </label>
        <label class="notif-check">
          <input type="checkbox" :checked="notificationsStatus.config.sources.serverNotices" @change="toggleNotificationSource('serverNotices')" />
          <span>Server notices from staff</span>
        </label>
      </div>
      <small class="notif-hint">
        Visitor alerts are chosen per panel on the main dashboard, not here —
        tick "Notify on connect" on the panel you want to hear about.
      </small>

      <h4 class="notif-section-title">Popup settings</h4>
      <p class="description-text">Duration, opacity and volume apply to XSOverlay. OVR Toolkit controls its own popup appearance.</p>
      <div class="notif-slider-row">
        <label>Duration</label>
        <input type="range" min="1" max="15" step="0.5" :value="notificationsStatus.config.timeout" @change="(e: Event) => handleNotificationSlider('timeout', e)" />
        <span class="notif-slider-value">{{ notificationsStatus.config.timeout }}s</span>
      </div>
      <div class="notif-slider-row">
        <label>Opacity</label>
        <input type="range" min="0.1" max="1" step="0.05" :value="notificationsStatus.config.opacity" @change="(e: Event) => handleNotificationSlider('opacity', e)" />
        <span class="notif-slider-value">{{ Math.round(notificationsStatus.config.opacity * 100) }}%</span>
      </div>
      <div class="notif-slider-row">
        <label>Volume</label>
        <input type="range" min="0" max="1" step="0.05" :value="notificationsStatus.config.volume" @change="(e: Event) => handleNotificationSlider('volume', e)" />
        <span class="notif-slider-value">{{ Math.round(notificationsStatus.config.volume * 100) }}%</span>
      </div>

      <button class="notif-log-toggle" :class="{ expanded: notificationLogOpen }" type="button" @click="notificationLogOpen = !notificationLogOpen">
        <span class="arrow">&#9656;</span>
        <span>Recent notifications ({{ notificationLogs.length }})</span>
      </button>
      <div v-if="notificationLogOpen" class="notif-log">
        <p v-if="notificationLogs.length === 0" class="notif-empty">No notifications yet.</p>
        <div v-for="entry in notificationLogs" :key="entry.id" class="notif-entry">
          <span class="notif-entry-icon">{{ notificationIcon(entry.type) }}</span>
          <div class="notif-entry-body">
            <div class="notif-entry-text">{{ entry.content }}</div>
            <div class="notif-entry-meta">
              {{ notificationTime(entry) }}
              <span v-if="entry.delivered && entry.delivered.length"> &middot; {{ entry.delivered.join(', ') }}</span>
              <span v-else> &middot; not delivered</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>Server Configuration</h3>
      <div class="form-group">
        <label>Quick Server Selection</label>
        <div class="settings-server-buttons">
          <button class="btn" :class="activeServer === 'live' ? 'btn-primary server-btn-active' : 'btn-primary'" type="button" @click="switchToServer('live')">ARC-Live</button>
          <button class="btn" :class="activeServer === 'beta' ? 'btn-secondary server-btn-active' : 'btn-secondary'" type="button" @click="switchToServer('beta')">ARC-Beta</button>
          <button class="btn" :class="activeServer === 'custom' ? 'btn-warning server-btn-active' : 'btn-warning'" type="button" @click="switchToServer('custom')">Custom (Dev)</button>
        </div>
        <div id="current-server-status" class="server-status-box">
          <strong>Current Server:</strong>
          <span>{{ activeServer === 'live' ? 'ARC-Live' : activeServer === 'beta' ? 'ARC-Beta' : 'Custom (Dev)' }}</span>
        </div>
      </div>
      <div class="form-group">
        <label for="server-url-settings">WebSocket Server URL</label>
        <input id="server-url-settings" v-model="customUrl" type="text" @keypress.enter="handleCustomServer" />
        <small>Use Quick Server Selection above for Live/Beta. Manual entry only for custom dev servers.</small>
      </div>
      <button class="btn btn-primary" type="button" @click="handleCustomServer">Apply Custom Server URL</button>
    </div>

    <div class="card">
      <h3>Application Settings</h3>
      <div class="form-group">
        <label for="log-level">Log Level</label>
        <select id="log-level" v-model="pendingLogLevel">
          <option value="info">Info</option>
          <option value="warn">Warning</option>
          <option value="error">Error</option>
        </select>
      </div>
      <button class="btn btn-primary" type="button" @click="handleUpdateApplicationSettings">Update Application Settings</button>
    </div>

    <div class="card">
      <h3>Diagnostics</h3>
      <div class="settings-action-row">
        <button class="btn btn-secondary" type="button" @click="loadDebugStats">Load Debug Stats</button>
        <button class="btn btn-secondary" type="button" @click="loadMemoryStats">Load Memory Stats</button>
        <button class="btn btn-warning" type="button" @click="forceMemoryCleanup">Force Memory Cleanup</button>
        <button class="btn btn-danger" type="button" @click="clearDebugLogs">Clear Debug Logs</button>
      </div>
      <div v-if="debugStats" class="stats-box">
        <h4>Debug Stats</h4>
        <pre>{{ JSON.stringify(debugStats, null, 2) }}</pre>
      </div>
      <div v-if="memoryStats" class="stats-box">
        <h4>Memory Stats</h4>
        <pre>{{ JSON.stringify(memoryStats, null, 2) }}</pre>
      </div>

      <div class="form-group diagnostics-forced-osc">
        <label class="toggle-inline" for="forced-osc-mode">
          <input
            id="forced-osc-mode"
            type="checkbox"
            :checked="forcedOscMode"
            @change="setForcedOscMode(($event.target as HTMLInputElement).checked)"
          />
          <span>Forced OSC Mode — use direct VRChat ports (disable OSCQuery)</span>
        </label>
        <small class="diagnostics-hint">
          Sends to VRChat on port 9000 and receives on the Legacy Incoming OSC Port
          configured on the OSC page. OSCQuery discovery and advertisement are turned
          off. This can conflict with other OSC apps that already hold the receive
          port; ARC will refuse to enable if the port is taken.
        </small>
        <p v-if="forcedOscModeError" class="diagnostics-error">{{ forcedOscModeError }}</p>
      </div>
    </div>
  </div>
</template>
