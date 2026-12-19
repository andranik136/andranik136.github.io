# Remote Desktop (Bazzite / KDE Wayland)

Zero-dependency, user-space remote desktop and iOS-ready Progressive Web App (PWA) for **Bazzite Linux (KDE Wayland)** over **Tailscale HTTPS**.

- **Zero OS layering:** No `rpm-ostree` / `dnf` changes, no Sunshine, and no Podman bridge required.
- **Native Wayland capture:** Uses **XDG Desktop Portal** (`RemoteDesktop` + `ScreenCast`) and **PipeWire** for screen capture and input injection, streamed over **WebRTC H.264** (`aiortc`).
- **Two streaming profiles:** Defaults to **Desktop** (`30 FPS`, `6 Mbps`) for crisp text and low battery/bandwidth draw, with a 1-click toggle to **Gaming** (`60 FPS+`, `25 Mbps`).
- **Mobile-first trackpad controls:** Defaults to Trackpad mode on touch screens with velocity-based cursor acceleration, a live sensitivity slider (`0.5×`–`3.5×`), and a dedicated remote keyboard button right next to the FPS pill.
- **Desktop integration:** Installs a KDE Application Launcher entry, Desktop shortcut, and native system tray icon (`bazzite-remote-tray.service`) with quick shortcuts.
- **Interactive architecture guide:** Click **Info** in the top bar to inspect the end-to-end streaming pipeline, protocol handshake, profile charts, and gesture reference.
- **API contract:** Versioned `/api/v1/*` schema documented in [`openapi.yaml`](openapi.yaml).

## Prerequisites

- **Host OS:** Bazzite Linux (Fedora Atomic, KDE Plasma Wayland)
- **Networking:** [Tailscale](https://tailscale.com/) (preinstalled on Bazzite or enable via `ujust setup-tailscale`)
- **System stack (preinstalled on Bazzite):** Python 3, GStreamer 1.0 + PipeWire plugins, and `systemd --user`
- **Frontend build tool:** `npm` (or rootless `podman` — `bootstrap.sh` automatically falls back to `docker.io/library/node:22-alpine` if `npm` isn't installed)

## Installation

Extract the archive and run the idempotent installer:

```bash
unzip remote-desktop.zip
cd remote-desktop
./bootstrap.sh
```

What `./bootstrap.sh` does (all in user space):

1. Verifies Tailscale, GStreamer, Python 3, `systemd`, and `loginctl`.
2. Detects the best available H.264 encoder (`nvenc`, `vaapi`, or `x264`).
3. Creates a Python virtual environment (`--system-site-packages`) at `~/.local/share/bazzite-remote/venv` and installs `control-plane/requirements.txt`.
4. Builds the React/Vite PWA in `web/` (using host `npm` or a rootless `node:22-alpine` container) and deploys it to `~/.local/share/bazzite-remote/web/dist`.
5. Writes `~/.config/bazzite-remote/api.env` (`chmod 600`) with a generated API secret and detected settings.
6. Enables `systemd` user lingering, installs and starts `bazzite-remote-api.service` on `127.0.0.1:8787`.
7. Configures a single **Tailscale Serve** HTTPS route (`/` → `http://127.0.0.1:8787`) — prompts once for `sudo tailscale set --operator=$USER` if needed.
8. Runs `./install-desktop.sh` to install the icon, launcher helper (`~/.local/bin/bazzite-remote`), KDE Application Launcher entry, Desktop shortcut, and `bazzite-remote-tray.service`.

Re-running `./bootstrap.sh` is safe and updates existing files without overwriting your `api.env` secret or saved portal permission token.

## First-Launch Setup

1. Open **Remote Desktop** from the KDE Application Launcher or Desktop icon (or visit `http://127.0.0.1:8787`).
2. If Tailscale isn't connected yet, complete the guided setup wizard to sign in and grant operator permission.
3. Approve the one-time **KDE XDG Desktop Portal** screen sharing and remote input dialog. Your restore token is saved to `~/.config/bazzite-remote/portal.json` (`chmod 600`) so future sessions reconnect silently.
4. On the **Host** tab, scan the QR code from your phone, tablet, or laptop (signed into the same Tailscale tailnet) to open `https://<host>.<tailnet>.ts.net/`.

## iOS Home Screen PWA & Trackpad Controls

### Install as an iPhone App
1. Open `https://<host>.<tailnet>.ts.net/` in **Safari**.
2. Tap **Share** → **Add to Home Screen**.
3. Launch **Remote Desktop** from your Home Screen for fullscreen standalone mode with safe-area padding around the status bar, Dynamic Island, and home indicator.

### Trackpad Gestures & Keyboard
| Action | Gesture / Control |
| --- | --- |
| Move cursor | 1-finger drag (with optional velocity acceleration) |
| Left-click | 1-finger tap |
| Click and drag | Tap, then tap-and-drag |
| Scroll | 2-finger drag |
| Right-click | 2-finger tap |
| Cursor speed & acceleration | Expand top pill → **Sliders** icon (`0.5×`–`3.5×`, `On`/`Off`, saved in browser) |
| Remote keyboard | Tap the **Keyboard** button next to the FPS pill |
| Direct touch mode | Expand top pill → **Trackpad / Direct** toggle |

## Service Management & Troubleshooting

```bash
# Check service status
systemctl --user status bazzite-remote-api.service bazzite-remote-tray.service

# View recent logs
journalctl --user -u bazzite-remote-api.service -n 50
journalctl --user -u bazzite-remote-tray.service -n 50

# Restart services
systemctl --user restart bazzite-remote-api.service bazzite-remote-tray.service

# Verify Tailscale HTTPS route
tailscale serve status
```

## Uninstall

```bash
systemctl --user disable --now bazzite-remote-api.service bazzite-remote-tray.service
rm -f ~/.config/systemd/user/bazzite-remote-api.service ~/.config/systemd/user/bazzite-remote-tray.service
systemctl --user daemon-reload
rm -rf ~/.local/share/bazzite-remote ~/.config/bazzite-remote
rm -f ~/.local/bin/bazzite-remote \
      ~/.local/share/applications/bazzite-remote.desktop \
      ~/Desktop/bazzite-remote.desktop \
      ~/.local/share/icons/hicolor/scalable/apps/bazzite-remote.svg
tailscale serve off
```

## Architecture

| Component | Purpose | Location |
| --- | --- | --- |
| `control-plane/main.py` | FastAPI control plane, setup wizard, static PWA host, WebSocket signaling | `127.0.0.1:8787` |
| `control-plane/portal.py` | XDG Desktop Portal (`RemoteDesktop` + `ScreenCast`) + input injection | `~/.config/bazzite-remote/portal.json` |
| `control-plane/webrtc_streamer.py` | GStreamer PipeWire capture → `aiortc` WebRTC H.264 + input DataChannel | In-process |
| `control-plane/tray.py` | Native KDE system tray indicator & quick actions | `bazzite-remote-tray.service` |
| `web/` | React 18 + TypeScript + Tailwind CSS v4 PWA & Info view | `~/.local/share/bazzite-remote/web/dist` |
