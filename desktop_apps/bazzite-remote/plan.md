# Bazzite Remote — Project Plan

## 1. Vision & UX Priorities
Build a clean, self-contained, low-maintenance remote desktop solution for Bazzite Linux (KDE Wayland) accessed over Tailscale HTTPS — **zero Sunshine Flatpak and zero Podman bridge container required**.

- **Primary Use (Desktop):** Sharp text, smooth scrolling, low bandwidth/battery draw, defaulting to a **30 FPS / ~6 Mbps** profile.
- **Secondary Use (Gaming):** Single-click **High Frame Rate / Gaming** toggle that switches to **60 FPS+ / ~25 Mbps** with low-latency encoding presets.
- **Uncluttered Viewport:** Strictly **NO** on-screen virtual controller, gamepad overlays, or floating game buttons. Standard desktop mouse, keyboard, and touch input only.
- **Single Service:** One user-space `bazzite-remote-api.service` serves the React SPA, `/api/v1/*` REST endpoints, WebSocket signaling (`/api/v1/stream/ws`), KDE Portal capture/input, and GStreamer hardware-encoded WebRTC streaming.

## 2. System Architecture & Constraints
- **Host OS:** Bazzite Linux (immutable Fedora Atomic / KDE Wayland).
- **Zero OS Layering:** Never use `rpm-ostree` or `dnf`. Everything runs in user-space using Bazzite's preinstalled GStreamer/PipeWire/PyGObject stack, a Python `venv --system-site-packages`, and `systemd --user`.
- **Single-Origin Networking:** Tailscale MagicDNS + `tailscale serve` (HTTPS on port 443) unlocks WebRTC, Pointer Lock, and Async Clipboard APIs without CORS issues:
  - `/` (incl. `/api/v1/*` & `/api/v1/stream/ws`) → FastAPI Control Plane (`127.0.0.1:8787`).
- **Capture & Input:** Combined `org.freedesktop.portal.RemoteDesktop` + `org.freedesktop.portal.ScreenCast` D-Bus session via `Gio.DBusConnection`, persisting `restore_token` in `~/.config/bazzite-remote/portal.json` (`chmod 600`) so KDE only prompts once.
- **Streaming Engine:** GStreamer `pipewiresrc` → `videoconvert` → `videorate` → auto-detected H.264 encoder (`nvh264enc` → `vah264enc` → `x264enc`) → `h264parse` → `rtph264pay` → `webrtcbin` (plus optional PipeWire audio → `opusenc` → `rtpopuspay`).

## 3. Repository Layout
```text
bazzite-remote/
├── plan.md                              # This blueprint
├── agents.md                            # AI agent rules & constraints
├── openapi.yaml                         # OpenAPI 3.1 contract
├── bootstrap.sh                         # One-command Bazzite host setup
├── systemd/
│   └── bazzite-remote-api.service       # Single user-space FastAPI + WebRTC unit
├── control-plane/
│   ├── requirements.txt
│   ├── portal.py                        # KDE RemoteDesktop + ScreenCast D-Bus + input
│   ├── webrtc_streamer.py               # GStreamer PipeWire -> webrtcbin engine
│   └── main.py                          # REST API, WebSocket signaling & SPA serving
└── web/
    ├── package.json
    ├── vite.config.ts
    ├── index.html
    └── src/
        ├── main.tsx
        ├── index.css
        ├── types.ts
        ├── api.ts
        ├── App.tsx                      # Host status, launch cards, QR, host controls
        └── components/
            ├── OnboardingWizard.tsx     # 2-step Tailscale HTTPS + KDE Portal setup
            ├── StreamViewer.tsx         # Native <video> WebRTC viewer + pill toolbar
            └── PairingModal.tsx         # Connect a Device modal (HTTPS QR & link)
```
