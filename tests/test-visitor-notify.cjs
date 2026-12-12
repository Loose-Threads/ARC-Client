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

  test('the ban window comes from the server, not a hardcoded duration', () => {
    // The owner-facing ban length is staff-configured
    // (panel_abuse.visitor_ban_max_hours). A hardcoded duration in the renderer
    // would disagree with the server's clamp and mislabel the confirm step.
    const composablePath = path.join(
      repoRoot,
      'renderer',
      'src',
      'composables',
      'useVisitorRoster.ts'
    );
    const source = fs.readFileSync(composablePath, 'utf8');
    assert.ok(
      source.includes('banLimits'),
      'the composable must expose the server-provided ban limits'
    );
    assert.ok(
      source.includes('result?.banLimits'),
      'the composable must read banLimits off the roster response'
    );

    const componentPath = path.join(
      repoRoot,
      'renderer',
      'src',
      'components',
      'PanelVisitors.vue'
    );
    const component = fs.readFileSync(componentPath, 'utf8');
    assert.ok(
      component.includes('banLimits.value.defaultHours'),
      'the component must take the duration from the server limits'
    );
    assert.ok(
      !/HISTORY_BAN_HOURS|LIVE_BAN_HOURS/.test(component),
      'the component must not hardcode ban durations'
    );
  });

  test('the client never asks for a permanent ban', () => {
    // Owners cannot place permanent bans; the server ignores the flag. The
    // client must not offer it either.
    const wsPath = path.join(repoRoot, 'main', 'services', 'websocketManager.ts');
    const source = fs.readFileSync(wsPath, 'utf8');
    const ban = source.match(/banVisitor\(callsign[\s\S]*?\n    \}/);
    assert.ok(ban, 'banVisitor must exist');
    assert.ok(
      !ban[0].includes('permanent'),
      'banVisitor must not accept a permanent option'
    );
  });

  test('live durations are measured against the server clock', () => {
    // A live row's age is `serverNow - connectedAt`, but connectedAt is a
    // SERVER timestamp. If the renderer subtracted its own clock the result
    // went negative on a client running even slightly behind, clamped to 0,
    // and the row sat at "0s" until real time covered the skew — the
    // "timer doesn't start for ten seconds" symptom.
    const composablePath = path.join(
      repoRoot,
      'renderer',
      'src',
      'composables',
      'useVisitorRoster.ts'
    );
    const source = fs.readFileSync(composablePath, 'utf8');
    assert.ok(
      source.includes('clockOffsetMs'),
      'the composable must track a server/client clock offset'
    );
    assert.ok(
      source.includes('applyServerTime'),
      'the composable must apply serverTime from each payload'
    );
    assert.ok(
      source.includes('serverNow'),
      'the composable must expose a server-corrected clock'
    );

    const componentPath = path.join(
      repoRoot,
      'renderer',
      'src',
      'components',
      'PanelVisitors.vue'
    );
    const component = fs.readFileSync(componentPath, 'utf8');
    assert.ok(
      component.includes('serverNow()'),
      'the component must tick against the server clock, not Date.now()'
    );
    assert.ok(
      !/nowMs\.value = Date\.now\(\)/.test(component),
      'the component must not tick against the local clock'
    );
  });

  test('the roster is polled so idle counters still advance', () => {
    // The server only pushes on connect/disconnect. A visitor who is idle
    // produces no pushes, so the interaction count froze until something else
    // happened to trigger one — which is why it looked like the numbers only
    // changed when a menu opened.
    const composablePath = path.join(
      repoRoot,
      'renderer',
      'src',
      'composables',
      'useVisitorRoster.ts'
    );
    const source = fs.readFileSync(composablePath, 'utf8');
    assert.ok(
      source.includes('ROSTER_POLL_MS'),
      'the composable must define a roster poll interval'
    );
    assert.ok(
      /setInterval\(\(\) => \{ void refresh\(\) \}, ROSTER_POLL_MS\)/.test(source),
      'the composable must poll refresh on that interval'
    );
    assert.ok(
      source.includes('clearInterval(pollTimer)'),
      'the poll must be cleared on unmount'
    );
  });

  test('the ban button label reflects the configured window', () => {
    const componentPath = path.join(
      repoRoot,
      'renderer',
      'src',
      'components',
      'PanelVisitors.vue'
    );
    const component = fs.readFileSync(componentPath, 'utf8');
    assert.ok(
      component.includes('formatBanWindowShort(banLimits.defaultHours)'),
      'the button label must show the configured duration'
    );
  });

  test('the confirm step uses the same verb as the button that opened it', () => {
    // The trigger said "Ban 1h" and the confirm said "Block" — two words for
    // one action, which reads as a different operation.
    const componentPath = path.join(
      repoRoot,
      'renderer',
      'src',
      'components',
      'PanelVisitors.vue'
    );
    const component = fs.readFileSync(componentPath, 'utf8');
    assert.ok(
      !/Block <strong>/.test(component),
      'the confirm prompt must say Ban, not Block'
    );
    assert.ok(
      !/>Block<\/button>/.test(component),
      'the confirm button must say Ban, not Block'
    );
    assert.ok(
      !/`Block this visitor/.test(component),
      'the row tooltip must say Ban, not Block'
    );
  });
});
