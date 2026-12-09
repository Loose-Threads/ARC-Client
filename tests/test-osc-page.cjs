// ============================================================================
// ARC-Client OSC page state test suite
// ============================================================================
//
// Regression tests for the OSC page's VRChat instance picker and Forced OSC
// Mode refusal message.
//
// Three defects, all invisible to `tsc` (which does not type check Vue
// templates or renderer behaviour):
//
//   1. The picker was never populated on page open. `initialize()` loaded the
//      config, the unsubscriptions and the blocklist, but never asked the main
//      process which VRChat instances had been discovered. The list stayed
//      empty until the user pressed Refresh, so the picker looked broken even
//      when instances had already been found.
//   2. The main process already emits `vrchat-connection-status` when
//      discovery finds an instance, and the preload exposes it as
//      `onVRChatConnectionStatus` — but no renderer code subscribed to it, so
//      a newly discovered instance never appeared.
//   3. When Forced OSC Mode was refused (usually because another app holds
//      the receive port), the reason went only to the debug log. The refusal
//      reason is the entire point of refusing, so it has to be visible.
//
// These run under plain Node with no Electron and no build step: the
// composable is transpiled with the repo's own tsc and the electron API is
// replaced with a recording fake.
//
// Run from the repository root:
//
//   npm run test:oscpage
// ============================================================================
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-oscpage-build-'));

// The composable lives in renderer/src/composables, so tsc preserves that
// path relative to the common source root.
const tsc = path.join(repoRoot, 'node_modules', '.bin', 'tsc.cmd');
const compile = spawnSync(
  tsc,
  [
    path.join(repoRoot, 'renderer/src/composables/useOscStatus.ts'),
    path.join(repoRoot, 'renderer/src/env.d.ts'),
    '--module', 'commonjs',
    '--target', 'es2022',
    '--moduleResolution', 'node',
    '--esModuleInterop',
    '--skipLibCheck',
    '--outDir', buildDir
  ],
  { cwd: repoRoot, encoding: 'utf8', shell: true }
);
if (compile.status !== 0) {
  throw new Error(`Failed to compile useOscStatus for testing:\n${compile.stdout}\n${compile.stderr}`);
}

// The transpiled composable lives in a temp dir, so bare imports like 'vue'
// must be pointed at the repo's own node_modules.
const nodeModules = path.join(repoRoot, 'node_modules');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === 'vue') {
    return originalResolve.call(this, path.join(nodeModules, 'vue'), parent, ...rest);
  }
  return originalResolve.call(this, request, parent, ...rest);
};

// ── Recording fake for the electron API ──────────────────────────────────
const calls = {
  getDiscovered: 0,
  selected: [],
  listeners: {}
};
let discovered = [];
let forcedOscResult = { success: true, enabled: true };
const unsubscribe = () => {};

const electronApiPath = path.join(buildDir, 'renderer', 'src', 'composables', 'useElectronAPI.js');
require.cache[electronApiPath] = {
  id: electronApiPath,
  filename: electronApiPath,
  loaded: true,
  exports: {
    useElectronAPI: () => ({
      getServerConfig: async () => ({
        legacyOscPort: 9001,
        targetOscPort: 9000,
        targetOscAddress: '127.0.0.1',
        oscQueryBindAddress: '0.0.0.0'
      }),
      getAppSettings: async () => ({ forcedOscMode: false, selectedVRChatIp: null }),
      getOscStatus: async () => ({ enabled: false, status: 'off' }),
      getOscQueryUnsubscriptions: async () => [],
      getHardcodedUnsubscriptions: async () => [],
      getServerBlocklist: async () => [],
      getServerSuppressions: async () => [],
      oscQueryGetDiscoveredVrchat: async () => {
        calls.getDiscovered++;
        return discovered;
      },
      oscQuerySelectVrchat: async (ip) => {
        calls.selected.push(ip);
        return { success: true, selected: ip };
      },
      setForcedOscMode: async (enabled) => {
        if (forcedOscResult.success) return { success: true, enabled: forcedOscResult.enabled };
        return forcedOscResult;
      },
      onOscServerStatus: () => unsubscribe,
      onOscQueryStatus: () => unsubscribe,
      onParameterBlocklistUpdated: () => unsubscribe,
      onParametersSuppressed: () => unsubscribe,
      onParametersUnsuppressed: () => unsubscribe,
      onVRChatConnectionStatus: (cb) => {
        calls.listeners.vrchat = cb;
        return unsubscribe;
      }
    })
  }
};

const composablePath = path.join(buildDir, 'renderer', 'src', 'composables', 'useOscStatus.js');

/** Load a fresh composable. Each call gets its own module instance. */
function freshComposable() {
  delete require.cache[require.resolve(composablePath)];
  return require(composablePath).useOscStatus();
}

/** Let the awaited init chain settle. */
function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('osc page state', () => {
  beforeEach(() => {
    calls.getDiscovered = 0;
    calls.selected = [];
    calls.listeners = {};
    discovered = [];
    forcedOscResult = { success: true, enabled: true };
  });

  test('the discovered VRChat list is populated on open', async () => {
    // The regression: the list stayed empty until Refresh was pressed.
    discovered = [{ name: 'VRChat-Client-abc', ip: '192.168.1.5', oscPort: 9000, local: false }];
    const osc = freshComposable();
    osc.initialize();
    await tick(20);
    assert.ok(calls.getDiscovered > 0, 'the page must ask the main process for discovered instances');
    assert.equal(osc.discoveredVrchat.value.length, 1);
    assert.equal(osc.discoveredVrchat.value[0].ip, '192.168.1.5');
  });

  test('a newly discovered instance refreshes the list', async () => {
    const osc = freshComposable();
    osc.initialize();
    await tick(20);
    assert.equal(osc.discoveredVrchat.value.length, 0);

    // The main process emits this when discovery finds an instance.
    assert.ok(calls.listeners.vrchat, 'the page must subscribe to the VRChat connection status');
    discovered = [{ name: 'VRChat-Client-xyz', ip: '10.0.0.9', oscPort: 9000, local: true }];
    calls.listeners.vrchat({ connected: true });
    await tick(20);
    assert.equal(osc.discoveredVrchat.value.length, 1);
    assert.equal(osc.discoveredVrchat.value[0].ip, '10.0.0.9');
  });

  test('selecting an instance records the choice', async () => {
    const osc = freshComposable();
    osc.initialize();
    await tick(20);
    await osc.selectVrchat('192.168.1.5');
    assert.deepEqual(calls.selected, ['192.168.1.5']);
    assert.equal(osc.selectedVrchatIp.value, '192.168.1.5');
  });

  test('a refused Forced OSC Mode surfaces the reason', async () => {
    // The refusal reason is the whole point of refusing, so it cannot live in
    // the debug log only.
    forcedOscResult = {
      success: false,
      error: 'Another application is already using UDP port 9001. Close it or change the receive port, then try again.'
    };
    const osc = freshComposable();
    osc.initialize();
    await tick(20);
    await osc.setForcedOscMode(true);
    assert.ok(osc.forcedOscModeError.value, 'the refusal reason must be exposed to the page');
    assert.match(osc.forcedOscModeError.value, /9001/);
    // The toggle must revert, since the mode was not actually enabled.
    assert.equal(osc.forcedOscMode.value, false);
  });

  test('a successful Forced OSC Mode clears a previous error', async () => {
    forcedOscResult = { success: false, error: 'Port in use' };
    const osc = freshComposable();
    osc.initialize();
    await tick(20);
    await osc.setForcedOscMode(true);
    assert.ok(osc.forcedOscModeError.value);

    forcedOscResult = { success: true, enabled: true };
    await osc.setForcedOscMode(true);
    assert.equal(osc.forcedOscModeError.value, '', 'a stale error must not linger');
    assert.equal(osc.forcedOscMode.value, true);
  });
});
