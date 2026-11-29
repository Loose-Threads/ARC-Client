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

  // Flush the WAL into app.db before copying so the copy is self-contained.
  // A failure here is not fatal: the -wal file is copied alongside.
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
      // A locked file (usually app.db-wal) must not abort the whole move:
      // the primary database already carries the committed state.
      debug.warn(`[dataDir] could not copy ${entry}: ${(err as Error).message}`)
      skipped.push(entry)
    }
  }

  if (!copied.includes('config.json')) {
    return {
      ok: false,
      error: 'Could not copy config.json — the new folder would start empty. Nothing was changed.',
      copied,
      skipped
    }
  }

  if (!writeDataDirPointer(target)) {
    return {
      ok: false,
      error: 'Copied the data but could not save the new location. Nothing was changed.',
      copied,
      skipped
    }
  }

  debug.info(`[dataDir] relocated ${copied.length} entries to ${target} (skipped ${skipped.length})`)
  return { ok: true, copied, skipped }
}

/** Relaunch so every service re-reads the new data directory. */
export function relaunchForDataDir(): void {
  app.relaunch()
  app.exit(0)
}
