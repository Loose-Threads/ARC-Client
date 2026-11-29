import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { bootstrapDir } from '../bootstrap'

// The encryption key must NOT depend on the data directory. Users can
// relocate their data folder from Settings, and a key derived from that
// path would silently invalidate every saved password, OpenShock token
// and session cookie the moment they did.
//
// Key material is therefore anchored to `bootstrapDir` — the fixed
// %APPDATA%\ARC-OSC Client folder that owns the data-location pointer —
// plus the hostname, which keeps the "same machine only" property.
function deriveKey(material: string): Buffer {
  return crypto.createHash('sha256').update(material).digest()
}

function currentKey(): Buffer {
  return deriveKey(bootstrapDir + os.hostname())
}

/**
 * Key materials used by earlier builds, tried in order when a value fails
 * to decrypt with the current key.
 *
 * This recovers a profile that was ALREADY in the resolved data directory
 * when the key derivation changed — the common case for anyone who ran a
 * build between the data-dir change and this one.
 *
 * It does NOT recover a portable profile left beside an old extracted exe:
 * `app.getPath('userData')` here is already the NEW directory, and
 * `process.cwd()` is the installed app's working directory, not the old
 * portable root. Portable installs are hard-dropped, so a user copying
 * config.json across by hand keeps their settings but must re-enter saved
 * passwords and tokens.
 */
function legacyKeys(): Buffer[] {
  const hostname = os.hostname()
  const candidates = [
    app.getPath('userData') + hostname,
    path.join(process.cwd(), 'userdata') + hostname
  ]
  return [...new Set(candidates)].map(deriveKey)
}

function decryptWith(key: Buffer, encryptedData: string): string | null {
  try {
    const combined = Buffer.from(encryptedData, 'hex')
    if (combined.length <= 32) return null
    const iv = combined.subarray(0, 16)
    const authTag = combined.subarray(16, 32)
    const encrypted = combined.subarray(32)
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(authTag)
    return decipher.update(encrypted, undefined, 'utf8') + decipher.final('utf8')
  } catch {
    return null
  }
}

function encryptWith(key: Buffer, plaintext: string): string | null {
  try {
    if (!plaintext) return null
    const iv = crypto.randomBytes(16)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('hex')
  } catch {
    return null
  }
}

/**
 * Encrypts data using AES-256-GCM with a machine-specific key.
 */
function encryptData(plaintext: string): string | null {
  return encryptWith(currentKey(), plaintext)
}

/**
 * Decrypts data encrypted with encryptData().
 *
 * Falls back to legacy key materials so a profile written before the key
 * was decoupled from the data path still decrypts. The caller is expected
 * to persist the re-encrypted value; `decryptDataWithMigration` does that
 * bookkeeping for configManager.
 */
function decryptData(encryptedData: string): string | null {
  if (!encryptedData) return null
  const direct = decryptWith(currentKey(), encryptedData)
  if (direct !== null) return direct
  for (const key of legacyKeys()) {
    const legacy = decryptWith(key, encryptedData)
    if (legacy !== null) return legacy
  }
  return null
}

/**
 * Decrypt, and when a legacy key was needed, return the value re-encrypted
 * with the current key so the caller can persist it and stop paying the
 * fallback cost.
 */
function decryptDataWithMigration(encryptedData: string): { value: string | null; migrated: string | null } {
  if (!encryptedData) return { value: null, migrated: null }
  const direct = decryptWith(currentKey(), encryptedData)
  if (direct !== null) return { value: direct, migrated: null }
  for (const key of legacyKeys()) {
    const legacy = decryptWith(key, encryptedData)
    if (legacy !== null) {
      return { value: legacy, migrated: encryptWith(currentKey(), legacy) }
    }
  }
  return { value: null, migrated: null }
}

export { encryptData, decryptData, decryptDataWithMigration }