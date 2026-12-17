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
  userSearchQuery,
  userSearchResults,
  userSearchBusy,
  userSearchError,
  friends,
  friendsLoaded,
  friendsBusy,
  friendsError,
  filteredFriends,
  friendsSummary,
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
  addUserFromSearch,
  handleSearchInput,
  clearSearch,
  runLoadFriends,
  removePlayerId,
  handleClearLog,
  formatTime,
  outcomeLabel,
  playerLabel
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
      </div>
    </div>

    <div class="card autoinviter-control-card">
      <div class="autoinviter-control-row">
        <button
          type="button"
          class="btn"
          :class="isEnabled ? 'btn-danger' : 'btn-primary'"
          @click="updateConfig({ enabled: !isEnabled })"
        >{{ isEnabled ? 'Disable Auto-Inviter' : 'Enable Auto-Inviter' }}</button>
        <div class="autostart-toggle-container">
          <span class="autoinviter-control-label">Auto-Inviter:</span>
          <div
            class="autostart-toggle-slider"
            role="button"
            tabindex="0"
            @click="updateConfig({ enabled: !isEnabled })"
            @keyup.enter="updateConfig({ enabled: !isEnabled })"
            @keyup.space.prevent="updateConfig({ enabled: !isEnabled })"
          >
            <div class="autostart-toggle-option disabled" :class="{ active: !isEnabled }">Disabled</div>
            <div class="autostart-toggle-option enabled" :class="{ active: isEnabled }">Enabled</div>
          </div>
        </div>
      </div>
    </div>

    <div class="autoinviter-layout">
      <div class="autoinviter-column">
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

      <div class="autoinviter-column">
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
            <h3>Players</h3>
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

            <template v-if="config.listMode !== 'everyone'">
              <div class="autoinviter-picker">
                <div class="autoinviter-picker-search">
                  <label>Search VRChat users</label>
                  <div class="autoinviter-search-row">
                    <input
                      v-model="userSearchQuery"
                      type="text"
                      placeholder="Start typing a display name…"
                      @input="handleSearchInput"
                      @keyup.enter="handleSearchInput"
                    />
                    <button v-if="userSearchQuery" type="button" class="btn btn-secondary btn-small" @click="clearSearch">Clear</button>
                  </div>
                  <div v-if="userSearchBusy" class="autoinviter-search-hint">Searching…</div>
                  <div v-else-if="userSearchError" class="autoinviter-search-hint autoinviter-search-error">{{ userSearchError }}</div>
                  <div v-else-if="userSearchResults.length > 0" class="autoinviter-search-results">
                    <button
                      v-for="user in userSearchResults"
                      :key="user.id"
                      type="button"
                      class="autoinviter-search-result"
                      :disabled="config.playerIds.includes(user.id)"
                      @click="addUserFromSearch(user)"
                    >
                      <span class="autoinviter-search-name">{{ user.displayName }}</span>
                      <span class="autoinviter-search-meta">
                        <span v-if="user.isFriend" class="autoinviter-search-tag">Friend</span>
                        <span v-if="config.playerIds.includes(user.id)" class="autoinviter-search-tag">Added</span>
                        <span class="autoinviter-search-id">{{ user.id }}</span>
                      </span>
                    </button>
                  </div>
                </div>

                <div class="autoinviter-picker-manual">
                  <label>Or paste a VRChat user id</label>
                  <div class="autoinviter-search-row">
                    <input v-model="playerDraft" type="text" placeholder="usr_00000000-0000-0000-0000-000000000000" @keyup.enter="addPlayerId" />
                    <button class="btn btn-primary btn-small" @click="addPlayerId">Add</button>
                  </div>
                </div>
              </div>
              <div v-if="playerInputError" class="autoinviter-input-error">{{ playerInputError }}</div>

              <div class="autoinviter-friends">
                <div class="autoinviter-friends-head">
                  <span class="autoinviter-friends-title">Friends</span>
                  <span class="autoinviter-friends-summary" :class="{ 'autoinviter-search-error': !!friendsError }">{{ friendsSummary }}</span>
                  <button
                    type="button"
                    class="btn btn-secondary btn-small"
                    :disabled="friendsBusy"
                    @click="runLoadFriends"
                  >{{ friendsBusy ? 'Loading…' : friendsLoaded ? 'Reload' : 'Load friends' }}</button>
                </div>
                <div v-if="friendsLoaded && filteredFriends.length > 0" class="autoinviter-search-results autoinviter-friends-list">
                  <button
                    v-for="friend in filteredFriends"
                    :key="friend.id"
                    type="button"
                    class="autoinviter-search-result"
                    :disabled="config.playerIds.includes(friend.id)"
                    @click="addUserFromSearch(friend)"
                  >
                    <span class="autoinviter-search-name">{{ friend.displayName }}</span>
                    <span class="autoinviter-search-meta">
                      <span v-if="config.playerIds.includes(friend.id)" class="autoinviter-search-tag">Added</span>
                      <span class="autoinviter-search-id">{{ friend.id }}</span>
                    </span>
                  </button>
                </div>
                <div v-else-if="friendsLoaded && friends.length > 0" class="autostatus-schedule-empty">No friend matches that name.</div>
              </div>

              <div v-if="config.playerIds.length > 0" class="autoinviter-chip-list">
                <span v-for="playerId in config.playerIds" :key="playerId" class="autoinviter-chip" :title="playerId">
                  {{ playerLabel(playerId) }}
                  <button type="button" class="autoinviter-chip-remove" title="Remove" @click="removePlayerId(playerId)">&#10005;</button>
                </span>
              </div>
              <div v-else class="autostatus-schedule-empty">No players in this list yet.</div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div class="autostatus-section">
      <div class="autostatus-section-header">
        <h3>OSC Parameters</h3>
        <span class="autostatus-section-hint">Let an avatar drive the automation</span>
      </div>

      <div class="autostatus-info-box">
        <div class="autostatus-osc-params">
          <div class="autostatus-osc-param">
            <code>/avatar/parameters/ARCOSC/auto-inviter/enabled</code> <small>(Int, 0-1)</small><br />
            <small>0 = off, 1 = on. Lets an avatar toggle the automation.</small>
          </div>
          <div class="autostatus-osc-param">
            <code>/avatar/parameters/ARCOSC/auto-inviter/on-request</code> <small>(Int, 0-2)</small><br />
            <small>0 = do nothing, 1 = invite them, 2 = decline the request.</small>
          </div>
          <div class="autostatus-osc-param">
            <code>/avatar/parameters/ARCOSC/auto-inviter/on-invite</code> <small>(Int, 0-1)</small><br />
            <small>0 = do nothing, 1 = decline the invite.</small>
          </div>
        </div>
        <small>Values are ignored for 30 seconds after an avatar change, so a parameter reset cannot switch the automation off.</small>
      </div>
    </div>
  </div>
</template>
