<div align="center">

# ARC-OSC Client

**The transparent, feature-rich desktop bridge for VRChat remote control**

[![Version](https://img.shields.io/badge/version-0.90.2-blue.svg)](https://github.com/Loose-Threads/ARC-Client)
[![Electron](https://img.shields.io/badge/electron-33.0.0-47848F.svg?logo=electron&logoColor=white)](https://electronjs.org/)
[![License](https://img.shields.io/badge/license-ComfyChloe%20Non--Commercial%20Copyleft%20License%201.2-lightgrey.svg)](LICENSE)
[![Status](https://img.shields.io/badge/status-Open%20Beta-brightgreen.svg)]()

*Seamlessly bridge VRChat OSC with the ARC, privacy-first, open-source, and fully transparent.*

---

[Features](#-features) • [Installation](#-installation) • [Configuration](#%EF%B8%8F-configuration) • [Gallery](#-gallery) • [Documentation](#-documentation)

</div>

---

## 📋 About

ARC-OSC Client is a standalone Electron desktop application that serves as the bridge between VRChat and the ARC-OSC server. It enables real-time avatar parameter synchronization, heart rate streaming, VRChat API integration, and a Vue 3 + TypeScript desktop interface built on Electron Vite.

> **🔒 Transparency First**: This client's source code is public to ensure users know exactly what they're running. Privacy matters.

---

## ✨ Features

### 🌐 ARC WebSocket Bridge
Connect seamlessly to the ARC-OSC server infrastructure. Authenticate with your credentials and enjoy real-time bidirectional synchronization of avatar parameters between VRChat and the web dashboard.

- Secure authentication with username/password
- Automatic reconnection handling
- Support for Live, Beta, and custom server URLs
- Real-time parameter sync

<details>
<summary>📸 Preview</summary>

<!-- Add your ARC connection screenshot here -->
*Screenshot placeholder: ARC Connection Panel*

</details>

### 📡 Multi-Connection OSC
Manage up to **20 simultaneous OSC endpoints** for complex setups. Perfect for advanced users running multiple applications that need OSC data.

- Add/remove endpoints dynamically
- Configure incoming and outgoing ports independently
- Per-connection enable/disable controls
- Visual connection status indicators

<details>
<summary>📸 Preview</summary>

<img width="100%" alt="OSC Multi-Connection Panel" src="https://github.com/user-attachments/assets/38d8da14-1d7a-49aa-9ac2-8cd96278ad6b" />

</details>

### 🔍 OSC-Query Discovery
Leverage automatic service discovery via **mDNS/Bonjour** to find and connect to OSC-compatible applications on your network. VRChat's OSC Query protocol is fully supported.

- Auto-discover services on your local network
- Subscribe to specific parameter paths
- Per-path ignore controls for filtering unwanted data
- Persistent discovery across sessions

<details>
<summary>📸 Preview</summary>

<!-- Add your OSC-Query screenshot here -->
*Screenshot placeholder: OSC-Query Discovery Panel*

</details>

### 📊 Live Parameter Monitor
Watch your avatar parameters update in real-time with a comprehensive monitoring view. Debug OSC traffic, verify parameter values, and troubleshoot issues with ease.

- Real-time parameter value display
- OSC traffic logging with timestamps
- Filter and search functionality
- Export logs for debugging

<details>
<summary>📸 Preview</summary>

<img width="100%" alt="Logs and Parameter Monitor" src="https://github.com/user-attachments/assets/e4f0959a-4989-4b02-b715-efa0b172634b" />

</details>

### 💓 HypeRate Integration
Stream your heart rate directly into VRChat avatar parameters using **HypeRate** devices. Supports multiple tracker IDs for multi-user setups or backup devices.

- Connect via HypeRate WebSocket API
- Multi-tracker support with primary selection
- Custom tracker naming
- Auto-reconnection on connection loss
- Real-time heart rate display

<details>
<summary>📸 Preview</summary>

<img width="100%" alt="HypeRate Integration Panel" src="https://github.com/user-attachments/assets/5847ac32-91ca-4d5d-8f8a-01fd0e9ea9c2" />

</details>

### 🎮 VRChat API Integration
Optional VRChat API login for enhanced features. Access your friends list, current instance information, and more — with full 2FA support.

- Account statistics dashboard
- Auto-Status integration
- Auto-Inviter (Future releases)

<details>
<summary>📸 Preview</summary>

<!-- Add your VRChat API screenshot here -->
*Screenshot placeholder: VRChat API Panel*

</details>

### 🤖 Auto-Status Automation
Manage VRChat status presets directly from the client and trigger them through OSC or scheduled time windows.

- Configure up to 8 status presets
- Set status color and optional status message
- Trigger presets from OSC parameters
- Schedule preset windows with fallback statuses
- Detect externally changed statuses and avoid overwriting them
- Load the current VRChat account status on startup when VRChat API is available

<details>
<summary>📸 Preview</summary>

<!-- Add your Auto-Status screenshot here -->
*Screenshot placeholder: Auto-Status Panel*

</details>

### 🗓️ VRC Timeline
Browse VRChat community events directly inside the client through the integrated VRC Timeline view.

- Embedded `vrc.tl` webview
- Safe external-link interception
- Quick copy/open actions for external URLs
- Experimental in-client browsing support

<details>
<summary>📸 Preview</summary>

<!-- Add your VRC Timeline screenshot here -->
*Screenshot placeholder: VRC Timeline Panel*

</details>

### 🦮 OSC Leash Tools
Transform PhysBone leash inputs into VRChat movement controls. Get pulled around by your friends with configurable sensitivity, dead zones, and directional mapping.

- **Directional Control**: Forward, backward, left, right, up, down
- **Movement Modes**: Walk and run with configurable thresholds
- **Fine-tuning Options**:
  - Run/Walk dead zones
  - Strength multiplier
  - Up/down compensation
  - Active/inactive update delays
- **Multi-leash Support**: Configure multiple PhysBone parameters
- **Autostart Option**: Begin leash control on app launch

<details>
<summary>📸 Preview</summary>

<img width="100%" alt="OSC Leash Configuration" src="https://github.com/user-attachments/assets/2bf73594-4b40-4a5c-978c-b533096909a7" />

</details>

### 🎮 OSCGoesBrrr - Haptic Device Integration
Connect Bluetooth haptic devices (via Buttplug.io/Intiface Central) to your VRChat avatar for immersive tactile feedback. Control toy vibration based on avatar contacts and penetration depth.

- **Real-time Haptic Feedback**: Responds to VRCFury Haptics and TPS penetration systems
- **Multi-Device Support**: Configure multiple toys independently with per-device settings
- **Flexible Source Filtering**: 
  - Touch (self/others)
  - Penetration (self/others)
  - Frot (others)
- **Advanced Control Options**:
  - Depth-based or Motion-based vibration modes
  - Intensity multiplier (0.1x - 2.0x)
  - Idle vibration baseline
  - Per-device source filtering
- **Device Management**:
  - Battery level monitoring
  - Real-time activity display
  - Device configuration
- **Intiface Central Integration**: Connect via WebSocket to Intiface Central server

<details>
<summary>📸 Preview</summary>

<!-- Add your OSCGoesBrrr screenshot here -->
*Screenshot placeholder: OSCGoesBrrr Panel showing connected devices and configuration*

</details>

### 🔔 VR Overlay Notifications
Send app notifications into VR. Configured in **Settings → Notifications**; there is no
longer a separate XS Notifications page.

Two independent delivery targets — enable either or both:

| Target | Default port | Endpoint |
|---|---|---|
| **XSOverlay** | 42070 | `ws://localhost:42070/?client=ARC-Client` |
| **OVR Toolkit** | 11450 | `ws://127.0.0.1:11450/api` |

Notification sources (each toggleable): panel connections/disconnections, avatar changes,
and server notices from staff. Duration, opacity and volume apply to XSOverlay; OVR Toolkit
owns its own popup appearance.

OVR Toolkit extras: mirror the notification onto the **wristwatch** (persists until
dismissed), and report **OscGoesBrrr device batteries** to the wristwatch.

Each target reconnects on its own, so launching the overlay app after ARC-Client still
connects. The recent-notification log in Settings shows which targets accepted each
delivery. See the [OVR Toolkit WebSocket spec](https://wiki.ovrtoolkit.co.uk/#/Websocket).

### 💬 Feedback System
Built-in feedback system to communicate directly with the development team. Submit bug reports, feature requests, or general feedback without leaving the app.

<details>
<summary>📸 Preview</summary>

<img width="100%" alt="Feedback System" src="https://github.com/user-attachments/assets/ef324212-f9ea-4265-b191-10ed664fe089" />

</details>

---

## 🚀 Installation

### Prerequisites

| Requirement | Details |
|-------------|---------|
| **Node.js** | v24 LTS (recommended) |
| **ARC-OSC Server** | Access to a running instance (Live or Beta) |
| **VRChat** | With OSC enabled in settings |
| **Intiface Central** | (Optional) For OSCGoesBrrr haptic device support |

> The Whisper speech-recognition engine ships as a Node `worker_threads` Worker using the `@kutalia/whisper-node-addon` N-API binding. No external runtime (.NET, Python, etc.) is required.

> **Min input level has a 1% floor.** Whisper only transcribes an utterance once the input
> level drops below the threshold for 800 ms. A threshold of 0 used to mean "gate disabled",
> which held the gate open permanently — nothing flushed on silence, so transcription waited
> for the 30 s max-utterance cap and the buffer grew without bound. 0 is now clamped to 1%,
> including for existing configs. Raise it if room noise keeps the gate open.

### Quick Start

```powershell
# Clone the repository
git clone https://github.com/Loose-Threads/ARC-Client.git
cd ARC-Client

# Install dependencies
npm install

# Start in development mode
npm run dev
```

### Build for Production

```powershell
# Build the NSIS installer (dist/ARC-OSC-Client-Setup-<version>.exe)
npm run build

# Unpacked build only, for local testing (dist/win-unpacked/)
npm run build:dir
```

The build bundles `whisper-worker.js` as a separate rollup chunk (`out/main/whisper-worker.js`)
and unpacks both it and `@kutalia/whisper-node-addon` (the whisper.cpp N-API binding) into
`resources/app.asar.unpacked/`. A `worker_threads` worker cannot be loaded from inside the asar,
so the worker and its native DLLs must stay unpacked. No extra build steps are required.

```powershell
# Smoke test the worker_thread binding without launching the app
WHISPER_MODEL=path/to/ggml-tiny.en.bin npm run smoke:whisper
```

`npm run build` produces the per-user NSIS installer plus the update manifest
(`latest.yml`) and its `.blockmap`. Portable `.7z` archives are no longer produced.

### Testing the updater without publishing

`electron-updater` refuses to run against an unpackaged build, so the only way to
exercise the real check → download → install path is with an installed build and a
feed it can read. Serve `dist/` over local HTTP and point the updater at it:

```powershell
# 1. Build and install version A (the "old" build)
npm run build
#    run dist\ARC-OSC-Client-Setup-<A>.exe, install it

# 2. Bump the version and build version B
#    (edit "version" in package.json, e.g. 0.94.1 -> 0.94.2)
npm run build

# 3. Serve version B's artifacts as the feed (leave this running)
npm run feed

# 4. Launch the INSTALLED version A with the feed override
$env:ARC_UPDATE_FEED_URL = "http://127.0.0.1:8099"
& "$env:LOCALAPPDATA\Programs\ARC-OSC Client\ARC-OSC Client.exe"
```

Settings → Updates should report version B as available. Download and
Restart-and-install both run for real.

The feed **must be http(s)**. electron-updater fetches through Electron's
`net.request`, which rejects `file://` with *"ClientRequest only supports http:
and https: protocols"* — pointing it at a folder does not work.

The override is read once, when the updater is first wired, and is ignored when
unset — a normal install always uses GitHub.

### Releasing

```powershell
# 1. Bump "version" in package.json
# 2. Build (writes the installer, latest.yml and the .blockmap into dist/)
npm run build

# 3. Publish — uploads the artifacts AND the manifest, then verifies it
npm run release          # stable
npm run release:beta     # prerelease
```

`npm run release` is `scripts/publish-release.mjs`. It refuses to publish when
`latest.yml` is missing or describes a different version than `package.json`,
and it re-reads the release afterwards to confirm the manifest actually landed.

**The manifest is not optional.** `electron-updater` fetches `latest.yml` from
the release to learn the version and verify the installer's `sha512`. Publishing
the installer alone leaves every installed client reporting
`Cannot find latest.yml ... 404`. The build produces the file; the release step
must upload it.

You can do it by hand with `gh` instead, as long as all three files go up:

```powershell
gh release create v<version> `
  "dist/ARC-OSC-Client-Setup-<version>.exe" `
  "dist/latest.yml" `
  "dist/ARC-OSC-Client-Setup-<version>.exe.blockmap" `
  --title "ARC-OSC Client <version>" --generate-notes
```

#### Channels

The manifest filename the client requests is derived from the **release tag's
prerelease component**, not from the client's channel setting:

| Tag | Requests | Fallback |
|---|---|---|
| `v0.95.0` | `latest.yml` | none — missing is fatal |
| `v0.95.0-beta.1` | `beta.yml` | falls back to `latest.yml` |

So a beta tag should ideally be `v<version>-beta.N`. `npm run release:beta`
uploads the manifest as **both** `latest.yml` and `beta.yml`, so either path
resolves, and marks the release `--prerelease --latest=false` so stable clients
are never offered it.

Installed clients pick a release up on their next check (10 s after launch, then
every 6 h) or when the user clicks **Check for updates** in Settings.

### Data folder

The client keeps its profile in `%LOCALAPPDATA%\ARC-OSC Client` by default. The
location is recorded in `%APPDATA%\ARC-OSC Client\data-location.json` and can be
changed from **Settings → Data Folder**; the client copies the profile and restarts.

`ARC_DATA_DIR` overrides both, which is what the tests use.

### Code signing

Builds are currently **unsigned**, so Windows SmartScreen warns on install. Update
integrity does not depend on signing: `electron-updater` verifies the installer's
`sha512` against `latest.yml`, fetched over HTTPS from GitHub.

When a certificate is available, add it to the `win` block in `package.json` and set
`publisherName` in `publish`. Do **not** set `publisherName` before the build is
actually signed — electron-updater fails the update when it cannot verify a declared
publisher.

---

## ⚙️ Configuration

### Server Connection

| Setting | Default | Description |
|---------|---------|-------------|
| Server URL | Live | Choose between Live, Beta, or custom URL |
| Username | — | Your ARC-OSC account username |
| Password | — | Your ARC-OSC account password |

### OSC Settings

| Setting | Default | Description |
|---------|---------|-------------|
| Local OSC Port | `9001` | Port for receiving data from VRChat |
| Target OSC Port | `9000` | Port for sending data to VRChat |
| Target Address | `127.0.0.1` | VRChat's IP address (localhost for local) |

### API Keys & Secrets

`secrets.json` holds the app's shared service keys and **is bundled into the
build** (it is listed in `build.files` and read from inside the asar at
runtime). Create it in the repository root from `secrets.example.json`:

```json
{
  "hyperate": { "apiKey": "your-hyperate-api-key-here" },
  "openshock": { "apiToken": "your-openshock-api-token-here" }
}
```

The file is gitignored, so it never enters version control — but it **does**
ship inside the installer. Anyone who unpacks the asar can read it, so only
put keys here that are meant to be shared by all users of the app.

A `secrets.json` in the data folder (`%LOCALAPPDATA%\ARC-OSC Client`) takes
priority over the bundled one, which is useful for local overrides.

### OSCGoesBrrr Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| Intiface Address | `127.0.0.1` | IP address of Intiface Central server |
| Intiface Port | `12345` | WebSocket port for Intiface Central |
| Use WSS | `false` | Enable secure WebSocket (wss://) |

**Per-Device Settings:**
- **Source Type**: Filter by penetrator type (all, penetrator, orifice)
- **Enabled Sources**: Toggle individual contact types (touch, penetration, frot)
- **Intensity Multiplier**: Scale haptic strength (0.1x - 2.0x)
- **Idle Vibration**: Baseline vibration when in contact (0-100%)
- **Vibration Mode**: Depth-based (penetration depth) or Motion-based (thrusting speed)

<details>
<summary>📸 Settings Preview</summary>

<img width="100%" alt="Settings Panel" src="https://github.com/user-attachments/assets/80ea74a4-1ba7-4ccb-93b0-a391da495c5a" />

</details>

---

## 🖼️ Gallery

Explore the ARC-OSC Client interface through these screenshots:

<details>
<summary>🌐 <b>Main OSC Dashboard</b></summary>

<img width="100%" alt="OSC Dashboard" src="https://github.com/user-attachments/assets/38d8da14-1d7a-49aa-9ac2-8cd96278ad6b" />

*The main OSC panel showing multi-connection management and parameter monitoring.*

</details>

<details>
<summary>📊 <b>Logs & Monitoring</b></summary>

<img width="100%" alt="Logs Panel" src="https://github.com/user-attachments/assets/e4f0959a-4989-4b02-b715-efa0b172634b" />

*Real-time logging view for debugging OSC traffic and monitoring parameter changes.*

</details>

<details>
<summary>💓 <b>HypeRate Heart Monitor</b></summary>

<img width="100%" alt="HypeRate Panel" src="https://github.com/user-attachments/assets/5847ac32-91ca-4d5d-8f8a-01fd0e9ea9c2" />

*HypeRate integration panel showing heart rate streaming configuration.*

</details>

<details>
<summary>🦮 <b>OSC Leash Control</b></summary>

<img width="100%" alt="OSC Leash Panel" src="https://github.com/user-attachments/assets/2bf73594-4b40-4a5c-978c-b533096909a7" />

*Leash configuration panel with sensitivity controls and directional parameter mapping.*

</details>

<details>
<summary>💬 <b>Feedback System</b></summary>

<img width="100%" alt="Feedback Panel" src="https://github.com/user-attachments/assets/ef324212-f9ea-4265-b191-10ed664fe089" />

*Built-in feedback system for communicating with the development team.*

</details>

<details>
<summary>⚙️ <b>Settings Panel</b></summary>

<img width="100%" alt="Settings" src="https://github.com/user-attachments/assets/80ea74a4-1ba7-4ccb-93b0-a391da495c5a" />

*Configuration settings for server connection and OSC parameters.*

</details>

---

## 📚 Documentation

### Guides
├──── Intiface Central (Buttplug.io)
         │                      
| Guide | Description |
|-------|-------------|
| [OSC Leash Setup](Guides/OSC-Leash%20Setup.md) | Complete Unity prefab setup guide for avatar-side leash configuration |

### Technical Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│    VRChat       │────▶│  ARC-OSC Client  │────▶│  ARC-OSC Server │
│  (OSC @ 9001)   │◀────│ (Electron/Vue/TS)│◀────│   (WebSocket)   │
└─────────────────┘     └──────────────────┘     └─────────────────┘
         │                      │
         │                      ├──── HypeRate WebSocket
         │                      ├──── VRChat API
         │                      └──── OSC-Query mDNS
         │
         └──── OSC @ 9000 (outgoing)
```

### File Structure

```
ARC-Client/
├── main/                # Electron main process (TypeScript)
│   ├── index.ts         # App entry and IPC registration
│   ├── containers/      # Feature containers and integrations
│   ├── services/        # Core services (OSC, WebSocket, config, encryption)
│   └── types/           # Shared type declarations
├── preload/             # Secure preload bridge (TypeScript)
│   └── index.ts
├── renderer/            # Electron renderer root
│   ├── index.html       # Main renderer entry
│   ├── splash.html      # Startup splash screen
│   └── src/             # Vue 3 + TypeScript application
│       ├── App.vue      # Shell and navigation
│       ├── pages/       # Routed feature pages
│       ├── composables/ # Shared feature state / IPC wrappers
│       └── assets/      # Global styles
├── electron.vite.config.ts # Electron Vite build configuration
├── package.json         # Dependencies & scripts
├── secrets.example.json # Template for secrets.json (bundled at build)
├── tsconfig.json        # Shared TypeScript config
├── tsconfig.node.json   # Main/preload TypeScript config
├── tsconfig.web.json    # Renderer TypeScript config
├── Guides/              # User documentation
└── dist/                # Built output (installer + win-unpacked)
```

User data lives outside the repository, in `%LOCALAPPDATA%\ARC-OSC Client` by default.

---

## 🤝 Contributing

This project is currently in **Open beta**. If you're interested in contributing, please reach out through the discord server.

---

## 📄 License

This project is licensed under the **ComfyChloe Non-Commercial Copyleft License 1.2** — see the [LICENSE](LICENSE) file for details.

This means you may use, share, and modify the code, but redistributed versions must remain under the same license, must include source code, and may not be sold or redistributed as closed-source software without separate written permission.

---

<div align="center">

**Made with ❤️ by ComfyChloe**
</div>
