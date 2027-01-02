<div align="center">

# ARC-OSC Client

**The desktop bridge between VRChat and your ARC-OSC server**

[![Version](https://img.shields.io/badge/version-0.97.0-blue.svg)](https://github.com/Loose-Threads/ARC-Client/releases)
[![Electron](https://img.shields.io/badge/electron-33.0.0-47848F.svg?logo=electron&logoColor=white)](https://electronjs.org/)
[![License](https://img.shields.io/badge/license-ComfyChloe%20Non--Commercial%20Copyleft%20License%201.2-lightgrey.svg)](LICENSE)
[![Status](https://img.shields.io/badge/status-Stable-brightgreen.svg)]()

*Your avatar, controlled from the web — privately, and with the source open.*

---

[Features](#-features) • [Install](#-install) • [First run](#-first-run) • [Updates](#-updates) • [Troubleshooting](#-troubleshooting) • [For developers](#-for-developers)

</div>

---

## What this is

VRChat speaks OSC over UDP on your own machine. Your ARC-OSC server lives on the
web. Something has to sit in between and carry the traffic both ways — that is
this app.

```
VRChat  ──OSC/UDP──▶  ARC-OSC Client  ──WebSocket──▶  ARC-OSC Server
        ◀──────────                  ◀────────────
```

It also does the things that only make sense on your machine: heart-rate
trackers, haptic devices, speech recognition, VR overlays, and the VRChat API.

> **Transparency.** The source is public so you can see exactly what runs on your
> PC. Nothing is sent anywhere except your own ARC-OSC server and the services
> you explicitly connect.

---

## ✨ Features

### 🌐 ARC server bridge

Sign in with your ARC-OSC account and the client keeps a WebSocket open to the
server. Avatar parameters flow both ways in real time, so a panel someone opens
in their browser moves your avatar immediately.

- Live, Beta, or a custom server URL
- Automatic reconnection
- Per-connection transmit toggle, so you can pause sending without disconnecting

### 📡 OSC connections

Manage up to **20 simultaneous OSC endpoints** — useful when several apps want
your OSC data at once.

- Independent incoming and outgoing ports per endpoint
- Enable/disable each endpoint without deleting it
- Optional WebSocket forwarding per outgoing endpoint

### 🔍 OSC-Query discovery

Automatic discovery of OSC-compatible apps on your network via **mDNS/Bonjour**,
including VRChat's own OSC Query service.

- Finds services without you typing an IP
- VRChat instance picker, so you can choose which instance to bind to
- Per-path ignore list, so noisy parameters never reach the server
- Blocked-parameter list, showing what the server is suppressing

### 💓 HypeRate heart rate

Stream your heart rate into avatar parameters.

- Multiple tracker IDs, with a primary selected
- Custom names per tracker
- Reconnects automatically when the tracker drops
- Live BPM graph with zoom and pan, snapping back to live when you zoom out
- Ranges from 1 minute to 30 days, plus a custom date range

### 🎮 VRChat account

Optional VRChat API login, with full 2FA support. Everything here is opt-in —
the client works without it.

- Account info and statistics
- **Auto-Status** — up to 8 status presets, triggered by OSC parameters or by
  scheduled time windows, with a fallback status. It detects a status you
  changed elsewhere and will not overwrite it. Enable it explicitly, and choose
  whether it starts with the client. OSC parameters live under
  `/avatar/parameters/ARCOSC/VRCStatus`.
- **Auto-Inviter** — answer VRChat invite requests automatically while you are
  in a world *(experimental)*. Choose what happens when someone asks you for an
  invite and when someone invites you, pick friends from a searchable list with
  profile images, set a per-player cooldown, and optionally skip requests once
  the instance reaches a player limit. It can start with the client and exposes
  OSC parameters under `/avatar/parameters/ARCOSC/auto-inviter/`.
- **Calendar** — browse VRChat events *(in progress — placeholder page)*

### 🦮 OSC Leash

Turn PhysBone leash inputs into movement. Get pulled around by your friends.

- Forward, back, left, right, up, down
- Separate walk and run thresholds
- Dead zones, strength multiplier, up/down compensation
- Multiple leashes at once
- Optional autostart
- `Leash_*` parameters stay local and are never forwarded to the server

See the [OSC Leash setup guide](Guides/OSC-Leash%20Setup.md) for the avatar side.

### 🎮 OscGoesBrrr — haptic devices

Connect Bluetooth haptic devices through **Intiface Central** and drive them from
avatar contacts.

- Responds to VRCFury Haptics and TPS penetration
- Multiple devices, each configured independently
- Filter by source: touch, penetration, frot — self or others
- Depth-based or motion-based vibration
- Intensity multiplier, idle baseline
- Battery level and live activity per device

### 🔔 VR overlay notifications

Send notifications into VR. Configured in **Settings → Notifications**.

| Target | Default port |
|---|---|
| **XSOverlay** | 42070 |
| **OVR Toolkit** | 11450 |

Each target is independent — enable either or both. Sources are individually
toggleable: panel connections and disconnections, avatar changes, and staff
notices. Visitor alerts are chosen per panel on the main dashboard with
**Notify on connect**. Duration, opacity and volume apply to XSOverlay; OVR
Toolkit uses its own popup appearance.

OVR Toolkit can also mirror notifications to the **wristwatch** (persisting until
dismissed) and report **OscGoesBrrr battery levels** there.

Each target reconnects on its own, so starting the overlay after the client still
works. The recent-notification log shows which targets accepted each delivery.

### 🎙️ Whisper speech recognition

Offline speech-to-text using whisper.cpp. Nothing leaves your machine.

- Utterance-level transcription
- Voice commands that set OSC parameters, with a trigger phrase and an optional
  reverse phrase
- **Normal** commands fire every parameter at once; **Timeline** commands fire
  each parameter at its own offset, with a dope sheet showing when each one
  fires or ramps
- **Spoken Values** — map a spoken key to a number, so a command can use what
  you said (for example "20" meaning "20 meters")
- Ships as a bundled worker — no Python, no .NET, no extra install
- Download the tiny English model in-app, or browse all models and point at a
  local file

> **Input threshold has a 1% floor.** Whisper only transcribes once the input
> level drops below your threshold for 800 ms. A threshold of 0 used to mean
> "gate disabled", which held the gate open forever — nothing flushed on
> silence, so transcription waited for the 30-second cap and the buffer grew
> without bound. 0 is now clamped to 1%. Raise it if room noise keeps the gate
> open.

### ⚡ OpenShock

Control shockers, manage sharing, and view control logs.

### 🗓️ VRC Timeline

Browse VRChat community events without leaving the client *(experimental — opens
vrc.tl in an embedded view)*.

### 🛡️ Panel moderation

The main dashboard lists your panels with their live state, and each panel has
an inline visitor list.

- See who is connected right now, and who visited in the last 48 hours
- Disconnect a visitor
- Ban a visitor for a server-configured window, with a confirmation step
- Leave a thumbs-up or thumbs-down verdict on a connection — a label only, not a
  moderation action
- **Notify on connect** per panel, so you get a VR notification when someone
  joins

### 💬 Feedback

A feedback bubble sits in the Connection Status header. Report a bug, request a
feature, or say something is confusing — without leaving the app or losing your
place.

### 🎨 Appearance

Five themes (Original, Aurora Soft, Gothic Crimson, Gothic Purple, Terminal
Mono), three density settings, three font sizes, a custom accent colour and
corner radius, and a reduced-motion toggle.

### 🔄 Built-in updates

The client updates itself. See [Updates](#-updates).

- The installer starts the client automatically when it finishes
- Per-machine installs upgrade in place
- The uninstall entry is pinned to **ARC-OSC Client**

### 🧩 Planned

These appear in the sidebar but are not finished yet — they are visible so you
can see what is coming, not because they work:

**ARC Link** (link friends' avatar parameters) · **Chatbox** · **Lovense** ·
**Rave Safe** (lower volume and brightness on request) · **ARC Presets** (save
and recall avatar states) · **SoundBoard** · **Calendar** (browse VRChat events)

---

## 🚀 Install

### Requirements

| Requirement | Details |
|---|---|
| **Windows** | 10 or 11, 64-bit |
| **ARC-OSC account** | On a Live or Beta server |
| **VRChat** | With OSC enabled in the in-game settings |
| **Intiface Central** | Optional — only for OscGoesBrrr |

### Install

1. Download `ARC-OSC-Client-Setup-<version>.exe` from
   [Releases](https://github.com/Loose-Threads/ARC-Client/releases).
2. Run it. It installs for your user only — no administrator prompt.
3. The client starts automatically when the installer finishes.

> **Windows SmartScreen will warn you.** The build is not code-signed yet, so
> Windows shows "Windows protected your PC". Click **More info → Run anyway**.
> Update integrity does not depend on signing: every update is verified against
> a SHA-512 checksum fetched over HTTPS from GitHub.

The installer is per-user, so it never needs elevation and never touches another
account on the machine.

---

## 🎬 First run

1. **Pick a data folder.** The client asks once, on first launch. The default is
   `%LOCALAPPDATA%\ARC-OSC Client`. You can move it later from
   **Settings → Data Folder**; the client copies your profile and restarts.
2. **Sign in.** Enter your ARC-OSC username and password, and choose Live or Beta.
3. **Check OSC.** VRChat must have OSC enabled. The client listens on port 9001
   and sends to 9000 by default.
4. **Switch avatar.** The server only learns about an avatar when you change into
   it, so put on an avatar that has panels configured.

---

## 🔄 Updates

The client checks for updates 10 seconds after launch, then every 6 hours. You
can also click **Check for updates** in Settings at any time.

When an update is available, **Download and install** does the whole thing: it
downloads, launches the installer, installs, and starts the client again. There
is no second confirmation and no wizard to click through.

### Stable and Beta

Settings → Updates lets you choose a channel.

- **Stable** — released builds only
- **Beta** — prereleases, which get fixes first and break more often

A beta build is never offered to a stable client.

### What's new

Settings → Updates has a **What's new** panel listing recent releases with their
notes, so you can see what changed between the version you had and the one you
are on. The version you are running is marked.

---

## 🔧 Troubleshooting

**"The currently selected avatar has no controls on this panel"**

The server only learns about an avatar when you switch into it. If you restarted
the server, change into the avatar again.

Also confirm the client is actually connected — the sidebar shows the ARC
connection state. If it is disconnected, nothing reaches the server.

**Buttons, toggles and rotaries do nothing**

Check, in order:

1. Is the ARC connection up? (sidebar)
2. Is **ARC Server Transmit** enabled? (sidebar toggle)
3. Is VRChat sending OSC? Open **Logs** and look for incoming traffic.
4. Is the parameter in the OSC-Query ignore list?

**Nothing appears in the logs**

VRChat only sends parameters that change. Move something on your avatar, or
toggle a menu option, and watch again. **Logs** has four panes — Client Logs,
OSC Received, OSC Received from ARC Server, and OSC Forwarded — each with its
own Clear button.

**The installer warned about an unknown publisher**

Expected — the build is unsigned. See [Install](#-install).

**An update downloaded but nothing happened**

The installer runs silently and restarts the client. If the client does not come
back after a minute, start it from the Start menu; the update has already been
applied.

**Where are my settings?**

`%LOCALAPPDATA%\ARC-OSC Client` by default. The actual location is recorded in
`%APPDATA%\ARC-OSC Client\data-location.json`. **Settings → Data Folder** shows
the current path and can open it.

---

## 🛠️ For developers

### Build from source

```powershell
git clone https://github.com/Loose-Threads/ARC-Client.git
cd ARC-Client
npm install
npm run dev
```

Requires **Node.js 24 LTS** or newer.

```powershell
npm run build       # NSIS installer + latest.yml + .blockmap in dist/
npm run build:dir   # unpacked build only, for local testing
```

The build bundles `whisper-worker.js` as a separate rollup chunk and unpacks it
along with the whisper.cpp N-API binding into `resources/app.asar.unpacked/`. A
`worker_threads` worker cannot load from inside the asar, so both must stay
unpacked. No extra build steps are needed.

```powershell
# Smoke test the worker binding without launching the app
$env:WHISPER_MODEL = "path/to/ggml-tiny.en.bin"; npm run smoke:whisper
```

### Tests

```powershell
npm run typecheck          # main + renderer
npm run test:renderer      # every SFC compiles and binds what its template uses
npm run test:markdown      # release-note parser
npm run test:visitorroster # visitor roster loading state
npm run test:oscquery
npm run test:visitornotify
npm run test:crashreport
npm run test:appearance
npm run test:heartrate
npm run test:whisper
npm run test:oscpage
npm run test:autoinviter
```

`test:renderer` is worth knowing about: plain `tsc` does not type-check Vue
templates, so a template referencing a binding the script block never
destructures compiles fine and then throws at render time, blanking the page.
That suite compiles every SFC and asserts the template only uses identifiers the
script actually binds.

### Releasing

```powershell
# 1. Bump "version" in package.json
# 2. Build
npm run build
# 3. Write the release notes
#    dist/release-notes-<version>.md
# 4. Publish
npm run release          # stable
npm run release:beta     # prerelease
```

`npm run release` is `scripts/publish-release.mjs`. It:

- refuses to publish when `latest.yml` is missing or describes a different
  version than `package.json`
- **refuses to publish without a release-notes file** — see below
- re-reads the release afterwards to confirm the manifest actually landed

**Release notes are required.** The script reads
`dist/release-notes-<version>.md`, or a path passed with `--notes <path>`, and
exits non-zero if neither exists. It used to pass `--generate-notes` to `gh`,
which emits nothing but a compare link when the repo has no merged pull requests
— that is how beta.4 through beta.10 shipped with effectively empty release
bodies.

**The manifest is not optional.** `electron-updater` fetches `latest.yml` from the
release to learn the version and verify the installer's SHA-512. Publishing the
installer alone leaves every installed client reporting
`Cannot find latest.yml ... 404`.

#### Channels

The manifest filename the client requests comes from the **release tag's
prerelease component**, not from the client's channel setting:

| Tag | Requests | Fallback |
|---|---|---|
| `v0.95.0` | `latest.yml` | none — missing is fatal |
| `v0.95.0-beta.1` | `beta.yml` | falls back to `latest.yml` |

`npm run release:beta` uploads the manifest as **both** `latest.yml` and
`beta.yml` so either path resolves, and marks the release
`--prerelease --latest=false` so stable clients are never offered it.

### Testing the updater without publishing

`electron-updater` refuses to run against an unpackaged build, so exercising the
real check → download → install path needs an installed build and a feed it can
read.

```powershell
# 1. Build and install version A
npm run build
#    run dist\ARC-OSC-Client-Setup-<A>.exe, install it

# 2. Bump the version and build version B
npm run build

# 3. Serve version B's artifacts as the feed (leave this running)
npm run feed

# 4. Launch the INSTALLED version A with the feed override
$env:ARC_UPDATE_FEED_URL = "http://127.0.0.1:8099"
& "$env:LOCALAPPDATA\Programs\ARC-OSC Client\ARC-OSC Client.exe"
```

The feed **must be http(s)**. electron-updater fetches through Electron's
`net.request`, which rejects `file://` with *"ClientRequest only supports http:
and https: protocols"* — pointing it at a folder does not work.

The override is read once, when the updater is first wired, and ignored when
unset, so a normal install always uses GitHub.

### Data folder

The profile lives in `%LOCALAPPDATA%\ARC-OSC Client` by default. The location is
recorded in `%APPDATA%\ARC-OSC Client\data-location.json` and can be changed from
**Settings → Data Folder**; the client copies the profile and restarts.

`ARC_DATA_DIR` overrides both, which is what the tests use.

### Secrets

`secrets.json` holds shared service keys and **is bundled into the build** — it
is listed in `build.files` and read from inside the asar at runtime. Create it in
the repository root from `secrets.example.json`:

```json
{
  "hyperate": { "apiKey": "your-hyperate-api-key-here" },
  "openshock": { "apiToken": "your-openshock-api-token-here" }
}
```

It is gitignored, so it never enters version control — but it **does** ship
inside the installer. Anyone who unpacks the asar can read it, so only put keys
there that are meant to be shared by every user of the app.

A `secrets.json` in the data folder takes priority over the bundled one, which is
useful for local overrides.

### Code signing

Builds are currently **unsigned**, so SmartScreen warns on install. Update
integrity does not depend on signing: `electron-updater` verifies the installer's
SHA-512 against `latest.yml`, fetched over HTTPS from GitHub.

When a certificate is available, add it to the `win` block in `package.json` and
set `publisherName` in `publish`. Do **not** set `publisherName` before the build
is actually signed — electron-updater fails the update when it cannot verify a
declared publisher.

### Project layout

```
ARC-Client/
├── main/                    # Electron main process (TypeScript)
│   ├── index.ts             # App entry and IPC registration
│   ├── containers/          # Feature containers and integrations
│   ├── services/            # OSC, WebSocket, config, updater, encryption
│   └── types/               # Shared type declarations
├── preload/                 # Secure preload bridge
│   └── index.ts
├── renderer/
│   ├── index.html
│   ├── splash.html
│   └── src/
│       ├── App.vue          # Shell and navigation
│       ├── pages/           # Routed pages (paired .vue + .ts)
│       ├── components/      # Shared components
│       ├── composables/     # Shared state and IPC wrappers
│       ├── lib/             # Pure helpers (markdown parser)
│       └── assets/          # Themes and global styles
├── installer/installer.nsh  # NSIS customisation
├── scripts/                 # Build, release, and feed helpers
├── tests/                   # node:test suites
├── Guides/                  # User-facing setup guides
└── dist/                    # Build output (installer + win-unpacked)
```

Pages are paired: the template and styles live in `Page.vue`, the logic in a
sibling `Page.ts` factory. Keep the `<script setup>` block thin — it destructures
the factory and nothing else.

User data lives outside the repository, in `%LOCALAPPDATA%\ARC-OSC Client` by
default.

---

## 🤝 Contributing

This project is **stable**. If you want to contribute, come and say hello on the
Discord server.

---

## 📄 License

**ComfyChloe Non-Commercial Copyleft License 1.2** — see [LICENSE](LICENSE).

You may use, share and modify the code. Redistributed versions must stay under
the same license, must include source, and may not be sold or redistributed as
closed-source software without separate written permission.

---

<div align="center">

**Made with ❤️ by ComfyChloe**

</div>
