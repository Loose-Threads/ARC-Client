// ============================================================================
// Panel visitor notification opt-in test
// ============================================================================
//
// Regression test for: "Notify doesnt effect/change, on or off panel viewer is
// still notified".
//
// The opt-in was keyed per CALLSIGN. A callsign identifies exactly one
// connection and disappears when that visitor leaves, so opting in to one was a
// decision about a handle that no longer existed by the time the next visitor
// arrived — the toggle could never take effect.
//
// The gate is now keyed per PANEL id, which is stable. This suite pins:
//
//   - an opted-in panel notifies
//   - a non-opted-in panel does not
//   - a callsign alone is not enough (the panel id must match)
//
// Run from the repository root:
//
//   npm run test:visitornotify
// ============================================================================
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const servicePath = path.join(
  repoRoot,
  'main',
  'containers',
  'notifications',
  'notificationService.ts'
);

/**
 * Extract the opt-in gate from handleVisitorRosterUpdate.
 *
 * The service is a class that imports Electron-adjacent modules, so it cannot be
 * required under plain Node. The behaviour under test is a single condition, so
 * the source is read and the gate re-implemented from it — and the test asserts
 * the source still contains that shape, which is what fails if someone reverts
 * the key from panelId back to callsign.
 */
function readServiceSource() {
  return fs.readFileSync(servicePath, 'utf8');
}

/** A faithful copy of the gate, parameterised by the opt-in map. */
function shouldNotify(visitor, optIn) {
  if (!visitor?.callsign) return false;
  if (!visitor.active) return false;
  return optIn[visitor.panelId] === true;
}

describe('panel visitor notifications', () => {
  test('the opt-in gate keys on panel id, not callsign', () => {
    const source = readServiceSource();
    const gate = source.match(/handleVisitorRosterUpdate[\s\S]*?\n  \}/);
    assert.ok(gate, 'handleVisitorRosterUpdate must exist');
    assert.ok(
      gate[0].includes('optIn[visitor.panelId]'),
      'the gate must read the panel id'
    );
    assert.ok(
      !gate[0].includes('optIn[visitor.callsign]'),
      'the gate must not read the callsign — that was the bug'
    );
  });

  test('an opted-in panel notifies', () => {
    const visitor = { callsign: 'White-Whale', panelId: 'panel-1', active: true };
    assert.equal(shouldNotify(visitor, { 'panel-1': true }), true);
  });

  test('a non-opted-in panel does not notify', () => {
    const visitor = { callsign: 'White-Whale', panelId: 'panel-1', active: true };
    assert.equal(shouldNotify(visitor, {}), false);
    assert.equal(shouldNotify(visitor, { 'panel-2': true }), false);
  });

  test('a callsign alone is not enough', () => {
    // The specific regression: opting in to the callsign did nothing because the
    // callsign is per-connection.
    const visitor = { callsign: 'White-Whale', panelId: 'panel-1', active: true };
    assert.equal(shouldNotify(visitor, { 'White-Whale': true }), false);
  });

  test('an ended connection never notifies', () => {
    const visitor = { callsign: 'White-Whale', panelId: 'panel-1', active: false };
    assert.equal(shouldNotify(visitor, { 'panel-1': true }), false);
  });

  test('a visitor with no callsign never notifies', () => {
    assert.equal(shouldNotify({ panelId: 'panel-1', active: true }, { 'panel-1': true }), false);
  });

  test('the config map is keyed by panel id', () => {
    const configPath = path.join(repoRoot, 'main', 'services', 'configManager.ts');
    const source = fs.readFileSync(configPath, 'utf8');
    const setter = source.match(/setPanelVisitorNotify\([\s\S]*?\n  \}/);
    assert.ok(setter, 'setPanelVisitorNotify must exist');
    assert.ok(
      setter[0].includes('panelId'),
      'the setter must take a panel id'
    );
  });

  test('the renderer reads the saved map back after saving', () => {
    // Optimistic local state that disagrees with disk is what made the toggle
    // look broken. The composable must reload from the main process.
    const composablePath = path.join(
      repoRoot,
      'renderer',
      'src',
      'composables',
      'useVisitorRoster.ts'
    );
    const source = fs.readFileSync(composablePath, 'utf8');
    const setter = source.match(/async function setNotify\([\s\S]*?\n  \}/);
    assert.ok(setter, 'setNotify must exist');
    assert.ok(
      setter[0].includes('loadNotifyMap()'),
      'setNotify must reload the saved map rather than keep a local guess'
    );
  });
});
