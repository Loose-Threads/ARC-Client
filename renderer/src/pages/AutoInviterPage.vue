<script setup lang="ts">
// Logic lives in the sibling AutoInviterPage.ts factory — keep this block thin.
import { createAutoInviterPageState } from './AutoInviterPage'
const {
  config,
  location,
  authenticated,
  currentStatus,
  playerDraft,
  playerInputError,
  isEnabled,
  locationTitle,
  locationSubtitle,
  locationSourceLabel,
  locationBadgeClass,
  locationBadgeLabel,
  listHint,
  bannerTitle,
  bannerSubtitle,
  sortedLog,
  refresh,
  updateConfig,
  setListMode,
  addPlayerId,
  removePlayerId,
  handleClearLog,
  formatTime,
  outcomeLabel
} = createAutoInviterPageState()
</script>

<template>
  <div class="page-view">
    <div class="header">
      <h1>Auto-Inviter</h1>
      <p>Answer VRChat invite requests automatically while you are in a world</p>
      <p><b>Note: Please note this feature is experimental in client, It might break.</b></p>
    </div>

    <div class="autostatus-banner">
      <div class="autostatus-banner-left">
        <div class="autostatus-banner-icon">&#9993;</div>
        <div>
          <div class="autostatus-banner-title">{{ bannerTitle }}</div>
          <div class="autostatus-banner-subtitle">{{ bannerSubtitle }}</div>
        </div>
      </div>
      <div class="autostatus-banner-right">
        <span class="autostatus-badge" :class="locationBadgeClass">{{ locationBadgeLabel }}</span>
        <span class="autostatus-badge" :class="authenticated ? 'autostatus-badge-ok' : 'autostatus-badge-err'">{{ authenticated ? 'API Ready' : 'API Offline' }}</span>
        <button
          type="button"
          class="autostatus-badge autostatus-badge-toggle"
          :class="isEnabled ? 'autostatus-badge-ok' : 'autostatus-badge-warn'"
          @click="updateConfig({ enabled: !isEnabled })"
        >Automation: {{ isEnabled ? 'ON' : 'OFF' }}</button>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Current Instance</h3>
        <span class="autostatus-section-hint">Where ARC will send people when it accepts a request</span>
      </div>

      <div class="card autoinviter-location-card">
        <div class="autoinviter-location-main">
          <div class="autoinviter-location-title">{{ locationTitle }}</div>
          <div class="autoinviter-location-subtitle">{{ locationSubtitle }}</div>
          <div class="autoinviter-location-raw">{{ location.location || 'No instance reported yet' }}</div>
        </div>
        <div class="autoinviter-location-meta">
          <div class="autoinviter-location-meta-row">
            <span>Source</span>
            <strong>{{ locationSourceLabel }}</strong>
          </div>
          <div class="autoinviter-location-meta-row">
            <span>Status</span>
            <strong>{{ currentStatus || 'Unknown' }}</strong>
          </div>
          <button class="btn btn-secondary btn-small" @click="refresh">Refresh</button>
        </div>
      </div>

      <div class="autostatus-info-box">
        <strong>Where this location comes from:</strong><br />
        ARC asks VRChat directly first, then falls back to the game log. A location read only from the game log is marked
        <em>Unconfirmed</em> because a second VRChat window can leave a stale log behind. With
        <em>Require confirmed location</em> on, ARC will not invite anyone from an unconfirmed location.
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Actions</h3>
        <span class="autostatus-section-hint">What ARC does when someone asks to join</span>
      </div>

      <div class="card">
        <div class="autostatus-settings-grid">
          <div class="autostatus-field">
            <label>When someone requests an invite</label>
            <select :value="config.onInviteRequest" @change="updateConfig({ onInviteRequest: ($event.target as HTMLSelectElement).value as any })">
              <option value="off">Do nothing</option>
              <option value="invite">Invite them to my instance</option>
              <option value="decline">Decline the request</option>
            </select>
            <small>A request is someone asking you to invite them. Inviting is the only way to let them in.</small>
          </div>

          <div class="autostatus-field">
            <label>When someone invites me</label>
            <select :value="config.onInvite" @change="updateConfig({ onInvite: ($event.target as HTMLSelectElement).value as any })">
              <option value="off">Do nothing</option>
              <option value="decline">Decline the invite</option>
            </select>
            <small>ARC-Client cannot join an instance on your behalf, so declining is the only automatic option.</small>
          </div>

          <div class="autostatus-field">
            <label class="autostatus-override-label">
              <input type="checkbox" :checked="config.onlyWhenJoinMe" @change="updateConfig({ onlyWhenJoinMe: ($event.target as HTMLInputElement).checked })" />
              Only while my status is "Join Me"
            </label>
            <small>When enabled, ARC only answers requests while your VRChat status is set to Join Me.</small>
          </div>

          <div class="autostatus-field">
            <label class="autostatus-override-label">
              <input type="checkbox" :checked="config.requireConfirmedLocation" @change="updateConfig({ requireConfirmedLocation: ($event.target as HTMLInputElement).checked })" />
              Require confirmed location
            </label>
            <small>Recommended. Stops ARC inviting people to an instance that only exists in a stale game log.</small>
          </div>

          <div class="autostatus-field">
            <label>Cooldown per player (seconds)</label>
            <input type="number" min="0" max="86400" :value="config.cooldownSeconds" @change="updateConfig({ cooldownSeconds: parseInt(($event.target as HTMLInputElement).value, 10) || 0 })" />
            <small>The same player cannot trigger another action until this much time has passed.</small>
          </div>
        </div>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Player Filter</h3>
        <span class="autostatus-section-hint">{{ listHint }}</span>
      </div>

      <div class="card">
        <div class="autoinviter-mode-row">
          <button
            v-for="mode in (['everyone', 'whitelist', 'blacklist'] as const)"
            :key="mode"
            type="button"
            class="autoinviter-mode-btn"
            :class="{ 'autoinviter-mode-active': config.listMode === mode }"
            @click="setListMode(mode)"
          >{{ mode === 'everyone' ? 'Everyone' : mode === 'whitelist' ? 'Whitelist only' : 'Blacklist' }}</button>
        </div>

        <div v-if="config.listMode !== 'everyone'" class="autoinviter-player-add">
          <div class="autostatus-field">
            <label>VRChat user id</label>
            <input v-model="playerDraft" type="text" placeholder="usr_00000000-0000-0000-0000-000000000000" @keyup.enter="addPlayerId" />
          </div>
          <button class="btn btn-primary btn-small" @click="addPlayerId">Add</button>
        </div>
        <div v-if="playerInputError" class="autoinviter-input-error">{{ playerInputError }}</div>

        <div v-if="config.listMode !== 'everyone' && config.playerIds.length > 0" class="autoinviter-chip-list">
          <span v-for="playerId in config.playerIds" :key="playerId" class="autoinviter-chip">
            {{ playerId }}
            <button type="button" class="autoinviter-chip-remove" title="Remove" @click="removePlayerId(playerId)">&#10005;</button>
          </span>
        </div>
        <div v-else-if="config.listMode !== 'everyone'" class="autostatus-schedule-empty">No players in this list yet.</div>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>Activity</h3>
        <span class="autostatus-section-hint">The last 50 things ARC did or chose not to do</span>
        <button class="btn btn-secondary btn-small" :disabled="sortedLog.length === 0" @click="handleClearLog">Clear</button>
      </div>

      <div class="card autoinviter-log-card">
        <div v-if="sortedLog.length === 0" class="autostatus-schedule-empty">Nothing yet. ARC will list every request here with the reason it was answered or skipped.</div>
        <div v-for="entry in sortedLog" :key="entry.id" class="autoinviter-log-row">
          <span class="autoinviter-log-outcome" :class="'autoinviter-log-' + entry.outcome">{{ outcomeLabel(entry.outcome) }}</span>
          <span class="autoinviter-log-kind">{{ entry.kind === 'invite' ? 'Invited me' : 'Asked me' }}</span>
          <span class="autoinviter-log-sender">{{ entry.displayName || entry.userId || 'Unknown' }}</span>
          <span class="autoinviter-log-detail">{{ entry.detail || (entry.outcome === 'invited' ? 'Invited to my instance' : 'Declined') }}</span>
          <span class="autoinviter-log-time">{{ formatTime(entry.at) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
