<template>
  <div class="page-view">
    <div class="header">
      <h1>Whisper Voice Recognition</h1>
      <p>Offline speech recognition via whisper.cpp - utterance-level transcription and voice commands that set OSC parameters</p>
    </div>

    <div class="card">
      <h3>Status</h3>
      <div class="connection-status">
        <span class="status-indicator" :class="statusClass"></span>
        <span>{{ statusText }}</span>
      </div>
      <div class="whisper-action-row">
        <button
          class="btn btn-primary"
          :disabled="busy || isStartingOrPreparing || (!status.enabled && status.modelState !== 'ready')"
          @click="handleToggle"
        >
          {{ toggleButtonLabel }}
        </button>
        <div class="autostart-toggle-container">
          <span class="autostart-label">Auto-start:</span>
          <div class="autostart-toggle-slider" role="button" tabindex="0" :class="{ 'autostart-toggle-disabled': autostartDisabled }" :aria-disabled="autostartDisabled" :title="autostartDisabled ? autostartDisabledReason : ''" @click="handleToggleAutostart" @keyup.enter="handleToggleAutostart" @keyup.space.prevent="handleToggleAutostart">
            <div class="autostart-toggle-option disabled" :class="{ active: !autostart }">Disabled</div>
            <div class="autostart-toggle-option enabled" :class="{ active: autostart }">Enabled</div>
          </div>
        </div>
      </div>
      <p v-if="!status.enabled && status.modelState !== 'ready'" class="whisper-hint-block">
        A speech model is required before starting - download one below.
      </p>
      <div v-if="preflightResult && preflightResult.bundledLibsOk === false" class="whisper-preflight-warning">
        <strong>Native library missing</strong>
        <p>{{ preflightResult.lastError || 'whisper.node could not be located.' }}</p>
        <p v-if="preflightResult.dllPath" class="whisper-preflight-path">Expected at: <code>{{ preflightResult.dllPath }}</code></p>
        <p class="whisper-preflight-hint">Reinstall the application to restore the speech recognition libraries. If the issue persists, open the application log for the underlying DLL error.</p>
      </div>
    </div>

    <div class="card">
      <h3>Live Transcript</h3>
      <div class="whisper-partial" :class="{ active: status.enabled }">
        {{ status.enabled ? 'Listening - utterance will appear when you stop speaking' : 'Engine stopped' }}
      </div>
      <div v-if="transcript.length" class="whisper-transcript">
        <div v-for="entry in transcript" :key="entry.at" class="whisper-transcript-entry" :class="{ dropped: entry.droppedByConfidence }">
          <span class="whisper-transcript-time">{{ timeLabel(entry.at) }}</span>
          <span class="whisper-transcript-text">{{ entry.text }}</span>
          <span class="whisper-transcript-cmd" :class="entry.matchedDirection">
            {{ entry.matchedDirection === 'reverse' ? 'reverse ' : '' }}{{ entry.matchedCommandName }}
          </span>
        </div>
      </div>
      <p v-else class="whisper-empty">Recognized speech will appear here.</p>
      <button v-if="transcript.length" class="btn btn-secondary btn-small whisper-top-gap-small" @click="clearTranscript">Clear</button>
    </div>

    <div class="card">
      <div class="whisper-commands-head">
        <div class="whisper-commands-head-row">
          <h3>Voice Commands</h3>
        </div>
        <p class="whisper-hint">Say the trigger phrase to fire all of a command's OSC parameters at once. Add a reverse phrase to send each parameter's reverse value.</p>
      </div>

      <div v-if="anyDirty" class="whisper-dirty-bar">
        <span>{{ dirtyCount }} command(s) have unsaved changes</span>
        <div class="whisper-dirty-actions">
          <button class="btn btn-primary btn-small" @click="saveAllDirtyBlocks">Save All</button>
          <button class="btn btn-secondary btn-small" @click="showDiscardConfirm = true">Discard</button>
        </div>
      </div>

      <div v-if="showDiscardConfirm" class="whisper-confirm-bar">
        <span>Discard all unsaved changes? Reload from disk?</span>
        <div class="whisper-dirty-actions">
          <button class="btn btn-danger btn-small" @click="discardDirty">Yes, discard</button>
          <button class="btn btn-secondary btn-small" @click="showDiscardConfirm = false">Cancel</button>
        </div>
      </div>

      <div v-if="!hasCommands" class="whisper-empty">
        No commands yet. Click "Add Command" to create one.
      </div>

      <div
        v-for="command in commands"
        :key="command.id"
        class="whisper-command"
        :class="{
          fired: !!firedRecently(command),
          disabled: !command.enabled,
          collapsed: isCollapsed(command.id),
          dirty: isDirty(command.id)
        }"
      >
        <div class="whisper-command-head">
          <button
            class="whisper-collapse-toggle"
            type="button"
            :class="{ expanded: !isCollapsed(command.id) }"
            :title="isCollapsed(command.id) ? 'Expand command' : 'Collapse command'"
            @click="toggleCollapse(command.id)"
          >
            <span class="arrow">&#9656;</span>
          </button>
          <label class="whisper-inline-check whisper-command-enabled">
            <input type="checkbox" v-model="command.enabled" @change="fireInput(command.id)" /> Enabled
          </label>
          <div class="whisper-command-head-fields">
            <input
              type="text"
              v-model="command.name"
              class="whisper-command-name"
              placeholder="Command name"
              @input="fireInput(command.id)"
            />
            <div class="whisper-command-meta">
              <span v-if="firedRecently(command)" class="whisper-fired-badge">Fired ({{ firedRecently(command) }})</span>
              <span v-if="isDirty(command.id)" class="whisper-dirty-badge">{{ isSaving(command.id) ? 'Saving...' : 'Unsaved' }}</span>
            </div>
          </div>
          <select v-model="command.matchType" class="whisper-match-select" @change="fireInput(command.id)">
            <option value="contains">Contains</option>
            <option value="exact">Exact</option>
          </select>
          <select
            class="whisper-mode-select"
            :value="isTimeline(command) ? 'timeline' : 'normal'"
            title="Normal fires every parameter at once. Timeline fires each parameter at its own offset."
            @change="setCommandTimeline(command.id, ($event.target as HTMLSelectElement).value === 'timeline')"
          >
            <option value="normal">Normal</option>
            <option value="timeline">Timeline</option>
          </select>
          <div class="whisper-command-actions">
            <button v-if="isDirty(command.id)" class="btn btn-primary btn-small" :disabled="isSaving(command.id)" @click="saveBlock(command.id)">{{ isSaving(command.id) ? 'Saving...' : 'Save' }}</button>
            <button class="btn btn-secondary btn-small" @click="removeCommand(command)" title="Delete this command">Delete</button>
          </div>
        </div>

        <div class="whisper-command-body" v-show="!isCollapsed(command.id)">
          <div class="whisper-command-fields">
            <div class="form-group">
              <label>Trigger phrase</label>
              <input type="text" v-model="command.phrase" placeholder="e.g. lights on" @input="fireInput(command.id)" />
            </div>
            <div class="form-group">
              <label>Reverse phrase <span class="whisper-hint">(optional - sends reverse values)</span></label>
              <input type="text" v-model="command.reversePhrase" placeholder="e.g. lights off" @input="fireInput(command.id)" />
            </div>
          </div>
          <div class="whisper-field">
            <div v-if="isTimeline(command)" class="whisper-timeline-bar">
              <label class="whisper-timeline-length">
                Length
                <input
                  type="number"
                  class="whisper-timeline-input"
                  min="0"
                  step="500"
                  :value="clampTimelineDuration(command.durationMs)"
                  title="Total timeline length in milliseconds"
                  @change="setCommandDuration(command.id, Number(($event.target as HTMLInputElement).value))"
                />
                <span class="whisper-timeline-unit">ms</span>
              </label>
              <span v-if="timelineTooLong(command)" class="whisper-timeline-warning">
                Above {{ formatDuration(TIMELINE_WARN_MS) }} may cause complications.
              </span>
            </div>
            <div v-if="isTimeline(command)" class="whisper-dopesheet">
              <div class="whisper-dopesheet-head">
                <span class="whisper-dopesheet-title">Dope sheet</span>
                <span class="whisper-hint">Each row is a parameter. The diamond is when it fires; a bar is a gradual ramp.</span>
              </div>
              <div class="whisper-dopesheet-grid">
                <div class="whisper-dopesheet-ruler">
                  <span class="whisper-dopesheet-label"></span>
                  <div class="whisper-dopesheet-ticks">
                    <span v-for="tick in timelineTicks(command)" :key="tick" class="whisper-dopesheet-tick" :style="{ left: `${tick}%` }">{{ formatDuration(Math.round(clampTimelineDuration(command.durationMs) * tick / 100)) }}</span>
                  </div>
                </div>
                <div v-for="(param, paramIndex) in command.parameters" :key="paramIndex" class="whisper-dopesheet-row">
                  <span class="whisper-dopesheet-label" :title="param.address">{{ param.address || 'parameter' }}</span>
                  <div class="whisper-dopesheet-track">
                    <div
                      v-if="param.mode === 'gradual' && (param.type === 'f' || param.type === 'i')"
                      class="whisper-dopesheet-ramp"
                      :style="{ left: `${timelinePercent(command, param)}%`, width: `${rampPercent(command, param)}%` }"
                      :title="`ramp ${formatDuration(clampGradualDuration(param.durationMs))}`"
                    ></div>
                    <div
                      class="whisper-dopesheet-key"
                      :style="{ left: `${timelinePercent(command, param)}%` }"
                      :title="`fires at ${formatDuration(clampTimelineOffset(param.startMs))}`"
                    ></div>
                  </div>
                </div>
              </div>
            </div>
            <table class="whisper-param-table">
              <thead>
                <tr>
                  <th>OSC Address</th>
                  <th>Type</th>
                  <th>Value</th>
                  <th>Reverse value</th>
                  <th>Mode</th>
                  <th>Time</th>
                  <th v-if="isTimeline(command)">Start</th>
                  <th title="Use the number spoken in the utterance instead of the configured value">Spoken</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(param, paramIndex) in command.parameters" :key="paramIndex">
                  <td>
                    <input type="text" v-model="param.address" placeholder="/avatar/parameters/..." @input="fireInput(command.id)" />
                  </td>
                  <td>
                    <select :value="param.type" @change="onParamTypeChange(command.id, paramIndex, ($event.target as HTMLSelectElement).value as WhisperCommandParam['type'])">
                      <option value="f">Float</option>
                      <option value="i">Int</option>
                      <option value="bool">Bool</option>
                      <option value="s">String</option>
                    </select>
                  </td>
                  <td>
                    <select
                      v-if="param.type === 'bool'"
                      :value="param.value ? 'true' : 'false'"
                      @change="onBoolValueChange(command.id, paramIndex, ($event.target as HTMLSelectElement).value === 'true')"
                    >
                      <option value="true">True</option>
                      <option value="false">False</option>
                    </select>
                    <input v-else type="text" v-model="param.value" placeholder="1" @input="fireInput(command.id)" />
                  </td>
                  <td>
                    <select
                      v-if="param.type === 'bool'"
                      :value="reverseBoolDisplay(param)"
                      @change="setReverseBool(command.id, paramIndex, ($event.target as HTMLSelectElement).value)"
                    >
                      <option value="">Auto (inverted)</option>
                      <option value="true">True</option>
                      <option value="false">False</option>
                    </select>
                    <input v-else type="text" v-model="param.reverseValue" placeholder="(optional)" @input="fireInput(command.id)" />
                  </td>
                  <td>
                    <select
                      v-if="param.type === 'f' || param.type === 'i'"
                      :value="param.mode ?? 'normal'"
                      @change="setParamMode(command.id, paramIndex, ($event.target as HTMLSelectElement).value as 'normal' | 'gradual')"
                      title="Normal sends the value in one step. Gradual eases from the opposite value to this one over the time set."
                    >
                      <option value="normal">Normal</option>
                      <option value="gradual">Gradual</option>
                    </select>
                    <span v-else class="whisper-mode-na" title="Only float and int parameters can ramp">—</span>
                  </td>
                  <td>
                    <select
                      v-if="(param.type === 'f' || param.type === 'i') && param.mode === 'gradual'"
                      :value="String(clampGradualDuration(param.durationMs))"
                      @change="setParamDuration(command.id, paramIndex, Number(($event.target as HTMLSelectElement).value))"
                    >
                      <option v-for="ms in GRADUAL_DURATION_OPTIONS" :key="ms" :value="String(ms)">{{ formatDuration(ms) }}</option>
                    </select>
                    <span v-else class="whisper-mode-na">—</span>
                  </td>
                  <td v-if="isTimeline(command)">
                    <input
                      type="number"
                      class="whisper-start-input"
                      min="0"
                      :max="clampTimelineDuration(command.durationMs)"
                      step="100"
                      :value="clampTimelineOffset(param.startMs)"
                      title="Delay before this parameter fires, in milliseconds"
                      @change="setParamStart(command.id, paramIndex, Number(($event.target as HTMLInputElement).value))"
                    />
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      :checked="!!param.useExtractedValue"
                      :disabled="!command.extractValue"
                      title="Use the number spoken in the utterance instead of the configured value"
                      @change="setParamUseExtracted(command.id, paramIndex, ($event.target as HTMLInputElement).checked)"
                    />
                  </td>
                  <td>
                    <button
                      class="btn btn-secondary btn-small whisper-param-remove"
                      type="button"
                      title="Remove this parameter"
                      @click="removeParam(command, paramIndex)"
                    >&times;</button>
                  </td>
                </tr>
              </tbody>
            </table>
            <div class="whisper-add-param-row">
              <button class="btn btn-secondary btn-small" @click="addParam(command)">+ Add Parameter</button>
            </div>
            <div class="whisper-command-options">
              <label class="whisper-inline-check" title="Capture a number from what you said and use it for parameters marked 'Use spoken value'">
                <input type="checkbox" :checked="!!command.extractValue" @change="setCommandExtractValue(command.id, ($event.target as HTMLInputElement).checked)" />
                Use spoken value
              </label>
            </div>
          </div>
        </div>
      </div>

      <div class="whisper-commands-foot">
        <button class="btn btn-primary" @click="addCommand">+ Add Command</button>
      </div>
    </div>
    <div class="card">
      <h3>Spoken Values</h3>
      <p class="whisper-hint">
        Shared by every command that has "Use spoken value" enabled. Say the trigger phrase, then one of these keys.
        Numbers and number words work without a key, so "set my scale to 20" already works; add a key to map a word
        like "big" or "twenty meters" to a number.
      </p>
      <div v-if="spokenValues.length === 0" class="whisper-spoken-empty">
        No keys yet. Add one to map a spoken word to a number.
      </div>
      <div v-for="(entry, entryIndex) in spokenValues" :key="entryIndex" class="whisper-spoken-row">
        <input
          type="text"
          class="whisper-spoken-key"
          placeholder="spoken key (e.g. big)"
          :value="entry.key"
          @input="setSpokenValueKey(entryIndex, ($event.target as HTMLInputElement).value)"
        />
        <input
          type="number"
          class="whisper-spoken-number"
          step="any"
          :value="entry.value"
          @input="setSpokenValueNumber(entryIndex, Number(($event.target as HTMLInputElement).value))"
        />
        <button
          class="btn btn-secondary btn-small whisper-param-remove"
          type="button"
          title="Remove this spoken value"
          @click="removeSpokenValue(entryIndex)"
        >&times;</button>
      </div>
      <div class="whisper-spoken-actions">
        <button class="btn btn-secondary btn-small" type="button" @click="addSpokenValue">+ Add spoken value</button>
        <button class="btn btn-primary btn-small" type="button" @click="saveSpokenValues">Save</button>
      </div>
    </div>
        <div class="card">
      <h3>Audio Input</h3>
      <div class="form-group">
        <label>Microphone</label>
        <select :value="status.inputDeviceId || ''" @change="handleDeviceChange">
          <option value="">System default</option>
          <option v-for="device in devices" :key="device.deviceId" :value="device.deviceId">{{ device.label }}</option>
        </select>
      </div>
      <div class="whisper-meter-wrap">
        <label>Input level</label>
        <div class="whisper-meter">
          <div class="whisper-meter-fill" :class="{ 'gate-open': gateOpen && status.enabled }" :style="{ width: `${inputLevel}%` }"></div>
          <div class="whisper-meter-threshold" :style="{ left: `${Math.max(1, minLevelDraft)}%` }"></div>
        </div>
        <div class="whisper-meter-caption">
          <span>{{ inputLevel }}%</span>
          <span v-if="status.enabled">{{ gateOpen ? 'Gate open - recording' : 'Below threshold - muted' }}</span>
        </div>
      </div>
      <div class="form-group whisper-slider-row">
        <label>Min input level: {{ minLevelDraft }}% <span class="whisper-hint">(Whisper only records above this level; minimum 1% so silence ends an utterance)</span></label>
        <input type="range" min="1" max="100" step="1" v-model.number="minLevelDraft" @change="commitAudioSettings" />
      </div>
      <button class="whisper-advanced-toggle" :class="{ expanded: advancedOpen }" type="button" @click="toggleAdvanced">
        <span class="arrow">&#9656;</span>
        <span>Advanced</span>
      </button>
      <div v-if="advancedOpen" class="whisper-advanced-section">
        <div class="form-group whisper-slider-row">
          <label>Input gain: {{ gainDraft }}% <span class="whisper-hint">(applied live to the mic signal)</span></label>
          <input type="range" min="0" max="300" step="5" v-model.number="gainDraft" @change="commitAudioSettings" />
        </div>
        <div class="form-group whisper-slider-row">
          <label>Min utterance: {{ minUtteranceDraft }} ms <span class="whisper-hint">(utterances shorter than this are dropped as noise blips; default 350 ms)</span></label>
          <input type="range" min="0" max="2000" step="50" v-model.number="minUtteranceDraft" @change="commitAudioSettings" />
        </div>
      </div>
    </div>
    <div class="card">
      <h3>Speech Model</h3>
      <p class="whisper-field-text">{{ modelStateText }}</p>
      <p class="whisper-model-path">{{ status.modelPath ?? 'No model selected' }}</p>
      <div v-if="downloading || downloadProgress?.state === 'error'" class="whisper-progress-block">
        <div class="whisper-progress">
          <div class="whisper-progress-fill" :style="{ width: `${downloadProgress?.percent ?? 0}%` }"></div>
        </div>
        <p class="whisper-progress-label" :class="{ 'whisper-progress-error': downloadProgress?.state === 'error' }">{{ downloadLabel }}</p>
      </div>
      <div class="whisper-action-row">
        <button v-if="canDownloadModel" class="btn btn-primary" :disabled="downloading" @click="downloadModel">Download Tiny English Model (~75 MB)</button>
        <button class="btn btn-secondary" @click="openModelList">Browse All Models</button>
      </div>
      <div class="form-group whisper-top-gap">
        <label>Custom model file <span class="whisper-hint">(absolute path to a single .bin ggml model file)</span></label>
        <div class="whisper-model-dir-row">
          <input type="text" v-model="modelPathDraft" placeholder="C:\path\to\ggml-tiny.en.bin" />
          <button class="btn btn-secondary btn-small" @click="applyModelDir">Apply</button>
          <button v-if="status.modelPath" class="btn btn-secondary btn-small" @click="clearModelPath">Clear</button>
        </div>
        <p v-if="modelDirError" class="whisper-error-text">{{ modelDirError }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// Logic lives in the sibling WhisperPage.ts factory — keep this block thin.
import type { WhisperCommandParam } from '../composables/useWhisper'
import { createWhisperPageState } from './WhisperPage'
const {
  status,
  commands,
  autostart,
  spokenValues,
  transcript,
  inputLevel,
  gateOpen,
  downloadProgress,
  devices,
  lastSavedAt,
  refreshStatus,
  downloadModel,
  toggleCollapse,
  isDirty,
  isSaving,
  clearTranscript,
  fireInput,
  saveBlock,
  busy,
  preflightResult,
  showDiscardConfirm,
  minLevelDraft,
  gainDraft,
  minUtteranceDraft,
  modelDirDraft,
  modelDirError,
  modelPathDraft,
  advancedOpen,
  anyDirty,
  dirtyCount,
  statusClass,
  isStartingOrPreparing,
  statusText,
  toggleButtonLabel,
  modelStateText,
  downloading,
  downloadLabel,
  canDownloadModel,
  hasCommands,
  isCollapsed,
  toggleAdvanced,
  firedRecently,
  timeLabel,
  reverseBoolDisplay,
  GRADUAL_DURATION_OPTIONS,
  TIMELINE_WARN_MS,
  clampGradualDuration,
  clampTimelineDuration,
  clampTimelineOffset,
  formatDuration,
  timelinePercent,
  rampPercent,
  isTimeline,
  timelineTooLong,
  timelineTicks,
  addCommand,
  removeCommand,
  addParam,
  removeParam,
  setParamStart,
  setParamUseExtracted,
  setCommandExtractValue,
  setCommandDuration,
  setCommandTimeline,
  addSpokenValue,
  setSpokenValueKey,
  setSpokenValueNumber,
  removeSpokenValue,
  saveSpokenValues,
  setReverseBool,
  setParamMode,
  setParamDuration,
  onBoolValueChange,
  onParamTypeChange,
  discardDirty,
  saveAllDirtyBlocks,
  handleToggle,
  handleToggleAutostart,
  handleDeviceChange,
  autostartDisabled,
  autostartDisabledReason,
  commitAudioSettings,
  applyModelDir,
  clearModelPath,
  openModelList
} = createWhisperPageState()
</script>

<style scoped>
/* All colours come from the theme tokens in assets/themes.css. The app
   is dark-only and every theme is a dark palette, so there is no
   light-mode counterpart and no body.dark-theme branch to mirror. */
.whisper-action-row {
  margin-top: var(--space-3);
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
  align-items: center;
}
.autostart-label {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-secondary);
}
/* OSC-driven grey-out. `color: inherit` cascades from the theme's text
   token, so the reduced opacity reads correctly in every preset. */
.autostart-toggle-disabled {
  opacity: 0.5;
  cursor: not-allowed;
  pointer-events: none;
}
.whisper-hint-block {
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  margin-top: var(--space-2);
}
.whisper-preflight-warning {
  margin-top: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-warning-soft);
  border: var(--hairline) solid var(--color-warning);
  color: var(--text-primary);
}
.whisper-preflight-warning strong {
  color: var(--color-warning);
  font-size: var(--font-size-sm);
  display: block;
  margin-bottom: var(--space-1);
}
.whisper-preflight-warning p {
  margin: var(--space-1) 0;
  font-size: var(--font-size-sm);
  color: inherit;
}
.whisper-preflight-path {
  font-family: var(--font-mono);
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  word-break: break-all;
}
.whisper-preflight-path code {
  background: var(--surface-wash);
  padding: 1px var(--space-1);
  border-radius: var(--radius-sm);
}
.whisper-preflight-hint {
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  font-style: italic;
}
.whisper-meter-wrap {
  margin: var(--space-3) 0;
}
.whisper-meter-wrap > label {
  display: block;
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-primary);
  margin-bottom: var(--space-1);
}
.whisper-meter {
  position: relative;
  height: 18px;
  border-radius: var(--radius-pill);
  background: var(--surface-wash);
  overflow: hidden;
}
.whisper-meter-fill {
  height: 100%;
  background: var(--border-strong);
  border-radius: var(--radius-pill);
  transition: width 80ms linear;
}
.whisper-meter-fill.gate-open {
  background: var(--color-success);
}
.whisper-meter-threshold {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--color-warning);
}
.whisper-meter-caption {
  display: flex;
  justify-content: space-between;
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  margin-top: var(--space-1);
}
.whisper-slider-row input[type='range'] {
  width: 100%;
  accent-color: var(--accent);
}
.whisper-hint {
  font-weight: 400;
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
}
.whisper-field-text {
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  margin: 0;
}
.whisper-model-path {
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  word-break: break-all;
  margin: var(--space-1) 0 0;
}
.whisper-progress-block {
  margin: var(--space-3) 0;
}
.whisper-progress {
  height: 10px;
  border-radius: var(--radius-pill);
  background: var(--surface-wash);
  overflow: hidden;
}
.whisper-progress-fill {
  height: 100%;
  background: var(--color-success);
  transition: width 100ms linear;
}
.whisper-progress-label {
  font-size: var(--font-size-sm);
  margin: var(--space-1) 0 0;
  color: var(--text-tertiary);
}
.whisper-progress-error {
  color: var(--color-danger);
}
.whisper-top-gap {
  margin-top: var(--space-3);
}
.whisper-top-gap-small {
  margin-top: var(--space-3);
}
.whisper-model-dir-row {
  display: flex;
  gap: var(--space-2);
}
.whisper-model-dir-row input {
  flex: 1;
}
.whisper-error-text {
  font-size: var(--font-size-sm);
  color: var(--color-danger);
  margin: var(--space-1) 0 0;
}
.whisper-partial {
  font-size: var(--font-size-base);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  margin-bottom: var(--space-3);
  font-style: italic;
  color: var(--text-tertiary);
}
.whisper-partial.active {
  color: var(--color-success);
  background: var(--color-success-soft);
  font-style: normal;
}
.whisper-transcript {
  max-height: 300px;
  overflow-y: auto;
  border: var(--hairline) solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-2);
}
.whisper-transcript-entry {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-bottom: var(--hairline) solid var(--border-subtle);
  font-size: var(--font-size-sm);
}
.whisper-transcript-entry:last-child {
  border-bottom: none;
}
.whisper-transcript-entry.dropped {
  opacity: 0.55;
  text-decoration: line-through;
}
.whisper-transcript-time {
  color: var(--text-tertiary);
  font-family: var(--font-mono);
  font-size: var(--font-size-sm);
  min-width: 70px;
}
.whisper-transcript-text {
  /* Not flex:1 — growing the text pushes the matched-command badge to the far
     right edge, which read as if the success text belonged to the wrong entry.
     Let it size to content so the badge sits immediately after the words. */
  flex: 0 1 auto;
  min-width: 0;
  color: var(--text-primary);
}
.whisper-transcript-cmd {
  flex: 0 0 auto;
  color: var(--color-success);
  font-size: var(--font-size-sm);
  font-weight: 600;
}
.whisper-transcript-cmd.reverse {
  color: var(--color-warning);
}
.whisper-empty {
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  text-align: center;
  padding: var(--space-4);
}
.whisper-commands-head-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-1);
}
.whisper-commands-head h3 {
  margin: 0;
}
.whisper-commands-head p {
  margin: 0 0 var(--space-3);
}
.whisper-dirty-bar,
.whisper-confirm-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-3);
  font-size: var(--font-size-sm);
}
.whisper-dirty-bar {
  background: var(--color-warning-soft);
  border: var(--hairline) solid var(--color-warning);
  color: var(--color-warning);
}
.whisper-confirm-bar {
  background: var(--color-danger-soft);
  border: var(--hairline) solid var(--color-danger);
  color: var(--color-danger);
}
.whisper-dirty-actions {
  display: flex;
  gap: var(--space-2);
}
.whisper-command {
  border: var(--hairline) solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: var(--space-3);
  margin-bottom: var(--space-3);
  background: var(--surface-2);
  transition: border-color var(--transition-fast), background-color var(--transition-fast);
}
.whisper-command.fired {
  border-color: var(--color-success);
  background: var(--color-success-soft);
}
.whisper-command.disabled {
  opacity: 0.55;
}
.whisper-command.collapsed .whisper-command-body {
  display: none;
}
.whisper-command.dirty {
  border-color: var(--color-warning);
}
.whisper-command-head {
  display: flex;
  gap: var(--space-3);
  align-items: center;
  margin-bottom: var(--space-2);
}
.whisper-command-head-fields {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.whisper-command-name {
  font-weight: 600;
  font-size: var(--font-size-base);
}
/* Bare inputs/selects in the command head + param table sit outside
   .form-group, so they miss the global form styling and would render as
   default browser controls. Mirror the .form-group tokens here so they
   follow the active theme instead of a fixed palette. */
.whisper-command-head input[type='text'],
.whisper-command-head select,
.whisper-param-table input,
.whisper-param-table select,
.whisper-spoken-row input {
  border: 2px solid var(--input-border);
  border-radius: var(--radius-sm);
  font-family: var(--font-sans);
  background: var(--input-bg);
  color: var(--input-text);
  transition: border-color var(--transition-fast), background-color var(--transition-base);
}
.whisper-command-head input[type='text'],
.whisper-command-head select,
.whisper-spoken-row input {
  padding: var(--space-2) var(--space-3);
  font-size: var(--font-size-sm);
}
.whisper-command-head input[type='text']::placeholder,
.whisper-param-table input::placeholder,
.whisper-spoken-row input::placeholder {
  color: var(--input-placeholder);
}
.whisper-command-head input[type='text']:focus,
.whisper-command-head select:focus,
.whisper-param-table input:focus,
.whisper-param-table select:focus,
.whisper-spoken-row input:focus {
  outline: none;
  border-color: var(--input-focus-border);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.whisper-command-head .whisper-command-name {
  width: 100%;
}
.whisper-command-head .whisper-match-select {
  width: auto;
  min-width: 110px;
}
/* Collapse/expand chevron on each command card — mirrors the sidebar
   Modules tree-toggle (App.vue) so the interaction feels consistent. */
.whisper-collapse-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 26px;
  padding: 0;
  background: none;
  border: none;
  cursor: pointer;
  color: var(--text-secondary);
  transition: color var(--transition-fast), transform var(--transition-fast);
}
.whisper-collapse-toggle:hover {
  color: var(--text-primary);
}
.whisper-collapse-toggle .arrow {
  display: inline-block;
  font-size: var(--font-size-sm);
  line-height: 1;
  transform: rotate(90deg);
  transition: transform var(--transition-fast);
}
.whisper-collapse-toggle:not(.expanded) .arrow {
  transform: rotate(0deg);
}
/* Advanced settings section under the Audio Input card — same chevron
   language as the command collapse toggles. */
.whisper-advanced-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin: var(--space-2) 0 var(--space-1);
  padding: 0;
  background: none;
  border: none;
  cursor: pointer;
  font-size: var(--font-size-sm);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-secondary);
  transition: color var(--transition-fast);
}
.whisper-advanced-toggle:hover {
  color: var(--text-primary);
}
.whisper-advanced-toggle .arrow {
  display: inline-block;
  font-size: var(--font-size-sm);
  line-height: 1;
  transform: rotate(90deg);
  transition: transform var(--transition-fast);
}
.whisper-advanced-toggle:not(.expanded) .arrow {
  transform: rotate(0deg);
}
.whisper-advanced-section {
  border-left: 2px solid var(--border-default);
  padding-left: var(--space-3);
  margin: var(--space-2) 0 var(--space-1) var(--space-1);
}
.whisper-command-meta {
  display: flex;
  gap: var(--space-2);
  font-size: var(--font-size-sm);
}
.whisper-fired-badge {
  color: var(--color-success);
  font-weight: 600;
}
.whisper-dirty-badge {
  color: var(--color-warning);
  font-weight: 600;
}
.whisper-inline-check {
  font-size: var(--font-size-sm);
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--text-secondary);
}
.whisper-inline-check input[type='checkbox'] {
  accent-color: var(--accent);
}
.whisper-command-actions {
  display: flex;
  gap: var(--space-2);
}
.whisper-command-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.whisper-field {
  margin-top: var(--space-2);
}
.whisper-param-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-sm);
}
.whisper-param-table th,
.whisper-param-table td {
  border: var(--hairline) solid var(--border-subtle);
  padding: var(--space-1) var(--space-2);
  text-align: left;
}
.whisper-param-table th {
  background: var(--surface-3);
  color: var(--text-secondary);
  font-weight: 600;
}
.whisper-param-table input,
.whisper-param-table select {
  width: 100%;
  font-size: var(--font-size-sm);
  padding: var(--space-2);
}
/* Placeholder for a cell that does not apply to this parameter type. */
.whisper-mode-na {
  display: block;
  padding: var(--space-2);
  color: var(--text-tertiary);
  text-align: center;
}
.whisper-add-param-row {
  margin-top: var(--space-2);
}
.whisper-param-remove {
  padding: var(--space-1) var(--space-2);
  line-height: 1;
  font-size: var(--font-size-md);
}
.whisper-start-input {
  width: 90px;
}
.whisper-command-options {
  display: flex;
  gap: var(--space-4);
  align-items: center;
  flex-wrap: wrap;
  margin-top: var(--space-2);
}
.whisper-command-enabled {
  flex-shrink: 0;
}
.whisper-mode-select {
  width: auto;
  min-width: 110px;
}
.whisper-timeline-bar {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-bottom: var(--space-2);
}
.whisper-timeline-length {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
}
.whisper-timeline-input {
  width: 110px;
}
.whisper-timeline-unit {
  color: var(--text-tertiary);
}
.whisper-timeline-warning {
  font-size: var(--font-size-sm);
  color: var(--color-warning);
}
.whisper-dopesheet {
  margin-bottom: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  border: var(--hairline) solid var(--border-subtle);
}
.whisper-dopesheet-head {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-bottom: var(--space-2);
}
.whisper-dopesheet-title {
  font-size: var(--font-size-sm);
  font-weight: 600;
  color: var(--text-secondary);
}
.whisper-dopesheet-grid {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.whisper-dopesheet-ruler,
.whisper-dopesheet-row {
  display: grid;
  grid-template-columns: 180px 1fr;
  align-items: center;
  gap: var(--space-2);
}
.whisper-dopesheet-label {
  font-size: var(--font-size-xs);
  color: var(--text-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.whisper-dopesheet-ticks {
  position: relative;
  height: 14px;
}
.whisper-dopesheet-tick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  font-size: 10px;
  color: var(--text-tertiary);
  white-space: nowrap;
}
.whisper-dopesheet-track {
  position: relative;
  height: 18px;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  border: var(--hairline) solid var(--border-subtle);
}
.whisper-dopesheet-ramp {
  position: absolute;
  top: 50%;
  height: 4px;
  transform: translateY(-50%);
  border-radius: 2px;
  background: var(--color-success);
  opacity: 0.7;
}
.whisper-dopesheet-key {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  transform: translate(-50%, -50%) rotate(45deg);
  background: var(--accent);
  border-radius: 2px;
}
.whisper-spoken-empty {
  font-size: var(--font-size-sm);
  color: var(--text-tertiary);
  margin-bottom: var(--space-2);
}
.whisper-spoken-row {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  margin-bottom: var(--space-2);
}
.whisper-spoken-key {
  flex: 1;
}
.whisper-spoken-number {
  width: 110px;
}
.whisper-spoken-actions {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.whisper-commands-foot {
  margin-top: var(--space-3);
}
</style>
