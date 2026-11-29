// ====
// secretsLoader — one place that knows where secrets.json lives.
//
// Containers do NOT each need their own path list. The file location is a
// property of the app, not of the container reading it, so the search
// order lives here and every container asks for the parsed object.
//
// Search order:
//   1. the data directory — the correct location; user data that must
//      survive an app update
//   2. process.cwd()      — legacy portable builds ran with the exe as cwd
//   3. app.getAppPath()   — legacy: file sat beside the packaged app
//   4. repo root          — legacy dev-mode layout
//
// Only (1) is current. The rest exist so a profile created before secrets
// moved out of the install folder keeps working.
// ====
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import debug from './debugger'

export interface Secrets {
  hyperate?: { apiKey?: string }
  openshock?: { apiToken?: string; baseUrl?: string }
  [key: string]: unknown
}

/** Every location secrets.json may live, most authoritative first. */
export function getSecretsCandidatePaths(): string[] {
  const candidates = [
    path.join(app.getPath('userData'), 'secrets.json'),
    path.join(process.cwd(), 'secrets.json'),
    path.join(app.getAppPath(), 'secrets.json'),
    path.resolve(__dirname, '..', '..', '..', 'secrets.json')
  ]
  return [...new Set(candidates)]
}

/**
 * Read and parse the first secrets.json that exists.
 *
 * Returns null when no file is found or every candidate is unreadable.
 * A malformed file is logged and skipped rather than thrown: a broken
 * secrets.json must not stop the app from starting.
 */
export function loadSecrets(): Secrets | null {
  for (const secretsPath of getSecretsCandidatePaths()) {
    try {
      if (!fs.existsSync(secretsPath)) continue
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'))
      if (parsed && typeof parsed === 'object') return parsed as Secrets
    } catch (err) {
      debug.warn(`[secrets] could not read ${secretsPath}: ${(err as Error).message}`)
    }
  }
  return null
}
