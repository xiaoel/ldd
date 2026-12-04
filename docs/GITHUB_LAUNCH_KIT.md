# IslandAI GitHub Launch Kit

Copy-paste ready metadata and owner checklist for publishing **IslandAI** (`xiaoel/ldd`) on GitHub.

---

## 1. Repository Descriptions (< 160 chars)

### English (137 characters)

```text
Dynamic Island AI hub for Windows & macOS (Tauri v2 + Rust): drag-to-AI shelf, MCP approval gate, stealth teleprompter & offline Whisper.
```

### 简体中文 (89 characters)

```text
跨平台桌面灵动岛 AI 中枢（Tauri v2 + Rust）：拖拽 AI 魔法槽、本地 MCP 高危审批网关、防录屏隐形提词器、离线 Whisper 会议纪要与会唱歌赛博搭子。
```

### Website URL (GitHub About Panel)

```text
https://xiaoel.github.io/ldd/
```

---

## 2. GitHub Topics (20 Targeted Tags)

**Space-separated (paste directly into GitHub `About -> Topics`):**

```text
dynamic-island tauri rust react typescript windows macos desktop-app ai-assistant claude-code mcp model-context-protocol teleprompter whisper airdrop-alternative clipboard-manager productivity developer-tools notch open-source
```

**Comma-separated:**

```text
dynamic-island, tauri, rust, react, typescript, windows, macos, desktop-app, ai-assistant, claude-code, mcp, model-context-protocol, teleprompter, whisper, airdrop-alternative, clipboard-manager, productivity, developer-tools, notch, open-source
```

---

## 3. Owner Launch Checklist (GitHub Web Settings)

1. **Enable GitHub Pages (`GitHub Actions` source)**
   - Navigate to **Settings -> Pages -> Build and deployment -> Source**.
   - Select **GitHub Actions** (the workflow at `.github/workflows/pages.yml` builds `pnpm build:demo` and uploads `dist` via `actions/deploy-pages@v4`).
   - Trigger **Deploy Web Demo to GitHub Pages** via `workflow_dispatch` or push to `main`, then verify the live interactive demo at `https://xiaoel.github.io/ldd/`.

2. **Upload Repository Social Preview (`1280×640`)**
   - Navigate to **Settings -> General -> Social preview**.
   - Click **Edit -> Upload an image...** and upload `docs/assets/social-preview.png` (`1280×640` PNG) so shared links on GitHub, X/Twitter, Discord, and Slack render a crisp product card.

3. **Optional: Rename Repository `ldd` -> `IslandAI`**
   - Navigate to **Settings -> General -> Repository name**, change `ldd` to `IslandAI`, and confirm.
   - GitHub automatically preserves HTTP/Git redirects from `github.com/xiaoel/ldd` (and `xiaoel.github.io/ldd/` redirects to the new Pages path), while Vite's `--base=./` demo build ensures all relative JS/CSS/image paths inside the Web Demo remain intact without hardcoding a subpath.
   - After renaming, update links in `README.md`, `README.zh-CN.md`, and the GitHub About Website field to `https://xiaoel.github.io/IslandAI/` if desired.
