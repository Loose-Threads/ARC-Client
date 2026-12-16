// ============================================================================
// Visitor roster loading-state test
// ============================================================================
//
// Regression test for: "the arc client persistently displays/refreshes visitors
// 'nobody is connected right now.' turns into 'loading..' every other second".
//
// `refresh()` set `loading = true` on EVERY call, including the 2-second poll.
// The panel renders "Loading…" when `loading && liveCount === 0`, so a panel
// with no visitors alternated between the empty state and the pending state for
// as long as it was open. The empty state is a real answer from the server, not
// a pending one — once the roster has arrived the panel should sit on it.
//
// The fix makes `loading` mean "the first load has not finished yet" and adds a
// `hasLoaded` flag. This suite pins that contract against the composable source,
// because the composable imports Vue and the Electron bridge and cannot be
// required under plain Node.
//
// Run from the repository root:
//
//   npm run test:visitorroster
// ============================================================================
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const composablePath = path.join(
  repoRoot,
  'renderer',
  'src',
  'composables',
  'useVisitorRoster.ts'
);
const componentPath = path.join(
  repoRoot,
  'renderer',
  'src',
  'components',
  'PanelVisitors.vue'
);

const composable = fs.readFileSync(composablePath, 'utf8');
const component = fs.readFileSync(componentPath, 'utf8');

/** The body of `async function refresh()`, up to its closing brace. */
function refreshBody() {
  const start = composable.indexOf('async function refresh()');
  assert.notEqual(start, -1, 'refresh() is missing from the composable');
  const end = composable.indexOf('\n  }', start);
  assert.notEqual(end, -1, 'could not find the end of refresh()');
  return composable.slice(start, end);
}

describe('visitor roster loading state', () => {
  test('a background poll does not set loading', () => {
    const body = refreshBody();
    // The only assignment that may turn loading ON is the guarded first load.
    const assignments = [...body.matchAll(/loading\.value\s*=\s*(true|false)/g)].map(
      (m) => m[1]
    );
    assert.ok(assignments.includes('false'), 'refresh() must clear loading');
    // `loading.value = true` may appear only inside the `!hasLoaded` guard.
    const trueAssignments = [...body.matchAll(/loading\.value\s*=\s*true/g)];
    assert.equal(
      trueAssignments.length,
      1,
      'loading must be set true in exactly one place'
    );
    const guardIndex = body.indexOf('if (!hasLoaded.value)');
    assert.notEqual(guardIndex, -1, 'the first-load guard is missing');
    assert.ok(
      trueAssignments[0].index > guardIndex,
      'loading = true must sit inside the !hasLoaded guard'
    );
  });

  test('hasLoaded is only set after a successful roster response', () => {
    const body = refreshBody();
    const setIndex = body.indexOf('hasLoaded.value = true');
    assert.notEqual(setIndex, -1, 'hasLoaded is never set');
    // It must be inside the success branch, after the visitors assignment.
    const visitorsIndex = body.indexOf('visitors.value = result.visitors');
    assert.ok(
      visitorsIndex !== -1 && setIndex > visitorsIndex,
      'hasLoaded must be set after the roster is applied'
    );
  });

  test('overlapping polls are skipped rather than raced', () => {
    const body = refreshBody();
    assert.ok(
      body.includes('if (refreshInFlight) return'),
      'refresh() must bail out when a poll is already in flight'
    );
    assert.ok(
      body.includes('refreshInFlight = false'),
      'refresh() must clear the in-flight flag'
    );
  });

  test('the panel shows the pending state only before the first answer', () => {
    assert.ok(
      component.includes('!hasLoaded && loading'),
      'the Loading… branch must be gated on hasLoaded'
    );
    // The old shape — loading alone — is what caused the flicker.
    assert.ok(
      !/v-if="loading && liveCount === 0"/.test(component),
      'the Loading… branch must not depend on loading alone'
    );
  });

  test('the empty state is reachable once the roster has loaded', () => {
    assert.ok(
      component.includes('Nobody is connected right now.'),
      'the empty state must still exist'
    );
    // It must be the v-else-if, so it wins whenever the pending branch is false.
    assert.ok(
      /v-else-if="liveCount === 0"[^>]*>\s*Nobody is connected right now\./.test(component),
      'the empty state must be the fallback branch'
    );
  });
});
