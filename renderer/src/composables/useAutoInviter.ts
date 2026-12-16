import { ref, onMounted, onUnmounted } from 'vue'
import { useElectronAPI } from './useElectronAPI'

export type InviteListMode = 'everyone' | 'whitelist' | 'blacklist'
export type InviteRequestAction = 'off' | 'invite' | 'decline'
export type InviteAction = 'off' | 'decline'

export interface AutoInviterConfig {
  enabled: boolean
  onInviteRequest: InviteRequestAction
  onInvite: InviteAction
  listMode: InviteListMode
  playerIds: string[]
  onlyWhenJoinMe: boolean
  requireConfirmedLocation: boolean
  cooldownSeconds: number
}

export interface InviteLogEntry {
  id: string
  at: number
  /** requestInvite = they asked you; invite = they invited you. */
  kind: 'requestInvite' | 'invite'
  outcome: 'invited' | 'declined' | 'skipped' | 'failed'
  userId: string
  displayName: string | null
  /** Why it was skipped or how it failed. Empty on success. */
  detail: string
}

export interface ParsedLocation {
  raw: string
  worldId: string | null
  instanceId: string | null
  accessType: string | null
  groupId: string | null
  groupAccessType: string | null
  region: string | null
  isRealInstance: boolean
}

export interface ResolvedLocation {
  location: string | null
  worldName: string | null
  parsed: ParsedLocation | null
  source: 'api' | 'pipeline' | 'log' | 'none'
  confirmed: boolean
  updatedAt: number
}

export interface AutoInviterStatus {
  enabled: boolean
  config: AutoInviterConfig
  log: InviteLogEntry[]
  location: ResolvedLocation
  authenticated: boolean
  currentStatus: string | null
}

export const DEFAULT_CONFIG: AutoInviterConfig = {
  enabled: false,
  onInviteRequest: 'invite',
  onInvite: 'off',
  listMode: 'everyone',
  playerIds: [],
  onlyWhenJoinMe: false,
  requireConfirmedLocation: true,
  cooldownSeconds: 60
}

export const EMPTY_LOCATION: ResolvedLocation = {
  location: null,
  worldName: null,
  parsed: null,
  source: 'none',
  confirmed: false,
  updatedAt: 0
}

export function useAutoInviter() {
  const api = useElectronAPI()
  const config = ref<AutoInviterConfig>({ ...DEFAULT_CONFIG })
  const log = ref<InviteLogEntry[]>([])
  const location = ref<ResolvedLocation>({ ...EMPTY_LOCATION })
  const authenticated = ref(false)
  const currentStatus = ref<string | null>(null)

  function applyStatus(status: AutoInviterStatus | null | undefined) {
    if (!status) return
    if (status.config) config.value = { ...DEFAULT_CONFIG, ...status.config }
    if (Array.isArray(status.log)) log.value = status.log
    if (status.location) location.value = { ...EMPTY_LOCATION, ...status.location }
    authenticated.value = !!status.authenticated
    currentStatus.value = status.currentStatus ?? null
  }

  async function refresh() {
    const status = await api.autoInviterGetStatus()
    applyStatus(status)
  }

  async function updateConfig(patch: Partial<AutoInviterConfig>) {
    config.value = { ...config.value, ...patch }
    const result = await api.autoInviterUpdateConfig(patch)
    if (result?.config) applyStatus({ ...result, config: result.config })
  }

  async function clearLog() {
    await api.autoInviterClearLog()
    log.value = []
  }

  let unsubUpdate: (() => void) | null = null

  onMounted(() => {
    refresh()
    unsubUpdate = api.onAutoInviterUpdate((data: any) => {
      applyStatus(data)
    })
  })
  onUnmounted(() => {
    unsubUpdate?.()
    unsubUpdate = null
  })

  return {
    config,
    log,
    location,
    authenticated,
    currentStatus,
    refresh,
    updateConfig,
    clearLog
  }
}
