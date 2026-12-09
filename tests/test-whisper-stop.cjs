// ============================================================================
// ARC-Client Whisper stop lifecycle test suite
// ============================================================================
//
// Regression tests for: "Whisper start and then stop stays with Stopping...
// but never stops so it cannot be started again."
//
// Root cause: stop() bumped workerGeneration before asking the worker to shut
// down. The worker's own 'exit' handler compares its captured generation
// against the current one and returns early when they differ — so the very
// exit that stop() was waiting for was discarded as "superseded". Nothing then
// moved engineState off 'stopping', the renderer's Start button stayed
// disabled, and the only recovery was an app restart.
//
// start() already bumps the generation when it creates the next worker, which
// is what makes a *replaced* worker's late exit a no-op. The bump in stop() was
// redundant and actively harmful.
//
// These tests drive the real WhisperAddon against a fake worker so the whole
// state machine is exercised without Electron, without a model, and without
// the native whisper addon.
//
// Run from the repository root:
//
//   npm run test:whisper
// ============================================================================
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-whisper-build-'));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-whisper-data-'));

// ── Compile the addon ────────────────────────────────────────────────────
const tsc = path.join(repoRoot, 'node_modules', '.bin', 'tsc.cmd');
const compile = spawnSync(
  tsc,
  [
    path.join(repoRoot, 'main/containers/whisper/whisper.ts'),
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
  throw new Error(`Failed to compile whisper addon for testing:\n${compile.stdout}\n${compile.stderr}`);
}

// ── Stub electron + the services that need a real app ────────────────────
const originalResolve = Module._resolveFilename;
const stubFor = (name, exports) => {
  require.cache[name] = { id: name, filename: name, loaded: true, exports };
};
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === 'electron') return 'electron-stub';
  return originalResolve.call(this, request, parent, ...rest);
};
stubFor('electron-stub', {
  app: {
    isPackaged: false,
    getPath: () => dataDir,
    getAppPath: () => repoRoot
  }
});

// configManager: the addon only reads whisper config + command list.
const whisperConfig = {
  enabled: false,
  autostart: false,
  modelPath: path.join(dataDir, 'ggml-tiny.en.bin'),
  inputDeviceId: null,
  inputGain: 1,
  minInputLevel: 1,
  minUtteranceMs: 350,
  commands: []
};
const configManagerPath = path.join(buildDir, 'services', 'configManager.js');
stubFor(configManagerPath, {
  __esModule: true,
  default: {
    getWhisperConfig: () => ({ ...whisperConfig }),
    updateWhisperConfig: () => true,
    getAppSettings: () => ({}),
    updateAppSettings: () => true
  }
});

// debugger: keep the test output clean.
const debuggerPath = path.join(buildDir, 'services', 'debugger.js');
stubFor(debuggerPath, {
  __esModule: true,
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    logError: () => {},
    trace: () => {}
  }
});

// A real model file has to exist or start() bails at the loading-model step.
const modelPath = whisperConfig.modelPath;
fs.writeFileSync(modelPath, Buffer.alloc(51 * 1024 * 1024, 0));
// GGML magic so the size/magic validation passes.
const fd = fs.openSync(modelPath, 'r+');
const magic = Buffer.alloc(4);
magic.writeUInt32LE(0x67676d6c, 0);
fs.writeSync(fd, magic, 0, 4, 0);
fs.closeSync(fd);

// ── Fake Worker ──────────────────────────────────────────────────────────
// Mirrors the real worker closely enough for the lifecycle: it answers 'init'
// with 'ready', and it exits when it receives 'shutdown' — unless the test has
// wedged it, which is the failure the watchdog exists for.
class FakeWorker {
  constructor() {
    this.handlers = new Map();
    this.terminated = false;
    this.exitCode = null;
    this.received = [];
    FakeWorker.instances.push(this);
  }
  on(event, handler) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(handler);
    return this;
  }
  emit(event, ...args) {
    for (const handler of this.handlers.get(event) ?? []) handler(...args);
  }
  postMessage(message) {
    this.received.push(message);
    if (message && message.type === 'init') {
      // Answer asynchronously like the real worker.
      setImmediate(() => this.emit('message', { type: 'ready' }));
    }
    if (message && message.type === 'shutdown' && !FakeWorker.wedged) {
      setImmediate(() => this.exit(0));
    }
  }
  terminate() {
    this.terminated = true;
    setImmediate(() => this.exit(1));
  }
  exit(code) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit('exit', code);
  }
}
FakeWorker.instances = [];
FakeWorker.wedged = false;

const workerThreadsPath = path.join(buildDir, 'containers', 'whisper', 'whisper.js');
const addonPath = workerThreadsPath;

// Inject the fake Worker in place of node:worker_threads. Builtins are not
// served from require.cache, so this has to hook Module._load itself.
const workerThreadsStub = { Worker: FakeWorker };
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'node:worker_threads' || request === 'worker_threads') {
    return workerThreadsStub;
  }
  return originalLoad.call(this, request, parent, isMain);
};

/** Load a fresh WhisperAddon with a fake worker. */
function freshAddon() {
  delete require.cache[require.resolve(addonPath)];
  const mod = require(addonPath);
  const Addon = mod.default ?? mod;
  const addon = new Addon();
  // Bypass worker-file resolution so no real bundle is needed.
  addon.workerFile = __filename;
  return addon;
}

/** Wait for the next macrotask so setImmediate/exit handlers can run. */
function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const oscStub = { isListening: true, sendMessage: () => {} };

let addon;

describe('whisper stop lifecycle', () => {
  beforeEach(() => {
    FakeWorker.instances.length = 0;
    FakeWorker.wedged = false;
    addon = freshAddon();
  });

  afterEach(() => {
    try {
      addon.stop();
    } catch {
      /* ignore */
    }
  });

  test('start reaches running', async () => {
    const ok = await addon.start(oscStub);
    assert.equal(ok, true);
    assert.equal(addon.getStatus().engineState, 'running');
  });

  test('stop settles to stopped, not stuck on stopping', async () => {
    await addon.start(oscStub);
    addon.stop();
    assert.equal(addon.getStatus().engineState, 'stopping');
    await tick(30);
    assert.equal(addon.getStatus().engineState, 'stopped', 'the worker exit must settle the state');
  });

  test('enabled goes false after stop so the UI can start again', async () => {
    await addon.start(oscStub);
    assert.equal(addon.getStatus().enabled, true);
    addon.stop();
    await tick(30);
    assert.equal(addon.getStatus().enabled, false);
  });

  test('start works again after a stop', async () => {
    await addon.start(oscStub);
    addon.stop();
    await tick(30);
    const ok = await addon.start(oscStub);
    assert.equal(ok, true);
    assert.equal(addon.getStatus().engineState, 'running');
  });

  test('a wedged worker is settled by the watchdog', async () => {
    await addon.start(oscStub);
    // Wedge the worker: it ignores 'shutdown' and terminate() never exits.
    FakeWorker.wedged = true;
    const worker = FakeWorker.instances[FakeWorker.instances.length - 1];
    worker.terminate = () => { worker.terminated = true };
    addon.stop();
    assert.equal(addon.getStatus().engineState, 'stopping');
    // The watchdog is 2.5s; give it room.
    await tick(3000);
    assert.equal(addon.getStatus().engineState, 'stopped', 'the watchdog must not leave the UI stuck');
    assert.equal(addon.getStatus().enabled, false);
  });

  test('stopping during init does not report an error', async () => {
    const starting = addon.start(oscStub);
    // Stop before init resolves.
    addon.stop();
    await starting;
    await tick(30);
    const status = addon.getStatus();
    assert.notEqual(status.engineState, 'error', 'a deliberate stop must never surface as an error');
    assert.equal(status.engineState, 'stopped');
  });

  test('stopping when already stopped is a no-op', async () => {
    addon.stop();
    assert.equal(addon.getStatus().engineState, 'stopped');
  });
});

// ── Gradual command ramps ────────────────────────────────────────────────
// A gradual parameter eases from the opposite value to the target over a
// user-set duration instead of snapping. These tests read the OSC traffic the
// addon emits, so they verify the actual interpolation rather than the setting.

/** Collect every OSC send the addon makes. */
function captureOsc() {
  const sends = [];
  const osc = {
    isListening: true,
    sendOscArgs: (address, args) => {
      sends.push({ address, type: args[0].type, value: args[0].value, at: Date.now() });
    }
  };
  return { osc, sends };
}

/** Build a command with one parameter, in the shape the UI saves. */
function makeCommand(overrides) {
  return {
    id: 'cmd-1',
    name: 'Lights up',
    phrase: 'lights up',
    reversePhrase: 'lights down',
    matchType: 'contains',
    enabled: true,
    parameters: [
      {
        address: '/avatar/parameters/Lights',
        type: 'f',
        value: 1,
        reverseValue: 0,
        mode: 'gradual',
        durationMs: 400,
        ...overrides
      }
    ]
  };
}

/** Fire a command through the public match path so fireCommand runs. */
function fire(addon, command, direction = 'forward') {
  // matchCommands reads the live config, so the command has to be installed
  // there — that is also what makes edits apply without an engine restart.
  whisperConfig.commands = [command];
  const phrase = direction === 'forward' ? command.phrase : command.reversePhrase;
  addon.matchCommands(phrase);
}

describe('whisper gradual commands', () => {
  beforeEach(() => {
    FakeWorker.instances.length = 0;
    FakeWorker.wedged = false;
    addon = freshAddon();
  });

  afterEach(() => {
    try {
      addon.stop();
    } catch {
      /* ignore */
    }
  });

  test('a gradual float ramps instead of snapping', async () => {
    const { osc, sends } = captureOsc();
    addon.oscService = osc;
    const command = makeCommand({ durationMs: 400 });
    fire(addon, command);
    // Let the ramp run to completion.
    await tick(600);
    assert.ok(sends.length >= 4, `expected several ramp steps, got ${sends.length}`);
    const values = sends.map((s) => s.value);
    // Monotonic increase from 0 toward 1.
    for (let i = 1; i < values.length; i++) {
      assert.ok(values[i] >= values[i - 1], 'ramp must not go backwards');
    }
    assert.equal(values[0], 0, 'the ramp must start at the opposite value');
    assert.equal(values[values.length - 1], 1, 'the ramp must land exactly on the target');
    assert.ok(values.some((v) => v > 0 && v < 1), 'there must be at least one intermediate value');
  });

  test('a gradual reverse ramps back down', async () => {
    const { osc, sends } = captureOsc();
    addon.oscService = osc;
    const command = makeCommand({ durationMs: 400 });
    fire(addon, command, 'reverse');
    await tick(600);
    const values = sends.map((s) => s.value);
    assert.equal(values[0], 1, 'reverse must start at the forward value');
    assert.equal(values[values.length - 1], 0);
  });

  test('a normal parameter still snaps in one send', async () => {
    const { osc, sends } = captureOsc();
    addon.oscService = osc;
    const command = makeCommand({ mode: 'normal' });
    fire(addon, command);
    await tick(300);
    assert.equal(sends.length, 1, 'normal mode must send exactly once');
    assert.equal(sends[0].value, 1);
  });

  test('a bool parameter ignores gradual and snaps', async () => {
    const { osc, sends } = captureOsc();
    addon.oscService = osc;
    const command = makeCommand({ type: 'bool', value: true, reverseValue: false, mode: 'gradual' });
    fire(addon, command);
    await tick(300);
    assert.equal(sends.length, 1, 'bool cannot ramp, so it must send once');
  });

  test('the ramp duration is clamped to 15s', async () => {
    const { osc, sends } = captureOsc();
    addon.oscService = osc;
    const command = makeCommand({ durationMs: 600_000 });
    fire(addon, command);
    await tick(300);
    // A 600s ramp would still be at ~0 after 300ms; a clamped 15s ramp has
    // already produced several intermediate steps.
    assert.ok(sends.length >= 3, 'a clamped ramp must still be progressing');
    assert.ok(sends[sends.length - 1].value < 1, 'a 15s ramp must not have finished yet');
  });

  test('stopping the engine cancels an in-flight ramp', async () => {
    const { osc, sends } = captureOsc();
    addon.oscService = osc;
    const command = makeCommand({ durationMs: 3000 });
    fire(addon, command);
    await tick(200);
    const before = sends.length;
    addon.stop();
    await tick(300);
    assert.equal(sends.length, before, 'no OSC may be sent after the engine stops');
  });
});
