// ====
// AutoInviterPage state factory — sibling script module for AutoInviterPage.vue.
// Owns banner labels, the player picker (search + manual id) and derived list
// state. Shared cross-page state lives in composables/useAutoInviter.ts.
// Call createAutoInviterPageState() once from <script setup>.
// ====
import { computed, ref, watch } from 'vue'
import { useAutoInviter } from '../composables/useAutoInviter'
import type { InviteListMode, InviteLogEntry, VrchatUserResult } from '../composables/useAutoInviter'

const SOURCE_LABELS: Record<string, string> = {
  api: 'VRChat API',
  pipeline: 'VRChat pipeline',
  log: 'Game log',
  none: 'Unknown'
}

const ACCESS_LABELS: Record<string, string> = {
  public: 'Public',
  friends: 'Friends',
  'friends+': 'Friends of Friends',
  invite: 'Invite',
  'invite+': 'Invite+',
  group: 'Group',
  'group+': 'Group+'
}

export function createAutoInviterPageState() {
  const { config, log, location, authenticated, currentStatus, autostart, refresh, updateConfig, clearLog, toggleAutostart, loadFriends } = useAutoInviter()
  const playerDraft = ref('')
  const playerInputError = ref('')
  const userSearchQuery = ref('')
  const friends = ref<VrchatUserResult[]>([])
  const friendsLoaded = ref(false)
  const friendsBusy = ref(false)
  const friendsError = ref('')
  const pickerOpen = ref(false)

  const isEnabled = computed(() => config.value.enabled)

  const locationTitle = computed(() => {
    if (!location.value.location) return 'Not in an instance'
    return location.value.worldName || location.value.parsed?.worldId || 'Unknown world'
  })

  const locationSubtitle = computed(() => {
    const parsed = location.value.parsed
    if (!parsed) return 'Waiting for VRChat to report a location'
    const access = ACCESS_LABELS[parsed.accessType ?? ''] ?? parsed.accessType ?? 'Unknown access'
    const region = parsed.region ? ` \u00b7 ${parsed.region.toUpperCase()}` : ''
    return `${access}${region}`
  })

  const locationSourceLabel = computed(() => SOURCE_LABELS[location.value.source] ?? 'Unknown')

  const locationBadgeClass = computed(() => {
    if (!location.value.location) return 'autoinviter-badge-err'
    return location.value.confirmed ? 'autoinviter-badge-ok' : 'autoinviter-badge-warn'
  })

  const locationBadgeLabel = computed(() => {
    if (!location.value.location) return 'No Instance'
    return location.value.confirmed ? 'Confirmed' : 'Unconfirmed'
  })

  const listHint = computed(() => {
    return config.value.listMode === 'blacklist'
      ? 'Every player except those listed below can trigger an invite.'
      : 'Only the players listed below can trigger an invite.'
  })

  const listTitle = computed(() => (config.value.listMode === 'blacklist' ? 'Player Blacklist' : 'Player Whitelist'))

  const listEmptyLabel = computed(() => (
    config.value.listMode === 'blacklist'
      ? 'No blocked players yet.'
      : 'No allowed players yet. Nobody can trigger an invite until you add someone.'
  ))

  const enabledCount = computed(() => {
    let count = 0
    if (config.value.onInviteRequest !== 'off') count++
    if (config.value.onInvite !== 'off') count++
    return count
  })

  const bannerTitle = computed(() => {
    if (!isEnabled.value) return 'Auto-Inviter is off'
    if (enabledCount.value === 0) return 'No actions selected'
    if (!location.value.location) return 'Waiting for an instance'
    return 'Watching for invite requests'
  })

  const bannerSubtitle = computed(() => {
    if (!isEnabled.value) return 'Enable the automation below to start answering invites automatically.'
    if (!authenticated.value) return 'Sign in to VRChat to receive invite notifications.'
    if (enabledCount.value === 0) return 'Pick an action for invite requests and/or received invites.'
    if (!location.value.location) return 'Join a world so ARC has an instance to invite people to.'
    return location.value.confirmed
      ? 'Instance confirmed by VRChat \u2014 invites will be sent to this location.'
      : 'Instance came from the game log only. Turn on "Require confirmed location" off to invite anyway.'
  })

  const sortedLog = computed<InviteLogEntry[]>(() => [...log.value].sort((a, b) => b.at - a.at))

  /**
   * The loaded friends list narrowed by the search box. The picker only ever
   * offers friends — VRChat's user search returns strangers, and a whitelist
   * built from arbitrary accounts is not what this list is for.
   */
  const filteredFriends = computed<VrchatUserResult[]>(() => {
    const query = userSearchQuery.value.trim().toLowerCase()
    if (!query) return friends.value
    return friends.value.filter((friend) => friend.displayName.toLowerCase().includes(query))
  })

  const friendsSummary = computed(() => {
    if (friendsBusy.value) return 'Loading friends…'
    if (friendsError.value) return friendsError.value
    if (!friendsLoaded.value) return 'Load your VRChat friends to pick from them.'
    if (friends.value.length === 0) return 'Your friends list is empty.'
    return `${friends.value.length} friend${friends.value.length === 1 ? '' : 's'} loaded`
  })

  /**
   * Display names and profile images learned from the friends list and the
   * activity log, so a row can show a name and picture instead of a raw usr_ id.
   */
  const knownUsers = computed<Record<string, { name: string, imageUrl: string | null }>>(() => {
    const users: Record<string, { name: string, imageUrl: string | null }> = {}
    for (const friend of friends.value) {
      if (friend.id && friend.displayName) {
        users[friend.id] = { name: friend.displayName, imageUrl: friend.imageUrl ?? null }
      }
    }
    // The log records the name VRChat reported for an actual interaction, so it
    // wins over a friends-list hit for the same id.
    for (const entry of log.value) {
      if (entry.userId && entry.displayName) {
        users[entry.userId] = {
          name: entry.displayName,
          imageUrl: users[entry.userId]?.imageUrl ?? null
        }
      }
    }
    return users
  })

  function playerLabel(playerId: string): string {
    return knownUsers.value[playerId]?.name || playerId
  }

  function playerImage(playerId: string): string | null {
    return knownUsers.value[playerId]?.imageUrl ?? null
  }

  function formatTime(at: number): string {
    if (!at) return '--:--'
    return new Date(at).toLocaleTimeString()
  }

  function outcomeLabel(outcome: InviteLogEntry['outcome']): string {
    switch (outcome) {
      case 'invited': return 'Invited'
      case 'declined': return 'Declined'
      case 'skipped': return 'Skipped'
      default: return 'Failed'
    }
  }

  async function setListMode(mode: InviteListMode) {
    await updateConfig({ listMode: mode })
  }

  async function addPlayerId() {
    const raw = playerDraft.value.trim()
    if (!raw) return
    if (!raw.startsWith('usr_')) {
      playerInputError.value = 'A VRChat user id starts with "usr_".'
      return
    }
    if (config.value.playerIds.includes(raw)) {
      playerInputError.value = 'That player is already in the list.'
      return
    }
    playerInputError.value = ''
    playerDraft.value = ''
    await updateConfig({ playerIds: [...config.value.playerIds, raw] })
  }

  async function addUserFromSearch(user: VrchatUserResult) {
    if (!user?.id) return
    if (config.value.playerIds.includes(user.id)) {
      playerInputError.value = `${user.displayName || user.id} is already in the list.`
      return
    }
    playerInputError.value = ''
    await updateConfig({ playerIds: [...config.value.playerIds, user.id] })
  }

  function openPicker() {
    pickerOpen.value = true
    playerInputError.value = ''
    if (!friendsLoaded.value && !friendsBusy.value) void runLoadFriends()
  }

  function closePicker() {
    pickerOpen.value = false
    playerInputError.value = ''
    clearSearch()
    playerDraft.value = ''
  }

  function clearSearch() {
    userSearchQuery.value = ''
  }

  async function runLoadFriends() {
    if (friendsBusy.value) return
    friendsBusy.value = true
    friendsError.value = ''
    try {
      friends.value = await loadFriends()
      friendsLoaded.value = true
    } catch (error) {
      friends.value = []
      friendsError.value = (error as Error).message || 'Could not load the friends list.'
    } finally {
      friendsBusy.value = false
    }
  }

  async function removePlayerId(playerId: string) {
    await updateConfig({ playerIds: config.value.playerIds.filter((id) => id !== playerId) })
  }

  // The friends list is the only source of display names and profile images for
  // the player rows, so load it once the API is signed in rather than waiting
  // for the picker to be opened.
  watch(
    [authenticated, () => config.value.playerIds.length],
    ([isAuthed, count]) => {
      if (!isAuthed || friendsLoaded.value || friendsBusy.value) return
      if (count === 0) return
      void runLoadFriends()
    },
    { immediate: true }
  )

  async function handleClearLog() {
    await clearLog()
  }

  return {
    config,
    location,
    authenticated,
    currentStatus,
    autostart,
    playerDraft,
    playerInputError,
    userSearchQuery,
    friends,
    friendsLoaded,
    friendsBusy,
    friendsError,
    filteredFriends,
    friendsSummary,
    pickerOpen,
    isEnabled,
    locationTitle,
    locationSubtitle,
    locationSourceLabel,
    locationBadgeClass,
    locationBadgeLabel,
    listHint,
    listTitle,
    listEmptyLabel,
    bannerTitle,
    bannerSubtitle,
    sortedLog,
    refresh,
    updateConfig,
    toggleAutostart,
    setListMode,
    addPlayerId,
    addUserFromSearch,
    clearSearch,
    runLoadFriends,
    openPicker,
    closePicker,
    removePlayerId,
    handleClearLog,
    formatTime,
    outcomeLabel,
    playerLabel,
    playerImage
  }
}
