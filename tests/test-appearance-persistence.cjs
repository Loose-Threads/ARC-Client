// ============================================================================
// ARC-Client appearance persistence test suite
// ============================================================================
//
// Regression test for: "Themes aren't saved on client close/open".
//
// The bug had three independent causes, all in the persistence path:
//
//   1. AppSettings (main/services/configManager.ts) had no `appearance` field,
//      so getAppSettings() never returned it and updateAppSettings() dropped it
//      on the floor. The renderer wrote it, the main process discarded it.
//   2. Nothing ever read back the localStorage fallback the renderer wrote, so
//      that copy was write-only.
//   3. The legacy `theme: string` field was unrelated to the new appearance
//      system, so its presence looked like persistence that did not exist.
//
// These run under plain Node with no Electron and no build step. `electron` is
// resolved to a stub that points userData at a temp dir, so a real
// userdata/config.json is never touched.
//
// Run from the repository root:
//
//   npm run test:appearance
// ============================================================================
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-appearance-data-'));
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-appearance-build-'));

// Compile configManager and its local dependencies to CommonJS.
const tsc = path.join(repoRoot, 'node_modules', '.bin', 'tsc.cmd');
const compile = spawnSync(
  tsc,
  [
    path.join(repoRoot, 'main/services/configManager.ts'),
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
  throw new Error(`Failed to compile configManager for testing:\n${compile.stdout}\n${compile.stderr}`);
}

// Stub electron before anything requires it. configManager only uses
// app.getPath('userData'), so that is all the stub needs to provide.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'electron') return 'electron-stub';
  return originalResolve.call(this, request, ...rest);
};
const userDataPath = { current: dataDir };
require.cache['electron-stub'] = {
  id: 'electron-stub',
  filename: 'electron-stub',
  loaded: true,
  exports: {
    app: {
      getPath: (name) => (name === 'userData' ? userDataPath.current : userDataPath.current),
      setPath: (name, value) => {
        if (name === 'userData') userDataPath.current = value;
      }
    }
  }
};

// Stub the encryption module. configManager imports it for the saved-secret
// fields, but encryption pulls in bootstrap.ts, which calls
// app.requestSingleInstanceLock() at module load and needs a real Electron
// app. Appearance persistence does not touch encryption, so a passthrough
// stub keeps this test focused and Electron-free.
const encryptionPath = path.join(buildDir, 'services', 'encryption.js');
require.cache[encryptionPath] = {
  id: encryptionPath,
  filename: encryptionPath,
  loaded: true,
  exports: {
    encryptData: (v) => `enc:${v}`,
    decryptData: (v) => (typeof v === 'string' && v.startsWith('enc:') ? v.slice(4) : v),
    decryptDataWithMigration: (v) => ({
      value: typeof v === 'string' && v.startsWith('enc:') ? v.slice(4) : v,
      migrated: null
    })
  }
};

const configManagerPath = path.join(buildDir, 'services', 'configManager.js');
const configFile = path.join(dataDir, 'config.json');

/** Load a fresh configManager, re-reading config.json from disk. */
function freshConfigManager() {
  delete require.cache[require.resolve(configManagerPath)];
  return require(configManagerPath).default;
}

const APPEARANCE = {
  preset: 'gothic',
  density: 'compact',
  fontScale: 'large',
  accent: '#7c3aed',
  radiusScale: 1.4,
  reducedMotion: true
};

let configManager;

function resetConfig() {
  fs.rmSync(configFile, { force: true });
  configManager = freshConfigManager();
}

/** Read config.json straight off disk — bypasses every in-memory cache. */
function readPersistedAppearance() {
  if (!fs.existsSync(configFile)) return undefined;
  const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  return parsed?.appSettings?.appearance;
}

describe('appearance persistence', () => {
  beforeEach(resetConfig);
  afterEach(resetConfig);

  test('an appearance written through setAppSettings reaches config.json', () => {
    configManager.updateAppSettings({ appearance: APPEARANCE });
    assert.deepEqual(readPersistedAppearance(), APPEARANCE);
  });

  test('getAppSettings returns the appearance that was saved', () => {
    configManager.updateAppSettings({ appearance: APPEARANCE });
    assert.deepEqual(configManager.getAppSettings().appearance, APPEARANCE);
  });

  test('the appearance survives a process restart', () => {
    configManager.updateAppSettings({ appearance: APPEARANCE });
    const reloaded = freshConfigManager();
    assert.deepEqual(reloaded.getAppSettings().appearance, APPEARANCE);
  });

  test('every appearance field round-trips, not just the preset', () => {
    configManager.updateAppSettings({ appearance: APPEARANCE });
    const reloaded = freshConfigManager();
    const restored = reloaded.getAppSettings().appearance;
    for (const [key, value] of Object.entries(APPEARANCE)) {
      assert.deepEqual(restored[key], value, `field "${key}" did not round-trip`);
    }
  });

  test('saving an unrelated setting does not drop the appearance', () => {
    configManager.updateAppSettings({ appearance: APPEARANCE });
    // The renderer does a read-modify-write, but any main-process caller that
    // saves a partial settings object must not erase the appearance.
    configManager.updateAppSettings({ snowEnabled: false });
    assert.deepEqual(readPersistedAppearance(), APPEARANCE);
  });

  test('an absent appearance is not invented', () => {
    configManager.updateAppSettings({ snowEnabled: true });
    assert.equal(readPersistedAppearance(), undefined);
    assert.equal(configManager.getAppSettings().appearance, undefined);
  });

  test('a partial appearance patch does not wipe the other fields', () => {
    // The renderer merges before saving, so this guards the contract: whatever
    // object it hands over is stored whole.
    configManager.updateAppSettings({ appearance: APPEARANCE });
    configManager.updateAppSettings({ appearance: { ...APPEARANCE, preset: 'terminal' } });
    const restored = configManager.getAppSettings().appearance;
    assert.equal(restored.preset, 'terminal');
    assert.equal(restored.density, 'compact');
    assert.equal(restored.accent, '#7c3aed');
  });

  test('the legacy theme field is independent of appearance', () => {
    configManager.updateAppSettings({ theme: 'dark' });
    configManager.updateAppSettings({ appearance: APPEARANCE });
    const settings = configManager.getAppSettings();
    assert.equal(settings.theme, 'dark');
    assert.deepEqual(settings.appearance, APPEARANCE);
  });
});
