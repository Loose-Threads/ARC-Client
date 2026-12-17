<script setup lang="ts">
// Logic lives in the sibling AutoStatusPage.ts factory — keep this block thin.
import { createAutoStatusPageState } from './AutoStatusPage'
const {
  presets,
  schedule,
  settings,
  status,
  localAvatarId,
  confirmedAvatarId,
  createPreset,
  updatePreset,
  testPreset,
  deleteSchedule,
  updateSchedule,
  updateSettings,
  STATUS_TYPES,
  DAY_LABELS,
  activePreset,
  currentStatusType,
  bannerTitle,
  bannerSubtitle,
  newSchedule,
  newDays,
  confirmDeleteId,
  editingScheduleId,
  editingScheduleName,
  telemetryEnabled,
  telemetryBusy,
  isDarkTheme,
  toggleTelemetry,
  onPresetFieldChange,
  toggleDay,
  handleAddSchedule,
  beginDeletePreset,
  executeDelete,
  cancelDelete,
  schedulePreset,
  scheduleStatusType,
  isOvernight,
  startEditScheduleName,
  saveScheduleName
} = createAutoStatusPageState()
</script>

<template>
  <div class="page-view">
    <div class="header">
      <h1>Auto-Status</h1>
      <p>Manage VRChat status presets and scheduling</p>
      <p><b>Note: Please note this feature is experimental in client, It might break.</b></p>
    </div>

    <div class="autostatus-banner">
      <div class="autostatus-banner-left">
        <div class="autostatus-banner-icon">{{ currentStatusType?.icon ?? '\u26AA' }}</div>
        <div>
          <div class="autostatus-banner-title">{{ bannerTitle }}</div>
          <div class="autostatus-banner-subtitle">{{ bannerSubtitle }}</div>
        </div>
      </div>
      <div class="autostatus-banner-right">
        <span v-if="status.externallySet" class="autostatus-badge autostatus-badge-warn">External Status</span>
        <span v-if="status.avatarGuardActive" class="autostatus-badge autostatus-badge-warn">Avatar Guard</span>
        <span class="autostatus-badge" :class="status.vrchatApiAvailable ? 'autostatus-badge-ok' : 'autostatus-badge-err'">{{ status.vrchatApiAvailable ? 'API Ready' : 'API Offline' }}</span>
        <span class="autostatus-badge autostatus-badge-info">OSC: {{ status.lastOscValue ?? 0 }}</span>
      </div>
    </div>

    <div class="card autoinviter-control-card">
      <div class="autoinviter-control-row">
        <button
          type="button"
          class="btn"
          :class="telemetryEnabled ? 'btn-danger' : 'btn-primary'"
          :disabled="telemetryBusy"
          @click="toggleTelemetry"
        >{{ telemetryEnabled ? 'Disable Auto-Status' : 'Enable Auto-Status' }}</button>
        <div class="autostart-toggle-container">
          <span class="autoinviter-control-label">Auto-Status:</span>
          <div
            class="autostart-toggle-slider"
            role="button"
            tabindex="0"
            :aria-disabled="telemetryBusy"
            :title="telemetryEnabled ? 'Click to stop sending join/leave events to ARC-OSC. Events keep collecting locally in arrival order; re-enabling sends the backlog.' : 'Click to start sending join/leave events to ARC-OSC. Any locally-queued backlog is sent first, in order.'"
            @click="toggleTelemetry"
            @keyup.enter="toggleTelemetry"
            @keyup.space.prevent="toggleTelemetry"
          >
            <div class="autostart-toggle-option disabled" :class="{ active: !telemetryEnabled }">Disabled</div>
            <div class="autostart-toggle-option enabled" :class="{ active: telemetryEnabled }">Enabled</div>
          </div>
        </div>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Status Presets</h3>
        <span class="autostatus-section-hint">Configure up to 8 presets triggered by OSC parameter (int 1-8)</span>
      </div>

      <div v-if="presets.length === 0" class="autostatus-presets-empty">
        <div class="autostatus-presets-empty-icon">&#9881;</div>
        <p>No status presets configured yet.</p>
        <p><small>Add a preset to get started with automatic status changes.</small></p>
        <button class="btn btn-primary" @click="createPreset">+ Add Preset</button>
      </div>

      <div v-else class="autostatus-presets-grid">
        <div
          v-for="preset in presets"
          :key="preset.id"
          class="autostatus-preset-card"
          :class="{ 'autostatus-preset-active': status.lastAppliedPresetId === preset.id }"
          :style="{ '--preset-accent': (STATUS_TYPES.find((type) => type.value === preset.statusType)?.color ?? '#888888') }"
        >
          <div class="autostatus-preset-header">
            <div class="autostatus-preset-meta">
              <span class="autostatus-preset-number">{{ preset.id }}</span>
              <span class="autostatus-preset-name-display">{{ preset.name }}</span>
            </div>
            <div class="autostatus-preset-actions">
              <button class="autostatus-icon-btn" title="Test" @click="testPreset(preset.id)">&#9654;</button>
              <button class="autostatus-icon-btn autostatus-icon-btn-danger" title="Delete" @click="beginDeletePreset(preset.id)">&#10005;</button>
            </div>
          </div>

          <div class="autostatus-preset-body">
            <div class="autostatus-field">
              <label>Name</label>
              <input type="text" :value="preset.name" maxlength="24" @change="onPresetFieldChange(preset, 'name', ($event.target as HTMLInputElement).value)" />
            </div>

            <div class="autostatus-field">
              <label>Status Type</label>
              <select :value="preset.statusType ?? ''" @change="onPresetFieldChange(preset, 'statusType', ($event.target as HTMLSelectElement).value)">
                <option v-for="type in STATUS_TYPES" :key="String(type.value)" :value="type.value ?? ''">{{ type.icon }} {{ type.label }}</option>
              </select>
            </div>

            <div class="autostatus-field">
              <label>
                Message
                <small class="autostatus-char-count">{{ (preset.statusMessage || '').length }}/32</small>
              </label>
              <input type="text" :value="preset.statusMessage" maxlength="32" placeholder="Optional status message" @change="onPresetFieldChange(preset, 'statusMessage', ($event.target as HTMLInputElement).value)" />
            </div>
          </div>
        </div>

        <div v-if="presets.length < 8" class="autostatus-preset-add-card" @click="createPreset">
          <span>+ Add Preset</span>
        </div>
      </div>
    </div>

    <div v-if="confirmDeleteId !== null" class="modal-overlay" @click.self="cancelDelete">
      <div class="modal-content">
        <div class="modal-header"><h3>Delete Preset</h3></div>
        <div class="modal-body">
          <p>Delete preset "{{ presets.find((preset) => preset.id === confirmDeleteId)?.name }}"? Schedule entries using it will also be removed.</p>
        </div>
        <div class="modal-footer autostatus-modal-actions">
          <button class="btn btn-secondary" @click="cancelDelete">Cancel</button>
          <button class="btn btn-danger" @click="executeDelete">Delete</button>
        </div>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Schedule Timetable</h3>
        <span class="autostatus-section-hint">Automatically set status based on day and time</span>
      </div>

      <div class="autostatus-schedule-list">
        <div v-if="schedule.length === 0" class="autostatus-schedule-empty">No schedule entries yet. Add one below to automate status changes by time of day.</div>
        <div v-for="entry in schedule" :key="entry.id" class="autostatus-schedule-row" :class="{ 'autostatus-schedule-disabled': !entry.enabled }">
          <div class="autostatus-schedule-color" :style="{ background: scheduleStatusType(entry)?.color ?? '#95a5a6' }"></div>

          <div class="autostatus-schedule-details">
            <div v-if="editingScheduleId === entry.id" class="autostatus-schedule-edit-row">
              <input v-model="editingScheduleName" @blur="saveScheduleName(entry.id)" @keyup.enter="saveScheduleName(entry.id)" @keyup.escape="editingScheduleId = null" />
            </div>
            <div v-else class="autostatus-schedule-name" @click="startEditScheduleName(entry.id, entry.name)">{{ entry.name || 'Untitled' }}</div>
            <div class="autostatus-schedule-time">
              {{ entry.startTime }} — {{ entry.endTime }}
              <small v-if="isOvernight(entry)">(overnight)</small>
            </div>
            <div class="autostatus-schedule-days">{{ entry.daysOfWeek.map((day) => DAY_LABELS[day]).join(', ') }}</div>
            <div class="autostatus-schedule-fallback">
              <label>Status at end:</label>
              <select class="autostatus-fallback-select" :value="entry.fallbackStatusType ?? ''" @change="updateSchedule(entry.id, { fallbackStatusType: ($event.target as HTMLSelectElement).value || null })">
                <option value="">None</option>
                <option v-for="type in STATUS_TYPES.filter((item) => item.value !== null)" :key="String(type.value)" :value="type.value!">{{ type.icon }} {{ type.label }}</option>
              </select>
            </div>
          </div>

          <div class="autostatus-schedule-preset">{{ scheduleStatusType(entry)?.icon ?? '\u26AA' }} {{ schedulePreset(entry)?.name ?? 'Unknown' }}</div>

          <div class="autostatus-schedule-actions">
            <div class="autostatus-toggle" :class="{ 'autostatus-toggle-on': entry.enabled }" @click="updateSchedule(entry.id, { enabled: !entry.enabled })">
              <div class="autostatus-toggle-knob"></div>
            </div>
            <button class="autostatus-icon-btn autostatus-icon-btn-danger" title="Remove" @click="deleteSchedule(entry.id)">&#10005;</button>
          </div>
        </div>
      </div>

      <div class="autostatus-schedule-add card">
        <div class="autostatus-schedule-add-row">
          <div class="autostatus-field">
            <label>Name</label>
            <input v-model="newSchedule.name" type="text" placeholder="Schedule name (optional)" maxlength="32" />
          </div>

          <div class="autostatus-field autostatus-field-days">
            <label>Days</label>
            <div class="autostatus-day-picker">
              <button v-for="(label, index) in DAY_LABELS" :key="index" type="button" class="autostatus-day-btn" :class="{ 'autostatus-day-active': newDays.has(index) }" @click="toggleDay(index)">{{ label }}</button>
            </div>
          </div>

          <div class="autostatus-field">
            <label>Start</label>
            <input v-model="newSchedule.startTime" type="time" />
          </div>

          <div class="autostatus-field">
            <label>End</label>
            <input v-model="newSchedule.endTime" type="time" />
          </div>

          <div class="autostatus-field">
            <label>Preset</label>
            <select v-model.number="newSchedule.presetId">
              <template v-if="presets.length > 0">
                <option v-for="preset in presets" :key="preset.id" :value="preset.id">{{ preset.name }} ({{ STATUS_TYPES.find((type) => type.value === preset.statusType)?.icon ?? '' }} {{ preset.id }})</option>
              </template>
              <option v-else disabled>No presets configured</option>
            </select>
          </div>

          <div class="autostatus-field">
            <label>Status at end of schedule</label>
            <select v-model="newSchedule.fallbackStatusType">
              <option value="">None</option>
              <option v-for="type in STATUS_TYPES.filter((item) => item.value !== null)" :key="String(type.value)" :value="type.value!">{{ type.icon }} {{ type.label }}</option>
            </select>
          </div>

          <div class="autostatus-field autostatus-field-action">
            <button class="btn btn-primary btn-small" :disabled="newDays.size === 0 || presets.length === 0" @click="handleAddSchedule">Add</button>
          </div>
        </div>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Settings</h3>
      </div>

      <div class="card">
        <div class="autostatus-settings-grid">
          <div class="autostatus-field">
            <label>Cooldown (seconds)</label>
            <input type="number" min="5" max="120" :value="settings.cooldownSeconds" @change="updateSettings({ cooldownSeconds: parseInt(($event.target as HTMLInputElement).value, 10) })" />
            <small>Minimum time between status changes</small>
          </div>

          <div class="autostatus-field">
            <label>Time Format</label>
            <select :value="settings.timeFormat" @change="updateSettings({ timeFormat: ($event.target as HTMLSelectElement).value })">
              <option value="24h">24-hour</option>
              <option value="12h">12-hour</option>
            </select>
          </div>

          <div class="autostatus-field">
            <label class="autostatus-override-label">
              <input type="checkbox" :checked="settings.alwaysAllowOverride" @change="updateSettings({ alwaysAllowOverride: ($event.target as HTMLInputElement).checked })" />
              Always allow status override
            </label>
            <small>When enabled, ARC will change your status even if it was set externally (via VRChat website or in-game). When disabled, ARC pauses automatic status changes until the next manual or OSC trigger.</small>
          </div>

          <div class="autostatus-field">
            <label class="autostatus-override-label">
              <input type="checkbox" :checked="settings.returnToInitial" @change="updateSettings({ returnToInitial: ($event.target as HTMLInputElement).checked })" />
              Return to initial status
            </label>
            <small>When enabled, ARC reverts your VRChat status to what it was before ARC made any changes, whenever a schedule ends or you leave a matched location.</small>
          </div>

          <div class="autostatus-field">
            <label>Priority</label>
            <select :value="settings.prioritySource" @change="updateSettings({ prioritySource: ($event.target as HTMLSelectElement).value })">
              <option value="schedule">Schedule</option>
              <option value="manual">Manual</option>
            </select>
            <small>Manual status changes take effect immediately when given priority over the timetable.</small>
          </div>
        </div>

        <div class="autostatus-info-box">
          <strong>OSC Parameters:</strong><br />
          <div class="autostatus-osc-params">
            <div class="autostatus-osc-param">
              <code>/avatar/parameters/ARCOSC/vrc-status/statuspreset</code> <small>(Int, 0-8)</small><br />
              <small>Value 0 = no action. Values 1-8 trigger the corresponding preset.</small>
            </div>
            <div class="autostatus-osc-param">
              <code>/avatar/parameters/ARCOSC/vrc-status</code> <small>(Int, 0-4)</small><br />
              <small>0 = off, 1 = 🔵 Join Me, 2 = 🟢 Online, 3 = 🟠 Ask Me, 4 = 🔴 Do Not Disturb</small>
            </div>
          </div>
          <small>Status changes are blocked for 30 seconds after avatar changes.</small>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Only the rules global.css does not already define live here. Everything
   else (banner, badges, preset cards, schedule rows, fields, day picker,
   toggles, info box) is owned by global.css and already consumes theme
   tokens — duplicating it per page only reintroduces hardcoded light
   colours that win on specificity and fight the active theme. */

.autostatus-preset-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-subtle);
}

.autostatus-preset-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.autostatus-schedule-edit-row input {
  padding: var(--space-1) var(--space-2);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--input-text);
  font-size: var(--font-size-sm);
  color-scheme: dark;
}

.autostatus-modal-actions {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  justify-content: flex-end;
}

.autostatus-override-label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
}

.autostatus-override-label input {
  width: auto;
  margin: 0;
}

.autostatus-badge-toggle {
  cursor: pointer;
  border: none;
  font-weight: 700;
  transition: filter var(--transition-fast), transform 0.1s ease;
}

.autostatus-badge-toggle:hover:not(:disabled) {
  filter: brightness(1.2);
}

.autostatus-badge-toggle:active:not(:disabled) {
  transform: scale(0.97);
}

.autostatus-badge-toggle:disabled {
  cursor: progress;
  opacity: 0.6;
}

@media (max-width: 900px) {
  .autostatus-preset-header {
    align-items: flex-start;
    flex-direction: column;
  }

  .autostatus-preset-actions {
    align-self: flex-end;
  }
}
</style>