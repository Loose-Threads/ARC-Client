// ============================================================================
// ARC-Client Auto-Inviter test suite
// ============================================================================
//
// Covers main/services/vrchatLocationParser.ts and the decision rules in
// main/containers/auto-inviter/auto-inviter.ts.
//
// USAGE - run from the repository root:
//
//   npm run test:autoinviter
//   node --test tests/test-auto-inviter.cjs
//
// HOW IT WORKS:
//
//   Both modules are transpiled in memory with the TypeScript compiler and
//   loaded through a stubbed `debugger.js` / `configManager` / `vrchatLocation`
//   require, so the suite needs no Electron and no build step.
//
// WHAT IS PINNED HERE:
//
//   - The instance string is passed to VRChat verbatim, qualifiers included.
//     Rebuilding it from parsed fields silently drops region/group and VRChat
//     then refuses the invite.
//   - `requestInvite` (they ask you) and `invite` (they invite you) are
//     opposite directions and must not be conflated.
//   - A location that only the game log knows about is never invited from by
//     default (OyasumiVR#275: the log can belong to a closed client).
//   - The pipeline replays notifications after a reconnect, so the same
//     notification id must not produce two invites.
// ============================================================================
const { test, describe } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')

const repoRoot = path.resolve(__dirname, '..')

function loadTs(relativePath, stubs = {}) {
  const filename = path.join(repoRoot, relativePath)
  const compiled = new Module(filename, module)
  compiled.filename = filename
  compiled.paths = Module._nodeModulePaths(path.dirname(filename))
  const originalRequire = compiled.require.bind(compiled)
  compiled.require = name => (name in stubs ? stubs[name] : originalRequire(name))
  compiled._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true
      }
    }).outputText,
    filename
  )
  return compiled.exports
}

const parser = loadTs('main/services/vrchatLocationParser.ts')

describe('parseLocation', () => {
  test('keeps the instance string verbatim, qualifiers included', () => {
    const raw = 'wrld_abc:12345~region(us)~group(grp_xyz)~groupAccessType(public)'
    const parsed = parser.parseLocation(raw)
    assert.equal(parsed.raw, raw)
    assert.equal(parsed.worldId, 'wrld_abc')
    assert.equal(parsed.instanceId, '12345~region(us)~group(grp_xyz)~groupAccessType(public)')
    assert.equal(parsed.region, 'us')
    assert.equal(parsed.groupId, 'grp_xyz')
    assert.equal(parsed.groupAccessType, 'public')
    assert.equal(parsed.isRealInstance, true)
  })

  test('derives access types from the qualifier segments', () => {
    assert.equal(parser.parseLocation('wrld_a:1').accessType, 'public')
    assert.equal(parser.parseLocation('wrld_a:1~friends(x)').accessType, 'friends')
    assert.equal(parser.parseLocation('wrld_a:1~hidden(x)').accessType, 'friends+')
    assert.equal(parser.parseLocation('wrld_a:1~private(x)').accessType, 'invite')
    assert.equal(parser.parseLocation('wrld_a:1~private(x)~canRequestInvite').accessType, 'invite+')
    assert.equal(parser.parseLocation('wrld_a:1~group(grp_a)').accessType, 'group')
    assert.equal(parser.parseLocation('wrld_a:1~group(grp_a)~groupAccessType(plus)').accessType, 'group+')
  })

  test('rejects sentinels and bare world ids', () => {
    for (const value of ['offline', 'private', 'traveling', 'local', '', null, undefined]) {
      assert.equal(parser.parseLocation(value), null, `expected ${String(value)} to be unusable`)
    }
    const bare = parser.parseLocation('wrld_only')
    assert.equal(bare.isRealInstance, false)
    assert.equal(parser.isInvitableLocation(bare), false)
  })

  test('an invite is allowed for a real instance', () => {
    assert.equal(parser.isInvitableLocation(parser.parseLocation('wrld_a:1~region(eu)')), true)
    assert.equal(parser.isInvitableLocation(null), false)
  })
})

describe('game log parsing', () => {
  test('a join line sets the location', () => {
    let state = parser.createGameLogState()
    state = parser.applyLogLine(state, '[Behaviour] Joining wrld_a:1~region(us)', 1000)
    assert.equal(state.location, 'wrld_a:1~region(us)')
    assert.equal(state.updatedAt, 1000)
  })

  test('the room name attaches to the location already joined', () => {
    let state = parser.createGameLogState()
    state = parser.applyLogLine(state, '[Behaviour] Joining wrld_a:1~region(us)', 1000)
    state = parser.applyLogLine(state, '[Behaviour] Joining or Creating Room: The Great Pug', 1001)
    assert.equal(state.location, 'wrld_a:1~region(us)')
    assert.equal(state.worldName, 'The Great Pug')
  })

  test('a room name with no join before it is ignored', () => {
    let state = parser.createGameLogState()
    state = parser.applyLogLine(state, '[Behaviour] Joining or Creating Room: The Great Pug', 1001)
    assert.equal(state.location, null)
    assert.equal(state.worldName, null)
  })

  test('leaving the room and quitting clear the location', () => {
    for (const line of ['[Behaviour] OnLeftRoom', 'VRCApplication: OnApplicationQuit']) {
      let state = parser.createGameLogState()
      state = parser.applyLogLine(state, '[Behaviour] Joining wrld_a:1', 1000)
      state = parser.applyLogLine(state, line, 1001)
      assert.equal(state.location, null, `expected ${line} to clear the location`)
      assert.equal(state.worldName, null)
    }
  })

  test('a full log line is unwrapped before matching', () => {
    let state = parser.createGameLogState()
    state = parser.applyLogChunk(state, '2026.01.02 03:04:05 Log        -  [Behaviour] Joining wrld_a:1~region(us)\n', 1000)
    assert.equal(state.location, 'wrld_a:1~region(us)')
  })

  test('unrelated lines leave the state untouched', () => {
    let state = parser.createGameLogState()
    state = parser.applyLogLine(state, '[Behaviour] Joining wrld_a:1', 1000)
    const before = state
    state = parser.applyLogLine(state, '[Behaviour] OnPlayerJoined Friend', 1001)
    assert.equal(state, before)
  })
})

describe('pickLiveLogFile', () => {
  test('picks by last write, not by creation time', () => {
    // OyasumiVR#275: a second client created a newer log, then closed. The
    // newer-created file is dead; the older file is the live session.
    const now = 10_000_000
    const entries = [
      { path: 'dead.txt', modifiedAt: now - 600_000 },
      { path: 'live.txt', modifiedAt: now - 500 }
    ]
    assert.equal(parser.pickLiveLogFile(entries, now, 60_000).path, 'live.txt')
  })

  test('rejects every file when none is being written', () => {
    const now = 10_000_000
    const entries = [{ path: 'stale.txt', modifiedAt: now - 600_000 }]
    assert.equal(parser.pickLiveLogFile(entries, now, 60_000), null)
  })

  test('returns null for an empty directory', () => {
    assert.equal(parser.pickLiveLogFile([], 10_000_000, 60_000), null)
  })
})

describe('auto-inviter decisions', () => {
  function createContainer(options = {}) {
    const locationState = {
      location: options.location ?? 'wrld_a:1~region(us)',
      confirmed: options.confirmed ?? true
    }
    const invites = []
    const declines = []
    const stubs = {
      '../../services/debugger': { info() {}, warn() {}, error() {}, trace() {} },
      '../../services/configManager': {
        getAutoInviterConfig: () => ({}),
        updateAutoInviterConfig: () => true
      },
      '../../services/vrchatLocation': {
        get: () => ({
          location: locationState.location,
          worldName: null,
          parsed: locationState.location ? parser.parseLocation(locationState.location) : null,
          source: locationState.confirmed ? 'api' : 'log',
          confirmed: locationState.confirmed,
          updatedAt: 0
        }),
        attach() {},
        start() {},
        stop() {},
        setChangeCallback() {}
      }
    }
    const mod = loadTs('main/containers/auto-inviter/auto-inviter.ts', stubs)
    const Container = mod.default ?? mod.AutoInviter ?? mod
    const container = new Container()
    const api = {
      isAuthenticated: () => true,
      getCurrentUserStatus: () => ({ status: 'active', statusDescription: null }),
      getCurrentUserId: () => 'usr_self',
      getApiClient: () => ({
        inviteUser: async args => { invites.push(args); return {} },
        respondInvite: async args => { declines.push(args); return {} },
        deleteNotification: async () => ({})
      })
    }
    container.attach(api)
    return { container, invites, declines, locationState }
  }

  test('a request for an invite sends an invite naming the current instance verbatim', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', listMode: 'blacklist' })
    await container.handleNotification({
      id: 'notif_1',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 1)
    assert.equal(invites[0].path.userId, 'usr_friend')
    assert.equal(invites[0].body.instanceId, 'wrld_a:1~region(us)')
  })

  test('a received invite is only ever declined, never invited back', async () => {
    const { container, invites, declines } = createContainer()
    container.updateConfig({ enabled: true, onInvite: 'decline', listMode: 'blacklist' })
    await container.handleNotification({
      id: 'notif_2',
      type: 'invite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 0)
    assert.equal(declines.length, 1)
    assert.equal(declines[0].path.notificationId, 'notif_2')
  })

  test('a log-only location is not invited from by default', async () => {
    const { container, invites } = createContainer({ confirmed: false })
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', listMode: 'blacklist' })
    await container.handleNotification({
      id: 'notif_3',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 0)
    const entry = container.getStatus().log[0]
    assert.equal(entry.outcome, 'skipped')
    assert.match(entry.detail, /not confirmed/i)
  })

  test('an unconfirmed location is allowed once the guard is turned off', async () => {
    const { container, invites } = createContainer({ confirmed: false })
    container.updateConfig({
      enabled: true,
      onInviteRequest: 'invite',
      requireConfirmedLocation: false,
      listMode: 'blacklist'
    })
    await container.handleNotification({
      id: 'notif_4',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 1)
  })

  test('a replayed notification does not produce a second invite', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', cooldownSeconds: 0, listMode: 'blacklist' })
    const notification = {
      id: 'notif_5',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    }
    await container.handleNotification(notification)
    await container.handleNotification({ ...notification })
    assert.equal(invites.length, 1)
  })

  test('the whitelist blocks players who are not on it', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({
      enabled: true,
      onInviteRequest: 'invite',
      listMode: 'whitelist',
      playerIds: ['usr_allowed']
    })
    await container.handleNotification({
      id: 'notif_6',
      type: 'requestInvite',
      senderUserId: 'usr_other',
      senderUsername: 'Other'
    })
    assert.equal(invites.length, 0)
    assert.match(container.getStatus().log[0].detail, /allow list/i)
  })

  test('the blacklist blocks listed players', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({
      enabled: true,
      onInviteRequest: 'invite',
      listMode: 'blacklist',
      playerIds: ['usr_blocked']
    })
    await container.handleNotification({
      id: 'notif_7',
      type: 'requestInvite',
      senderUserId: 'usr_blocked',
      senderUsername: 'Blocked'
    })
    assert.equal(invites.length, 0)
    assert.match(container.getStatus().log[0].detail, /block list/i)
  })

  test('the removed everyone mode falls back to the whitelist', () => {
    const { container } = createContainer()
    container.updateConfig({ listMode: 'everyone' })
    assert.equal(container.getConfig().listMode, 'whitelist')
  })

  test('an empty whitelist blocks everyone', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', listMode: 'whitelist', playerIds: [] })
    await container.handleNotification({
      id: 'notif_empty',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 0)
    assert.match(container.getStatus().log[0].detail, /allow list/i)
  })

  test('onlyWhenJoinMe ignores requests while the status is something else', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', onlyWhenJoinMe: true, listMode: 'blacklist' })
    await container.handleNotification({
      id: 'notif_8',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 0)
    assert.match(container.getStatus().log[0].detail, /Join Me/i)
  })

  test('the per-player cooldown stops a repeat request', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', cooldownSeconds: 60, listMode: 'blacklist' })
    await container.handleNotification({
      id: 'notif_9',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    await container.handleNotification({
      id: 'notif_10',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 1)
    assert.match(container.getStatus().log[0].detail, /Cooldown/i)
  })

  test('non-invite notification types are ignored entirely', async () => {
    const { container, invites, declines } = createContainer()
    container.updateConfig({ enabled: true, onInviteRequest: 'invite', onInvite: 'decline', listMode: 'blacklist' })
    for (const type of ['friendRequest', 'message', 'group.invite', 'instance.closed']) {
      await container.handleNotification({ id: `n_${type}`, type, senderUserId: 'usr_x' })
    }
    assert.equal(invites.length, 0)
    assert.equal(declines.length, 0)
    assert.equal(container.getStatus().log.length, 0)
  })

  test('the player-count condition skips when the instance is at the limit', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({
      enabled: true,
      onInviteRequest: 'invite',
      listMode: 'blacklist',
      onlyBelowPlayerCountEnabled: true,
      onlyBelowPlayerCount: 2
    })
    container.attach({
      isAuthenticated: () => true,
      getCurrentUserStatus: () => ({ status: 'active', statusDescription: null }),
      getCurrentUserId: () => 'usr_self',
      getApiClient: () => ({
        inviteUser: async args => { invites.push(args); return {} },
        getInstance: async () => ({ data: { userCount: 5 } })
      })
    })
    await container.handleNotification({
      id: 'notif_count',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 0)
    assert.match(container.getStatus().log[0].detail, /players/i)
  })

  test('the player-count condition allows an invite below the limit', async () => {
    const { container, invites } = createContainer()
    container.updateConfig({
      enabled: true,
      onInviteRequest: 'invite',
      listMode: 'blacklist',
      onlyBelowPlayerCountEnabled: true,
      onlyBelowPlayerCount: 5
    })
    container.attach({
      isAuthenticated: () => true,
      getCurrentUserStatus: () => ({ status: 'active', statusDescription: null }),
      getCurrentUserId: () => 'usr_self',
      getApiClient: () => ({
        inviteUser: async args => { invites.push(args); return {} },
        getInstance: async () => ({ data: { userCount: 2 } })
      })
    })
    await container.handleNotification({
      id: 'notif_count_ok',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(invites.length, 1)
  })

  test('an accept message allocates a slot and passes it to inviteUser', async () => {
    const { container, invites } = createContainer()
    const updates = []
    container.updateConfig({
      enabled: true,
      onInviteRequest: 'invite',
      listMode: 'blacklist',
      acceptMessageEnabled: true,
      acceptInviteRequestMessage: 'On my way!'
    })
    container.attach({
      isAuthenticated: () => true,
      getCurrentUserStatus: () => ({ status: 'active', statusDescription: null }),
      getCurrentUserId: () => 'usr_self',
      getApiClient: () => ({
        inviteUser: async args => { invites.push(args); return {} },
        getInviteMessages: async () => ({
          data: [{ slot: 0, message: '', remainingCooldownMinutes: 0 }]
        }),
        updateInviteMessage: async args => {
          updates.push(args)
          return { data: [{ slot: args.path.slot, message: args.body.message, remainingCooldownMinutes: 60 }] }
        }
      })
    })
    await container.handleNotification({
      id: 'notif_msg',
      type: 'requestInvite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(updates.length, 1)
    assert.equal(updates[0].body.message, 'On my way!')
    assert.equal(invites[0].body.messageSlot, 0)
  })

  test('a decline message uses the response slot', async () => {
    const { container, declines } = createContainer()
    container.updateConfig({
      enabled: true,
      onInvite: 'decline',
      listMode: 'blacklist',
      declineMessageEnabled: true,
      declineInviteMessage: 'Busy right now'
    })
    container.attach({
      isAuthenticated: () => true,
      getCurrentUserStatus: () => ({ status: 'active', statusDescription: null }),
      getCurrentUserId: () => 'usr_self',
      getApiClient: () => ({
        respondInvite: async args => { declines.push(args); return {} },
        deleteNotification: async () => ({}),
        getInviteMessages: async () => ({
          data: [{ slot: 0, message: '', remainingCooldownMinutes: 0 }]
        }),
        updateInviteMessage: async args => ({
          data: [{ slot: args.path.slot, message: args.body.message, remainingCooldownMinutes: 60 }]
        })
      })
    })
    await container.handleNotification({
      id: 'notif_decline_msg',
      type: 'invite',
      senderUserId: 'usr_friend',
      senderUsername: 'Friend'
    })
    assert.equal(declines.length, 1)
    assert.equal(declines[0].body.responseSlot, 0)
  })
})

describe('auto-inviter OSC parameters', () => {
  function createContainer() {
    const stubs = {
      '../../services/debugger': { info() {}, warn() {}, error() {}, trace() {} },
      '../../services/configManager': {
        getAutoInviterConfig: () => ({}),
        updateAutoInviterConfig: () => true
      },
      '../../services/vrchatLocation': {
        get: () => ({ location: null, worldName: null, parsed: null, source: 'none', confirmed: false, updatedAt: 0 }),
        attach() {},
        start() {},
        stop() {},
        setChangeCallback() {}
      }
    }
    const mod = loadTs('main/containers/auto-inviter/auto-inviter.ts', stubs)
    const Container = mod.default ?? mod.AutoInviter ?? mod
    return new Container()
  }

  test('the enabled parameter switches the automation on and off', () => {
    const container = createContainer()
    assert.equal(container.getConfig().enabled, false)
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/enabled', value: 1 })
    assert.equal(container.getConfig().enabled, true)
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/enabled', value: 0 })
    assert.equal(container.getConfig().enabled, false)
  })

  test('the on-request parameter maps 0/1/2 to off/invite/decline', () => {
    const container = createContainer()
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/on-request', value: 2 })
    assert.equal(container.getConfig().onInviteRequest, 'decline')
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/on-request', value: 1 })
    assert.equal(container.getConfig().onInviteRequest, 'invite')
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/on-request', value: 0 })
    assert.equal(container.getConfig().onInviteRequest, 'off')
  })

  test('the on-invite parameter maps 0/1 to off/decline', () => {
    const container = createContainer()
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/on-invite', value: 1 })
    assert.equal(container.getConfig().onInvite, 'decline')
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/on-invite', value: 0 })
    assert.equal(container.getConfig().onInvite, 'off')
  })

  test('a parameter reset right after an avatar change is ignored', () => {
    const container = createContainer()
    container.updateConfig({ enabled: true })
    container.recordAvatarChange()
    container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/enabled', value: 0 })
    assert.equal(container.getConfig().enabled, true, 'the reset must not switch the automation off')
  })

  test('unrelated addresses are not consumed', () => {
    const container = createContainer()
    assert.equal(container.handleOscMessage({ address: '/avatar/parameters/Other', value: 1 }), false)
    assert.equal(container.handleOscMessage({ address: '/avatar/change', value: 'avtr_x' }), false)
  })

  test('an out-of-range value is consumed but changes nothing', () => {
    const container = createContainer()
    const before = container.getConfig().onInviteRequest
    assert.equal(container.handleOscMessage({ address: '/avatar/parameters/ARCOSC/auto-inviter/on-request', value: 9 }), true)
    assert.equal(container.getConfig().onInviteRequest, before)
  })
})
