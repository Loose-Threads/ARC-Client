// ============================================================================
// ARC-Client renderer template binding test suite
// ============================================================================
//
// Regression test for: "the OSC page doesn't display/load anything".
//
// The OSC page renders blank because its template references six bindings
// that the sibling state factory returns but the <script setup> block never
// destructures:
//
//   forcedOscMode, setForcedOscMode,
//   discoveredVrchat, selectedVrchatIp,
//   refreshDiscoveredVrchat, selectVrchat
//
// Vue resolves an unbound template identifier through the render context, so
// `discoveredVrchat.length` throws a TypeError during render and the whole
// page fails to mount. The IPC chain (preload -> main) was intact the whole
// time, which is why the bug looked like a backend problem.
//
// `npm run typecheck:web` does NOT catch this: plain `tsc` does not type
// check Vue templates, so the missing destructures sail through.
//
// This suite compiles every renderer page with @vue/compiler-sfc and asserts
// that the template only references identifiers the script block actually
// binds. It runs under plain Node with no Electron and no build step.
//
// Run from the repository root:
//
//   npm run test:renderer
// ============================================================================
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const pagesDir = path.join(repoRoot, 'renderer', 'src', 'pages');
const componentsDir = path.join(repoRoot, 'renderer', 'src', 'components');

// @vue/compiler-sfc ships with the Vue toolchain the renderer already uses.
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');

/**
 * Compile one SFC and return the identifiers its template references that the
 * script block does not bind.
 *
 * @param {string} file Absolute path to the .vue file.
 * @returns {{ unresolved: string[], errors: string[] }}
 */
function analyseSfc(file) {
  const source = fs.readFileSync(file, 'utf8');
  const { descriptor, errors } = parse(source, { filename: file });
  if (errors.length) {
    return { unresolved: [], errors: errors.map((e) => e.message || String(e)) };
  }
  if (!descriptor.template) {
    return { unresolved: [], errors: [] };
  }
  // Placeholder pages have no script block at all — nothing to resolve against.
  if (!descriptor.script && !descriptor.scriptSetup) {
    return { unresolved: [], errors: [] };
  }

  let bindings;
  try {
    bindings = compileScript(descriptor, { id: file }).bindings;
  } catch (err) {
    return { unresolved: [], errors: [err.message] };
  }

  const compiled = compileTemplate({
    source: descriptor.template.content,
    filename: file,
    id: file,
    compilerOptions: { bindingMetadata: bindings }
  });
  if (compiled.errors.length) {
    return {
      unresolved: [],
      errors: compiled.errors.map((e) => e.message || String(e))
    };
  }

  const known = new Set(Object.keys(bindings));
  const unresolved = [
    ...new Set(
      [...compiled.code.matchAll(/_ctx\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1])
    )
  ].filter((name) => !known.has(name));

  return { unresolved, errors: [] };
}

describe('renderer page templates', () => {
  const pageFiles = fs
    .readdirSync(pagesDir)
    .filter((f) => f.endsWith('.vue'))
    .map((f) => path.join(pagesDir, f));

  test('every page compiles without template errors', () => {
    const failures = [];
    for (const file of pageFiles) {
      const { errors } = analyseSfc(file);
      if (errors.length) {
        failures.push(`${path.basename(file)}: ${errors.join('; ')}`);
      }
    }
    assert.deepEqual(failures, [], `Template compile errors:\n${failures.join('\n')}`);
  });

  test('no page references a template identifier the script does not bind', () => {
    const failures = [];
    for (const file of pageFiles) {
      const { unresolved } = analyseSfc(file);
      if (unresolved.length) {
        failures.push(
          `${path.basename(file)}: ${unresolved.sort().join(', ')}`
        );
      }
    }
    assert.deepEqual(
      failures,
      [],
      `Unbound template identifiers (these throw at render time and blank the page):\n${failures.join('\n')}`
    );
  });

  test('the OSC page binds every identifier its template uses', () => {
    // The specific regression: these six were returned by the state factory
    // but never destructured, so the page threw on first render.
    const oscPage = path.join(pagesDir, 'OscPage.vue');
    const { unresolved } = analyseSfc(oscPage);
    assert.deepEqual(
      unresolved,
      [],
      `OscPage.vue references unbound identifiers: ${unresolved.join(', ')}`
    );
  });
});

// Components were not covered originally, so a blank-page bug in a shared
// component would have shipped the same way the OSC page did. The visitor
// panel is mounted on every page, which makes an unbound identifier there
// worse than in a single page.
describe('renderer component templates', () => {
  const componentFiles = fs.existsSync(componentsDir)
    ? fs
        .readdirSync(componentsDir)
        .filter((f) => f.endsWith('.vue'))
        .map((f) => path.join(componentsDir, f))
    : [];

  test('every component compiles without template errors', () => {
    const failures = [];
    for (const file of componentFiles) {
      const { errors } = analyseSfc(file);
      if (errors.length) {
        failures.push(`${path.basename(file)}: ${errors.join('; ')}`);
      }
    }
    assert.deepEqual(failures, [], `Template compile errors:\n${failures.join('\n')}`);
  });

  test('no component references a template identifier the script does not bind', () => {
    const failures = [];
    for (const file of componentFiles) {
      const { unresolved } = analyseSfc(file);
      if (unresolved.length) {
        failures.push(`${path.basename(file)}: ${unresolved.sort().join(', ')}`);
      }
    }
    assert.deepEqual(
      failures,
      [],
      `Unbound template identifiers (these throw at render time):\n${failures.join('\n')}`
    );
  });
});

// Regression test for: "the panel moderating on the client is in the beta2
// build or did it regress? i cannot see it anywhere".
//
// App.vue inlined the whole main view in its own template and only fell through
// to <router-view> for every OTHER path. MainPage.vue was therefore dead code:
// the dashboard, the heart-rate card and the visitor controls were all built,
// committed, and never mounted.
//
// A page that nothing routes to is invisible in exactly the same way an unbound
// template identifier is — the build passes, the tests pass, and the feature is
// simply absent. This asserts the router is the only thing that renders a route.
describe('renderer routing', () => {
  const appPath = path.join(repoRoot, 'renderer', 'src', 'App.vue');
  const routerPath = path.join(repoRoot, 'renderer', 'src', 'router.ts');

  test('App.vue renders every route through the router', () => {
    const source = fs.readFileSync(appPath, 'utf8');
    assert.ok(
      source.includes('<router-view'),
      'App.vue must render a router-view'
    );
    assert.ok(
      !/route\.path\s*===\s*['"]\/['"]/.test(source),
      'App.vue must not special-case the root path — that inlines the main view and makes MainPage.vue dead code'
    );
  });

  test('every page component is reachable from the router', () => {
    const routerSource = fs.readFileSync(routerPath, 'utf8');
    const routed = new Set(
      [...routerSource.matchAll(/import\(['"]\.\/pages\/([^'"]+)['"]\)/g)].map((m) => m[1])
    );
    const pageFiles = fs
      .readdirSync(pagesDir)
      .filter((f) => f.endsWith('.vue'))
      .map((f) => f);
    const unrouted = pageFiles.filter((f) => !routed.has(f));
    assert.deepEqual(
      unrouted,
      [],
      `These pages exist but nothing routes to them, so they can never render:\n${unrouted.join('\n')}`
    );
  });
});
