// Bootstrap — MUST be imported first in index.ts.
//
// Resolves the data directory before any service constructor runs
// (debugger, configManager, sqlDbService and crashReportStore all read
// app.getPath('userData') at construction time).
//
// Resolution order:
//   1. ARC_DATA_DIR env var (tests, power users, CI)
//   2. %APPDATA%\ARC-OSC Client\data-location.json  -> { "dataDir": "D:\\ARC" }
//   3. %LOCALAPPDATA%\ARC-OSC Client
//
// The pointer file deliberately lives OUTSIDE the data directory: if it
// lived inside, relocating the data would move the pointer with it and
// the next launch would fall back to the default.
//
// The old implementation used path.join(process.cwd(), 'userdata'), which
// is relative to the working directory rather than the executable. A
// shortcut with a different "Start in" folder silently created a second,
// empty profile. Every path here is absolute.
import { app } from 'electron'
import path from 'node:path'
import fs from 'node:fs'

const APP_FOLDER_NAME = 'ARC-OSC Client'
const POINTER_FILENAME = 'data-location.json'

/** %APPDATA%\ARC-OSC Client — holds the pointer file only, never user data. */
function appDataRoot(): string {
  return path.join(app.getPath('appData'), APP_FOLDER_NAME)
}

/** %LOCALAPPDATA%\ARC-OSC Client, falling back to %APPDATA% when unset. */
function defaultDataDir(): string {
  const localAppData = process.env.LOCALAPPDATA
  if (localAppData && localAppData.trim()) {
    return path.join(localAppData.trim(), APP_FOLDER_NAME)
  }
  return path.join(app.getPath('appData'), APP_FOLDER_NAME)
}

function pointerPath(): string {
  return path.join(appDataRoot(), POINTER_FILENAME)
}

/** Read the persisted data-directory pointer. Returns null when absent or malformed. */
export function readDataDirPointer(): string | null {
  try {
    const raw = fs.readFileSync(pointerPath(), 'utf8')
    const parsed = JSON.parse(raw) as { dataDir?: unknown }
    const dir = parsed?.dataDir
    if (typeof dir !== 'string' || !dir.trim()) return null
    return path.resolve(dir.trim())
  } catch {
    return null
  }
}

/** Persist the data-directory pointer. Returns false when the write fails. */
export function writeDataDirPointer(dir: string): boolean {
  try {
    const target = pointerPath()
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, JSON.stringify({ dataDir: path.resolve(dir) }, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

function resolveDataDir(): string {
  const override = process.env.ARC_DATA_DIR
  if (override && override.trim()) return path.resolve(override.trim())
  return readDataDirPointer() ?? defaultDataDir()
}

function ensureDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true })
    return true
  } catch {
    return false
  }
}

const requestedDataDir = resolveDataDir()
// A pointer can outlive the folder it names (external drive unplugged,
// user deleted it). Fall back to the default rather than failing to boot.
const dataDir = ensureDir(requestedDataDir) ? requestedDataDir : defaultDataDir()
ensureDir(dataDir)
app.setPath('userData', dataDir)

/** Fixed directory that owns the pointer file. Stable across data relocations. */
export const bootstrapDir = appDataRoot()
/** The resolved data directory (config.json, app.db, models, logs). */
export const resolvedDataDir = dataDir
/** True when the user has never chosen a data directory and no profile exists yet. */
export const isFirstRun =
  !process.env.ARC_DATA_DIR &&
  readDataDirPointer() === null &&
  !fs.existsSync(path.join(dataDir, 'config.json'))
/** False when another instance already owns the lock; index.ts must quit. */
export const hasSingleInstanceLock = app.requestSingleInstanceLock()
