<div align="center">

<img src="docs/assets/logo.png" width="92" alt="IslandAI logo" />

<h1>IslandAI</h1>

<p><strong>Cross-platform AI Dynamic Island desktop hub for Windows &amp; macOS — unifying drag-to-AI workflows, local MCP agent approval gates, stealth teleprompting, offline Whisper meeting minutes, and singing cyber companions.</strong></p>

<p>
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="https://github.com/xiaoel/ldd/releases/latest">
    <img src="https://img.shields.io/github/v/release/xiaoel/ldd?style=flat-square&color=0ea5e9" alt="Latest Release" />
  </a>
  <a href="#platform-support--downloads">
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-18181b?style=flat-square" alt="Platforms: Windows & macOS" />
  </a>
  <a href="#development-setup">
    <img src="https://img.shields.io/badge/stack-Tauri%20v2%20%C2%B7%20Rust%20%C2%B7%20React%2019-f97316?style=flat-square" alt="Tech Stack: Tauri v2, Rust, React 19" />
  </a>
  <a href="https://xiaoel.github.io/ldd/">
    <img src="https://img.shields.io/badge/demo-GitHub%20Pages-10b981?style=flat-square" alt="Live Web Demo" />
  </a>
</p>

<p>
  <a href="https://xiaoel.github.io/ldd/"><strong>Launch Live Web Demo</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/xiaoel/ldd/releases/latest"><strong>Download Latest Release</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/xiaoel/ldd/issues"><strong>Report an Issue</strong></a>
</p>

</div>

---

> **Live Web Demo — Try every interaction right in your browser before installing:**
> Open **[https://xiaoel.github.io/ldd/](https://xiaoel.github.io/ldd/)** to test the five-state Dynamic Island (`COMPACT` / `SPLIT` / `EXPANDED` / `DRAG_MORPH` / `MODAL`), three-edge docking, AirShelf & Magic Slot AI pipelines, MCP approval gate simulation, stealth teleprompter preview, and singing cyber companions directly in your browser.

<div align="center">
  <img src="docs/assets/hero-showcase.png" width="100%" alt="IslandAI Five-State Dynamic Island Showcase" />
</div>

### Native Five-State Desktop Island

Built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, **Framer Motion**, **Zustand**, and **Tailwind CSS v4**, IslandAI runs as a lightweight floating hub anchored to your screen edge (~7.2 MB Windows NSIS installer; compact Rust native binary):

- **Five Morphing States (`COMPACT` / `SPLIT` / `EXPANDED` / `DRAG_MORPH` / `MODAL`)**: Smooth spring animations across compact ambient pills, split media/status satellites, expanded control panels, drag hotzones, and focused action modals.
- **Click-Through Hit Rects & Zero-Focus-Steal**: `useHitBoxSync` synchronizes live DOM interactive bounding boxes to native Win32 / AppKit hit-testing so transparent areas pass clicks straight through, while `WS_EX_NOACTIVATE` (Windows) and non-activating panels (macOS) never steal focus from your editor or game.
- **Three-Edge Movable Dock & Fullscreen Avoidance**: Snap cleanly to the **top**, **left**, or **right** edge (with macOS notch / safe-area awareness) and automatically yield when a fullscreen app or presentation takes over.

---

## Why IslandAI?

| Capability | IslandAI | Typical Notch / Dock Utilities | Standalone Clipboard / Teleprompter Apps |
| :--- | :--- | :--- | :--- |
| **OS Support** | **Windows 10/11 (x64) & macOS 10.15+ (Universal)** | Usually macOS-only | Separate single-purpose apps |
| **Non-Activating & Click-Through** | `useHitBoxSync` + `WS_EX_NOACTIVATE` / AppKit panel + 3-edge dock + fullscreen avoidance | Partial | Steals focus on activation |
| **Drag-to-AI Pipeline** | AirShelf staging (`CF_HDROP` / `NSDraggingSession`, ZIP packing) + Magic Slot AI Skills + `ISLAND-SKILL-V1` SHA-256 share codes | File shelf only (no AI pipeline) | Not supported |
| **Local AI Agent Control** | Embedded MCP Server (`127.0.0.1:37421` + Bearer Token) + P0 Approval Gate (`Esc`/`Enter`) + Webhooks | Not supported | Not supported |
| **Stealth Teleprompter** | `WDA_EXCLUDEFROMCAPTURE` / `NSWindowSharingType::None` + AV sensing + streaming AI bullets | Not supported | Rarely OS capture-excluded |
| **Offline Meeting Minutes** | System + mic dual-source recording + local Whisper (`candle-transformers`: Tiny/Base/Small) + Markdown summaries | Not supported | Cloud upload required |
| **Companions & Work-Life Hub** | 5 singing companions + custom photos, off-work countdown, wooden fish (`Alt+Shift+M`), AI Notification Guard, ICS calendar, Quick Ask | Media pill only | Requires multiple tools |
| **Footprint & Privacy** | Compact Rust native binary (~7.2 MB Windows installer), BYOK in OS Keyring or local Ollama, zero telemetry | Varies | Heavy Electron bundles / cloud accounts |

---

## Showcase Features

### 1. AirShelf & Magic Slot AI Pipeline

<div align="center">
  <img src="docs/assets/feature-magic-slot.png" width="100%" alt="AirShelf and Magic Slot AI Pipeline" />
</div>

- **Drag to Hotzone, Stage or Transform**: Drag files, images, or text snippets straight to the screen-edge hotzone to trigger `DRAG_MORPH` mode.
- **Left Side — AirShelf Staging & Native Drag-Out**: Stage multiple assets, bundle files with one-click ZIP packing, and drag staged items directly into Slack, browsers, or Finder/Explorer via native OLE `CF_HDROP` (Windows) and `NSDraggingSession` (macOS).
- **Right Side — Magic Slot AI Skills**: Drop items onto built-in or custom OpenAI-compatible AI Skills for instant translation, OCR/vision extraction, summarization, or code review.
- **Verified `.island` Share Codes (`ISLAND-SKILL-V1`)**: Export and import custom workflows as `.island` JSON recipes or `ISLAND-SKILL-V1` share codes with SHA-256 checksum verification and automatic secret-key stripping.

---

### 2. Embedded Local MCP Server (`127.0.0.1:37421`) & P0 Approval Gate

<div align="center">
  <img src="docs/assets/feature-mcp-approval.png" width="100%" alt="Embedded Local MCP Server and P0 Approval Gate" />
</div>

- **Agent Task Radar (`island_report_status`)**: Connect Claude Code, Cursor, or custom local agents to IslandAI's embedded MCP server (`127.0.0.1:37421` with Bearer token auth and `island-mcp-stdio` bridge) to display live agent progress right in the island.
- **P0 High-Risk Approval Gate (`island_request_approval`)**: Pause destructive shell commands, file writes, or deployments behind a non-intrusive island modal — approve with **`Enter`** or deny with **`Esc`** without switching windows.
- **Artifact Delivery & Local Webhooks**: Agents can push generated files directly onto AirShelf and trigger notifications via authenticated localhost endpoints:
  - `POST /webhook/status` — report task stage & progress
  - `POST /webhook/approval` — request human-in-the-loop sign-off
  - `POST /webhook/deliver` — deliver artifacts to AirShelf
  - `POST /webhook/notify` — dispatch structured island alerts

---

### 3. Stealth AI Teleprompter & Offline Whisper Meeting Minutes

<div align="center">
  <img src="docs/assets/feature-teleprompter.png" width="100%" alt="Stealth AI Teleprompter and Offline Whisper Meeting Minutes" />
</div>

- **Hardware-Level Capture Exclusion**: Protected by `WDA_EXCLUDEFROMCAPTURE` on Windows and `NSWindowSharingType::None` on macOS — invisible to Zoom, Teams, Google Meet, OBS, and screenshots while remaining clear to you.
- **Live Camera/Mic AV Sensing & Streaming AI Answers**: Automatically detects active camera/microphone sessions (CoreAudio / CoreMediaIO on macOS, audio/session hooks on Windows) and streams concise, glanceable AI talking points.
- **Dual-Source Audio Recording**: Capture **system audio + microphone** simultaneously for complete meeting coverage.
- **100% Offline Whisper Transcription (`candle-transformers`)**: Run speech-to-text completely on-device in Rust with selectable model tiers — **Whisper Tiny (~151 MB)**, **Whisper Base (~290 MB)**, or **Whisper Small (~967 MB)** — then generate structured Markdown meeting minutes (`## 会议主题` / core conclusions / `- [ ]` action items / risks).

---

### 4. Singing Cyber Companions, Work-Life & AI Notification Guard

<div align="center">
  <img src="docs/assets/feature-companion.png" width="100%" alt="Singing Cyber Companions, Work-Life and AI Notification Guard" />
</div>

- **5 Built-In Singing Companions + Custom Pet Photos**: Choose between **Cat**, **Shiba**, **Panda**, **Liquid Orb**, and **Pixel Bot**, or upload your own pet photo. Companions react to OS idle activity, celebrate flow state, remind you to hydrate, and **lip-sync sing** in real time to media lyrics and microphone input.
- **Work-Life Rhythm & Cyber Wooden Fish (`Alt+Shift+M`)**: Track your off-work countdown, tap the cyber wooden fish (`Alt+Shift+M`) for quick stress relief, and review daily work summaries.
- **AI Notification Guard & ICS Calendar Next-Up**: Urgent keyword routing surfaces critical alerts immediately while folding noisy notifications into an AI digest; ICS feed polling displays your upcoming meeting right in the pill.
- **Global Quick Ask, Privacy-Safe Clipboard & Telemetry**: Summon Quick Ask anywhere with automatic password-manager clipboard marker filtering and target-verified paste-back, alongside live CPU, memory, network, volume, media transport, and battery telemetry.

---

## Privacy & Security Architecture

- **BYOK or 100% Local Ollama**: Configure any OpenAI-compatible API endpoint (DeepSeek, OpenAI, etc.) or point directly to a local Ollama server for air-gapped inference.
- **OS-Native Credential Storage**: API keys are stored strictly in the **Windows Credential Manager** or **macOS Keychain** via `keyring` — never written in plaintext to config files or `.island` exports.
- **Zero Telemetry & Local Persistence**: IslandAI sends zero analytics, telemetry, or crash beacons. Settings, clipboard history, memos, skills, and meeting transcripts stay in local app data / SQLite.
- **Strict Loopback MCP Binding**: The embedded Axum MCP/webhook server binds exclusively to `127.0.0.1` (default port `37421`) and enforces a randomly generated Bearer token (`mcp-auth.json`).
- **Privacy Guards Everywhere**: Capture-excluded teleprompter windows, password-manager clipboard filtering, SHA-256 checksum & forbidden-key validation on imported `.island` skills, and non-invasive OS idle polling (no keylogging).

---

## Platform Support & Downloads

Current release: **`v1.2.1`** (upcoming **`v1.3.0`** storefront & Web Demo) on **[GitHub Releases](https://github.com/xiaoel/ldd/releases/latest)**.

### Windows 10 / 11 (`x64`)

- **Formats**: NSIS Installer (`-setup.exe`, ~7.2 MB Windows installer), `.msi`, and portable `.exe` (`IslandAI_<version>_x64_portable.exe`).
- **Native Capabilities**: Win32 non-activating topmost window (`WS_EX_NOACTIVATE`), `WDA_EXCLUDEFROMCAPTURE` screen-capture exclusion, WinRT SMTC media transport bridge, OLE `CF_HDROP` native file drag-out, Windows Credential Manager keyring, and HKCU autostart.

### macOS 10.15+ (`Universal Binary: Apple Silicon + Intel`)

- **Formats**: `.dmg` and `.app.tar.gz` (bundled with universal `island-mcp-stdio`).
- **Native Capabilities**: AppKit floating non-activating panel (`NSStatusWindowLevel + 1`, all spaces + fullscreen auxiliary), notch / safe-area awareness, `NSWindowSharingType::None` capture exclusion, `NSDraggingSession` file drag-out, CoreAudio / CoreMediaIO AV sensing, IOKit battery & Mach/BSD telemetry, Apple Music / Spotify transport bridge, `LaunchAgents` autostart, and macOS Keychain storage.

---

## Development Setup

### Prerequisites

- **Node.js** 22+ and **pnpm** 11+
- **Rust** stable toolchain (`cargo`, `clippy`)
- **Platform toolchains**:
  - **Windows**: Visual Studio C++ Build Tools + WebView2 Runtime
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)

### Run Locally

```bash
pnpm install
pnpm tauri dev
```

Frontend-only browser preview (mock Tauri bridge):

```bash
pnpm dev
```

---

## Verification & Testing

```bash
# TypeScript type-checking
pnpm exec tsc --noEmit

# Frontend production bundle
pnpm build

# GitHub Pages interactive Web Demo bundle
pnpm build:demo

# Rust lints (zero warnings enforced)
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Rust unit tests
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

---

## Release Builds

### Local Desktop Bundle

```bash
pnpm tauri build
```

### Automated GitHub Actions Releases & Web Demo

- **Desktop Releases (`.github/workflows/release.yml`)**: Pushing a version tag (e.g., `git tag v1.3.0 && git push origin v1.3.0`) or triggering `workflow_dispatch` runs `tsc --noEmit`, `pnpm build`, `cargo clippy`, and `cargo test`, then builds and publishes universal macOS (`.dmg` / `.app.tar.gz` + `island-mcp-stdio`) and Windows x64 (`NSIS`, `MSI`, portable `.exe`) assets to GitHub Releases.
- **GitHub Pages Web Demo (`.github/workflows/pages.yml`)**: Pushing frontend changes to `main` (or triggering `workflow_dispatch`) validates TypeScript, runs `pnpm build:demo`, and deploys `dist` to [https://xiaoel.github.io/ldd/](https://xiaoel.github.io/ldd/).
