#!/usr/bin/env node
// Publish a release with everything electron-updater needs.
//
// The build already writes the manifest — this script only uploads it. The
// failure mode it prevents is publishing the installer alone, which leaves
// every installed client reporting "Cannot find latest.yml ... 404".
//
// Usage:
//   node scripts/publish-release.mjs            # stable
//   node scripts/publish-release.mjs --beta     # prerelease
//   node scripts/publish-release.mjs --dry-run  # print what would happen
//   node scripts/publish-release.mjs --beta --notes path/to/notes.md
//
// Release notes are REQUIRED. The body comes from dist/release-notes-<version>.md
// (or --notes <path>). The script refuses to publish without one, because
// --generate-notes emits only a compare link and a release that says nothing is
// worse than no release at all.
//
// Channel rules (verified against electron-updater 6.8.11 GitHubProvider):
//   - The requested filename comes from the TAG's prerelease component, not
//     from the client's channel setting. v0.95.0-beta.1 -> beta.yml.
//   - A stable tag requests latest.yml and has NO fallback.
//   - A prerelease tag falls back to latest.yml when its channel file is
//     absent, so shipping latest.yml on a beta also works.
// This script always uploads latest.yml, and additionally as beta.yml for a
// beta, so both paths resolve.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, copyFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const distDir = path.join(repoRoot, 'dist')

const args = process.argv.slice(2)
const isBeta = args.includes('--beta')
const isDryRun = args.includes('--dry-run')

// --notes <path> overrides the default dist/release-notes-<version>.md, so notes
// can be drafted and reviewed outside the build output (which npm run build
// wipes).
const notesArgIndex = args.indexOf('--notes')
const notesOverride = notesArgIndex !== -1 ? args[notesArgIndex + 1] : null
if (notesArgIndex !== -1 && (!notesOverride || notesOverride.startsWith('--'))) {
  console.error('[release] --notes requires a file path')
  process.exit(1)
}

function run(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe', ...opts })
}

const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const version = pkg.version
const tag = `v${version}`

const installer = path.join(distDir, `ARC-OSC-Client-Setup-${version}.exe`)
const manifest = path.join(distDir, 'latest.yml')
const blockmap = `${installer}.blockmap`

for (const required of [installer, manifest]) {
  if (!existsSync(required)) {
    console.error(`[release] missing ${path.basename(required)} — run "npm run build" first`)
    process.exit(1)
  }
}

// The manifest must describe the installer we are about to upload, otherwise
// clients download one build and verify it against another's digest.
const manifestText = readFileSync(manifest, 'utf8')
if (!manifestText.includes(`ARC-OSC-Client-Setup-${version}.exe`)) {
  console.error(`[release] latest.yml does not reference version ${version}. Rebuild before publishing.`)
  process.exit(1)
}
if (!/^version:\s*(.+)$/m.test(manifestText) || manifestText.match(/^version:\s*(.+)$/m)[1].trim() !== version) {
  console.error(`[release] latest.yml version does not match package.json (${version}). Rebuild.`)
  process.exit(1)
}

const assets = [installer, manifest]
if (existsSync(blockmap)) assets.push(blockmap)

// A beta additionally publishes beta.yml so an explicit beta channel resolves
// without relying on the fallback.
let betaCopy = null
if (isBeta) {
  betaCopy = path.join(distDir, 'beta.yml')
  copyFileSync(manifest, betaCopy)
  assets.push(betaCopy)
}

console.log(`[release] version   ${version}`)
console.log(`[release] tag       ${tag}`)
console.log(`[release] channel   ${isBeta ? 'beta (prerelease)' : 'stable'}`)
console.log(`[release] assets    ${assets.map((a) => path.basename(a)).join(', ')}`)

// Resolved before the dry-run exit so --dry-run reports a missing notes file
// instead of passing and letting the real run fail.
const notesFile = notesOverride
  ? path.resolve(repoRoot, notesOverride)
  : path.join(distDir, `release-notes-${version}.md`)
const hasNotes = existsSync(notesFile)
console.log(`[release] notes     ${hasNotes ? path.relative(repoRoot, notesFile) : 'MISSING'}`)

if (isDryRun) {
  if (!hasNotes) {
    console.error(
      `[release] FAILED — no ${path.relative(repoRoot, notesFile)}.\n` +
      '  Write the notes file before releasing. Without it the release body is\n' +
      '  just GitHub\'s auto-generated compare link, which is not release notes.\n' +
      '  Pass --notes <path> to use a file outside dist/.'
    )
    if (betaCopy) rmSync(betaCopy, { force: true })
    process.exit(1)
  }
  console.log('[release] dry run — nothing uploaded')
  if (betaCopy) rmSync(betaCopy, { force: true })
  process.exit(0)
}

const existing = (() => {
  try {
    run('gh', ['release', 'view', tag, '--json', 'tagName'])
    return true
  } catch {
    return false
  }
})()

if (existing) {
  console.log(`[release] ${tag} already exists — uploading/replacing assets`)
  run('gh', ['release', 'upload', tag, ...assets, '--clobber'], { stdio: 'inherit' })
} else {
  const createArgs = ['release', 'create', tag, ...assets, '--title', `ARC-OSC Client ${version}`]
  // NOT --generate-notes. It produces nothing but a "Full Changelog" compare
  // link, which left beta.4 through beta.10 with an effectively empty body —
  // beta.3 was the last release that read like notes because it was written by
  // hand. Notes are now a required input: a release with no body is worse than
  // no release, because it looks published while telling the user nothing.
  createArgs.push('--notes-file', notesFile)
  // A beta must NOT become "latest", or stable clients would be offered it.
  if (isBeta) createArgs.push('--prerelease', '--latest=false')
  run('gh', createArgs, { stdio: 'inherit' })
}

if (betaCopy) rmSync(betaCopy, { force: true })

// Confirm the manifest is actually reachable — this is the exact fetch the
// client performs, and the step whose absence caused the original 404.
const published = run('gh', ['release', 'view', tag, '--json', 'assets', '--jq', '.assets[].name'])
const names = published.split('\n').map((s) => s.trim()).filter(Boolean)
const needed = isBeta ? ['latest.yml', 'beta.yml'] : ['latest.yml']
const missing = needed.filter((n) => !names.includes(n))
if (missing.length > 0) {
  console.error(`[release] FAILED — release is missing: ${missing.join(', ')}`)
  process.exit(1)
}
console.log(`[release] published ${tag} with ${names.length} assets`)
console.log('[release] installed clients will see this on their next check')
