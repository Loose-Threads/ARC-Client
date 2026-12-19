// ============================================================================
// ARC-Client heart-rate chart window test suite
// ============================================================================
//
// Regression tests for: "the heartrate graph page has strange bounding /
// distance, the Live/pause button always switches to a set time rather than
// respecting the user's selected time range i.e 5m/15m, and the live always
// reverts it."
//
// The bug had three independent causes, all in useHeartRateChart.ts:
//
//   1. goLive() hard-reset selectedRange to '60s' and selectedStep to 'Auto',
//      so pressing Live threw away a 5m/15m/1h selection.
//   2. setRange() forced isLive = false, so every range click silently paused
//      the chart — and since the button was wired to `isLive ? null : goLive()`
//      there was no way back to Live except by resetting to 60s.
//   3. timeRange was a computed reading Date.now() directly. Date.now() is not
//      a reactive dependency, so the window was frozen at first evaluation and
//      every poll re-queried the same stale slice.
//
// The chart also derived its x-axis domain from the returned rows rather than
// the requested window, which is the "strange bounding" — that half is covered
// by asserting on the range handed to the query, which is the same value the
// chart now receives as rangeFrom/rangeTo.
//
// These run under plain Node with no Electron and no build step: the
// composable is transpiled with the repo's own tsc, `vue` is the real package,
// and useElectronAPI is stubbed with a recording fake.
//
// Run from the repository root:
//
//   npm run test:heartrate
// ============================================================================
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-hr-window-'));

// The transpiled composable lives in a temp dir, so bare imports like 'vue'
// would resolve against the temp tree and fail. Point them at the repo's own
// node_modules instead.
const Module = require('node:module');
const nodeModules = path.join(repoRoot, 'node_modules');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === 'vue') {
    return originalResolve.call(this, path.join(nodeModules, 'vue'), parent, ...rest);
  }
  return originalResolve.call(this, request, parent, ...rest);
};

const { effectScope } = require(path.join(nodeModules, 'vue'));

const tsc = path.join(repoRoot, 'node_modules', '.bin', 'tsc.cmd');
const compile = spawnSync(
  tsc,
  [
    path.join(repoRoot, 'renderer/src/composables/useHeartRateChart.ts'),
    // env.d.ts declares window.electronAPI; the composable pulls in
    // useElectronAPI.ts, which needs it.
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
  throw new Error(`Failed to compile useHeartRateChart for testing:\n${compile.stdout}\n${compile.stderr}`);
}

// The composable resolves its API through ./useElectronAPI. Replace the module
// with a recording fake so the tests can observe the exact window requested.
// tsc preserves the path relative to the common source root, so the output
// lands under <buildDir>/renderer/src/composables/.
const electronApiPath = path.join(buildDir, 'renderer', 'src', 'composables', 'useElectronAPI.js');
const queries = [];
require.cache[electronApiPath] = {
  id: electronApiPath,
  filename: electronApiPath,
  loaded: true,
  exports: {
    useElectronAPI: () => ({
      hyperateGetHistory: async (trackerId, fromMs, toMs, maxPoints) => {
        queries.push({ trackerId, fromMs, toMs, maxPoints });
        return { readings: [] };
      },
      hyperateGetStats: async () => ({ min: null, max: null, avg: null, count: 0, firstAt: null, lastAt: null }),
      hyperateGetHistoryConfig: async () => ({ retentionDays: -1 }),
      hyperateGetCaptureRate: async () => ({ rateMs: 2000 })
    })
  }
};

const chartPath = path.join(buildDir, 'renderer', 'src', 'composables', 'useHeartRateChart.js');

/**
 * Load a fresh composable instance. Each call gets its own refs and its own
 * effect scope, so the poll timer it starts on mount is disposed with the scope
 * instead of keeping the process alive.
 */
function freshChart() {
  delete require.cache[require.resolve(chartPath)];
  const scope = effectScope();
  const chart = scope.run(() => require(chartPath).useHeartRateChart());
  chart.dispose = () => scope.stop();
  return chart;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const realNow = Date.now;
let clock;

function advance(ms) {
  clock += ms;
}

/** Let the awaited history/stats promises settle. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Wait past the 150ms fetch debounce that setCustomRange uses. */
async function settleDebounced() {
  await new Promise((resolve) => setTimeout(resolve, 220));
}

/** The last window handed to the history query. */
function lastQuery() {
  return queries[queries.length - 1];
}

let chart;

describe('heart-rate chart window', () => {
  beforeEach(() => {
    clock = 1_700_000_000_000;
    Date.now = () => clock;
    queries.length = 0;
    chart = freshChart();
    chart.trackerId.value = 'tracker-1';
  });

  afterEach(() => {
    chart.dispose();
    Date.now = realNow;
  });

  test('picking a 5m preset keeps the chart live', async () => {
    chart.setRange('5m');
    await settle();
    assert.equal(chart.isLive.value, true, 'selecting a range must not pause the chart');
    assert.equal(chart.selectedRange.value, '5m');
  });

  test('a preset window spans exactly the preset while live', async () => {
    chart.setRange('15m');
    await settle();
    const q = lastQuery();
    assert.equal(q.toMs - q.fromMs, 15 * MIN);
    assert.equal(q.toMs, clock);
  });

  test('goLive keeps the range the user already selected', async () => {
    chart.setRange('1h');
    await settle();
    chart.pause();
    await settle();
    chart.goLive();
    await settle();
    assert.equal(chart.selectedRange.value, '1h', 'Live must not reset the range to 60s');
    assert.equal(lastQuery().toMs - lastQuery().fromMs, HOUR);
  });

  test('goLive does not silently reset the step', async () => {
    chart.setStep('10s');
    await settle();
    chart.pause();
    chart.goLive();
    await settle();
    assert.equal(chart.selectedStep.value, '10s');
  });

  test('the live window advances between polls', async () => {
    chart.setRange('5m');
    await settle();
    const first = lastQuery().toMs;
    advance(4_000);
    chart.fetchDataNow();
    await settle();
    assert.equal(lastQuery().toMs, first + 4_000, 'a live window must follow the clock');
  });

  test('pause freezes the window instead of letting it slide', async () => {
    chart.setRange('5m');
    await settle();
    chart.pause();
    await settle();
    const frozenTo = lastQuery().toMs;
    advance(30_000);
    chart.fetchDataNow();
    await settle();
    assert.equal(chart.isLive.value, false);
    assert.equal(lastQuery().toMs, frozenTo, 'a paused window must not follow the clock');
    assert.equal(lastQuery().toMs - lastQuery().fromMs, 5 * MIN);
  });

  test('pause keeps the preset highlighted rather than becoming custom', async () => {
    chart.setRange('5m');
    await settle();
    chart.pause();
    await settle();
    assert.equal(chart.isCustomRange.value, false);
    assert.equal(chart.selectedRange.value, '5m');
  });

  test('goLive resumes the clock from where pause stopped', async () => {
    chart.setRange('5m');
    await settle();
    chart.pause();
    await settle();
    const frozenTo = lastQuery().toMs;
    advance(20_000);
    chart.goLive();
    await settle();
    assert.equal(lastQuery().toMs, frozenTo + 20_000);
    assert.equal(lastQuery().toMs - lastQuery().fromMs, 5 * MIN);
  });

  test('a custom range is unaffected by the live clock', async () => {
    chart.setCustomRange(clock - 2 * HOUR, clock - HOUR);
    await settle();
    advance(60_000);
    chart.fetchDataNow();
    await settle();
    assert.equal(lastQuery().fromMs, clock - 2 * HOUR - 60_000);
    assert.equal(lastQuery().toMs, clock - HOUR - 60_000);
    assert.equal(chart.isLive.value, false);
  });

  test('goLive after a custom range falls back to a real preset', async () => {
    chart.setCustomRange(clock - 2 * HOUR, clock - HOUR);
    await settle();
    chart.goLive();
    await settle();
    assert.equal(chart.isLive.value, true);
    assert.equal(chart.isCustomRange.value, false);
    assert.equal(chart.selectedRange.value, '60s');
    assert.equal(lastQuery().toMs - lastQuery().fromMs, MIN);
  });

  test('panning a live chart is ignored so the window cannot drift', async () => {
    chart.setRange('5m');
    await settle();
    const before = lastQuery().toMs;
    chart.onPanOffset(-HOUR);
    await settle();
    assert.equal(lastQuery().toMs, before);
  });

  test('zooming in while live enters a custom window', async () => {
    chart.setRange('5m');
    await settle();
    const before = lastQuery();
    chart.onZoom(0.5, before.toMs);
    await settleDebounced();
    assert.equal(chart.isLive.value, false, 'zooming in must pause the live window');
    const q = lastQuery();
    assert.ok(q.toMs - q.fromMs < 5 * MIN, 'the window must shrink');
  });

  test('zooming out back to the live window snaps to live', async () => {
    chart.setRange('5m');
    await settle();
    const before = lastQuery();
    chart.onZoom(0.5, before.toMs);
    await settleDebounced();
    assert.equal(chart.isLive.value, false);
    chart.onZoom(4, before.toMs);
    await settle();
    assert.equal(chart.isLive.value, true, 'zooming out fully must snap back to live');
    assert.equal(lastQuery().toMs - lastQuery().fromMs, 5 * MIN);
  });

  test('zooming out while live is a no-op', async () => {
    chart.setRange('5m');
    await settle();
    const before = lastQuery();
    chart.onZoom(1.2, before.toMs);
    await settle();
    assert.equal(chart.isLive.value, true);
    assert.equal(lastQuery().toMs - lastQuery().fromMs, 5 * MIN);
  });

  test('zooming in then out partially stays custom', async () => {
    chart.setRange('5m');
    await settle();
    const before = lastQuery();
    chart.onZoom(0.5, before.toMs);
    await settleDebounced();
    chart.onZoom(1.2, before.toMs);
    await settleDebounced();
    assert.equal(chart.isLive.value, false);
    assert.ok(lastQuery().toMs - lastQuery().fromMs < 5 * MIN);
  });

  test('zooming out from an explicit custom range does not snap to live', async () => {
    chart.activateCustomRange();
    chart.customFromInput.value = chart.toDatetimeLocal(clock - 2 * HOUR);
    chart.customToInput.value = chart.toDatetimeLocal(clock - HOUR);
    chart.applyCustomRange();
    await settleDebounced();
    chart.onZoom(1.2, clock - HOUR);
    await settleDebounced();
    assert.equal(chart.isLive.value, false, 'an explicit custom range has no live window to snap to');
    assert.ok(lastQuery().toMs - lastQuery().fromMs > HOUR);
  });
});
