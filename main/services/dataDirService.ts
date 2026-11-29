// ====
// dataDirService — relocate the user's data directory.
//
// The move is copy -> verify -> write pointer -> relaunch. It is never a
// move-in-place: a half-moved profile means a corrupt SQLite file, and the
// user would have no way back.
//
// What gets copied is an explicit allowlist, not the whole folder. The
// Chromium caches (Cache, GPUCache, Code Cache, Local Storage, ...) are
// large, regenerable, and frequently locked by the running process, so
// copying them would be slow and would fail on locked files. They are
// recreated in the new location on next launch.
// ====
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import debug from './debugger'
import { writeDataDirPointer } from '../bootstrap'
import { closeDb } from './sqlDbService'
import configManager from './configManager'

/** Files and folders that make up a profile. Everything else is cache. */
const PROFILE_ENTRIES = [
  'config.json',
  'config.json.bak',
  'app.db',
  'app.db-wal',
  'app.db-shm',
  'heartrate.db',
  'heartrate.db-wal',
  'heartrate.db-shm',
  'secrets.json',
  'whisper-models',
  'vosk-models',
  'logs'
]

export interface RelocateResult {
  ok: boolean
  error?: string
  copied: string[]
  skipped: string[]
}

function isSubPath(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function copyEntry(source: string, target: string): Promise<void> {
  const stat = await fsp.stat(source)
  if (stat.isDirectory()) {
    await fsp.cp(source, target, { recursive: true, force: true })
    return
  }
  await fsp.mkdir(path.dirname(target), { recursive: true })
  await fsp.copyFile(source, target)
}

/**
 * Copy the profile from `from` to `to`, then persist the pointer.
 *
 * The caller is responsible for relaunching: the running process still has
 * the old database open and the old paths cached in every service.
 */
export async function relocateDataDir(from: string, to: string): Promise<RelocateResult> {
  const source = path.resolve(from)
  const target = path.resolve(to)
  const copied: string[] = []
  const skipped: string[] = []

  if (source === target) {
    return { ok: false, error: 'The new folder is the same as the current one.', copied, skipped }
  }
  if (isSubPath(source, target) || isSubPath(target, source)) {
    return {
      ok: false,
      error: 'The new folder cannot be inside the current one (or the other way around).',
      copied,
      skipped
    }
  }
  if (!fs.existsSync(source)) {
    return { ok: false, error: `Current data folder does not exist: ${source}`, copied, skipped }
  }

  try {
    await fsp.mkdir(target, { recursive: true })
  } catch (err) {
    return { ok: false, error: `Cannot create ${target}: ${(err as Error).message}`, copied, skipped }
  }

  // Freeze config writes and flush the WAL before copying, so the copy is
  // self-contained and nothing writes to the old path mid-move.
  configManager.setRelocating(true)
  try {
    closeDb()
  } catch (err) {
    debug.warn(`[dataDir] closeDb before copy failed: ${(err as Error).message}`)
  }

  for (const entry of PROFILE_ENTRIES) {
    const sourcePath = path.join(source, entry)
    if (!fs.existsSync(sourcePath)) {
      skipped.push(entry)
      continue
    }
    try {
      await copyEntry(sourcePath, path.join(target, entry))
      copied.push(entry)
    } catch (err) {
      // A locked -wal/-shm sidecar must not abort the whole move: the
      // primary database already carries the committed state. app.db
      // itself is checked below and DOES abort.
      debug.warn(`[dataDir] could not copy ${entry}: ${(err as Error).message}`)
      skipped.push(entry)
    }
  }

  // Every failure path must unfreeze config writes, otherwise the app is
  // left unable to save settings for the rest of the session.
  const fail = (error: string): RelocateResult => {
    configManager.setRelocating(false)
    return { ok: false, error, copied, skipped }
  }

  if (!copied.includes('config.json')) {
    return fail('Could not copy config.json — the new folder would start empty. Nothing was changed.')
  }

  // The database is the user's history. If it existed but could not be
  // copied, the move must fail rather than silently strand the data in the
  // old folder while the UI reports success.
  const dbExisted = fs.existsSync(path.join(source, 'app.db'))
  if (dbExisted && !copied.includes('app.db')) {
    return fail('Could not copy app.db (it may be locked by another process). Nothing was changed — close other ARC-OSC Client windows and try again.')
  }

  if (!writeDataDirPointer(target)) {
    return fail('Copied the data but could not save the new location. Nothing was changed.')
  }

  debug.info(`[dataDir] relocated ${copied.length} entries to ${target} (skipped ${skipped.length})`)
  // Left frozen on success: the process is about to be replaced, and any
  // write between here and relaunch would target the old directory.
  return { ok: true, copied, skipped }
}

/** Relaunch so every service re-reads the new data directory. */
export function relaunchForDataDir(): void {
  app.relaunch()
  app.exit(0)
}
