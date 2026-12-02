# IslandAI

Cross-platform AI Dynamic Island desktop hub built with **Tauri v2**, **Rust**, **React 19**, **TypeScript**, and **Framer Motion**.

IslandAI places a lightweight, non-activating floating pill at the top center of your screen (adapting cleanly to the Windows work area and macOS menu bar / MacBook notch), unifying daily desktop utilities with local AI workflows, MCP agent monitoring, and privacy-safe capture tools.

---

## Core Features

- **Five-State Dynamic Island (`COMPACT` / `SPLIT` / `EXPANDED` / `DRAG_MORPH` / `MODAL`)**: Click-through outside hit rects, non-activating focus management, and automatic fullscreen avoidance.
- **AirShelf & Magic Slot AI Pipeline**: Drag files, images, or text into the top hotzone to stage items or dispatch built-in / custom OpenAI-compatible AI Skills (`.island` share codes with checksum verification).
- **Embedded Local MCP Server (`127.0.0.1` + Bearer Token)**: Real-time Agent task radar (`island_report_status`), high-risk action approval gate (`island_request_approval`), artifact delivery, and notification ingestion.
- **Stealth AI Teleprompter & AV Sensing**: Screen-capture exclusion (`WDA_EXCLUDEFROMCAPTURE` on Windows, `NSWindowSharingType::None` on macOS), live camera/mic activity detection, and streaming AI answer points / meeting summaries.
- **Global AI Quick Ask & Privacy-Safe Clipboard History**: Instant hotkey modal with automatic password-manager marker filtering and target-verified paste-back.
- **AI Notification Guard, Calendar Next-Up & System Telemetry**: Keyword urgency routing, ICS feed polling, media transport controls, system telemetry (CPU/memory/network/volume/battery), and Cyber Companion activity reminders.

---

## Platform Support & Downloads

Prebuilt installers and binaries for **Windows (x64)** and **macOS (Universal: Apple Silicon + Intel)** are published on the [GitHub Releases](../../releases) page:

- **Windows 10 / 11**: `.msi` / `-setup.exe` (NSIS)
  - Native Win32 non-activating topmost window (`WS_EX_NOACTIVATE`), `WDA_EXCLUDEFROMCAPTURE`, WinRT SMTC media bridge, OLE `CF_HDROP` drag-out, Windows Credential Manager keyring, and HKCU autostart.
- **macOS 10.15+ (Universal Binary)**: `.dmg` / `.app`
  - AppKit floating non-activating window (`NSStatusWindowLevel + 1`, all spaces + fullscreen auxiliary), notch / safe-area awareness, `NSWindowSharingType::None` capture exclusion, `NSDraggingSession` file drag-out, CoreAudio / CoreMediaIO AV sensing, IOKit battery & Mach/BSD telemetry, Apple Music / Spotify transport bridge, `LaunchAgents` autostart, and macOS Keychain storage.

---

## Development Setup

### Prerequisites

- **Node.js** 22+ and **pnpm** 11+
- **Rust** stable toolchain (`cargo`, `clippy`)
- **Platform requirements**:
  - Windows: Visual Studio C++ Build Tools + WebView2 Runtime
  - macOS: Xcode Command Line Tools (`xcode-select --install`)

### Run Locally

```bash
pnpm install
pnpm tauri dev
```

Frontend-only browser preview (mock bridge):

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

# Rust lints (zero warnings enforced)
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Rust unit tests
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

---

## Release Builds

### Local Bundle

```bash
pnpm tauri build
```

### Automated GitHub Actions Release

Pushing a version tag (e.g., `git tag v1.0.0 && git push origin v1.0.0`) or manually triggering **workflow_dispatch** runs `.github/workflows/release.yml`, which validates TypeScript, frontend build, `cargo clippy`, and `cargo test`, then builds and uploads signed/bundled installers for both `macos-latest` (`universal-apple-darwin`) and `windows-latest`.
