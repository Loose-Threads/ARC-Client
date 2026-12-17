// ====
// AutoInviterPage state factory — sibling script module for AutoInviterPage.vue.
// Owns banner labels, the player picker (search + manual id) and derived list
// state. Shared cross-page state lives in composables/useAutoInviter.ts.
// Call createAutoInviterPageState() once from <script setup>.
// ====
import { computed, ref } from 'vue'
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

const SEARCH_DEBOUNCE_MS = 350

export function createAutoInviterPageState() {
  const { config, log, location, authenticated, currentStatus, refresh, updateConfig, clearLog, searchUsers, loadFriends } = useAutoInviter()
  const playerDraft = ref('')
  const playerInputError = ref('')
  const userSearchQuery = ref('')
  const userSearchResults = ref<VrchatUserResult[]>([])
  const userSearchBusy = ref(false)
  const userSearchError = ref('')
  const friends = ref<VrchatUserResult[]>([])
  const friendsLoaded = ref(false)
  const friendsBusy = ref(false)
  const friendsError = ref('')
  let searchTimer: ReturnType<typeof setTimeout> | null = null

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
    switch (config.value.listMode) {
      case 'whitelist':
        return 'Only the players listed below can trigger an invite.'
      case 'blacklist':
        return 'Every player except those listed below can trigger an invite.'
      default:
        return 'Every player can trigger an invite.'
    }
  })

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
   * The loaded friends list narrowed by the same query the user types into the
   * search box, so one input drives both "pick a friend" and "find a stranger".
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
   * Display names learned from the activity log and the current search, so a
   * chip can show a name instead of a raw usr_ id once that player is known.
   */
  const knownNames = computed<Record<string, string>>(() => {
    const names: Record<string, string> = {}
    for (const friend of friends.value) {
      if (friend.id && friend.displayName) names[friend.id] = friend.displayName
    }
    for (const user of userSearchResults.value) {
      if (user.id && user.displayName) names[user.id] = user.displayName
    }
    // The log records the name VRChat reported for an actual interaction, so it
    // wins over a search hit for the same id.
    for (const entry of log.value) {
      if (entry.userId && entry.displayName) names[entry.userId] = entry.displayName
    }
    return names
  })

  function playerLabel(playerId: string): string {
    return knownNames.value[playerId] || playerId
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
    userSearchQuery.value = ''
    userSearchResults.value = []
    await updateConfig({ playerIds: [...config.value.playerIds, user.id] })
  }

  async function runUserSearch() {
    const query = userSearchQuery.value.trim()
    if (!query) {
      userSearchResults.value = []
      userSearchError.value = ''
      return
    }
    userSearchBusy.value = true
    userSearchError.value = ''
    try {
      const results = await searchUsers(query)
      userSearchResults.value = results
      if (results.length === 0) userSearchError.value = 'No VRChat users matched that name.'
    } catch (error) {
      userSearchResults.value = []
      userSearchError.value = (error as Error).message || 'Search failed.'
    } finally {
      userSearchBusy.value = false
    }
  }

  function handleSearchInput() {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { void runUserSearch() }, SEARCH_DEBOUNCE_MS)
  }

  function clearSearch() {
    if (searchTimer) clearTimeout(searchTimer)
    userSearchQuery.value = ''
    userSearchResults.value = []
    userSearchError.value = ''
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

  async function handleClearLog() {
    await clearLog()
  }

  return {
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
  }
}
