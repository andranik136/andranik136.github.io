# Agents Guide — Bazzite Remote

Follow these rules strictly whenever generating, editing, or refactoring code in this repository.

## 1. Hard System Constraints (Non-Negotiable)
- **Immutable OS:** Target host is Bazzite Linux (Fedora Atomic / KDE Wayland). **NEVER** suggest or script `rpm-ostree install`, `dnf`, or system-wide package mutations.
- **User-Space Only:** All services, data, and configs must live in user-space:
  - Service: `systemd --user` unit in `~/.config/systemd/user/bazzite-remote-api.service`.
  - App data & venv: `~/.local/share/bazzite-remote/` (`venv` uses `--system-site-packages` to access Bazzite's preinstalled `gi` / `Gst` / `GstWebRTC`).
  - Config & secrets: `~/.config/bazzite-remote/` (`chmod 600` for `api.env` and `portal.json`).
- **Single Self-Contained Stack:** Do **NOT** reintroduce Sunshine Flatpak, `moonlight-web-stream`, or extra bridge containers. Capture/input go through KDE's `org.freedesktop.portal.RemoteDesktop` + `ScreenCast` D-Bus portals, and encoding/WebRTC go through GStreamer (`nvh264enc` → `vah264enc` → `x264enc`) + `webrtcbin`.

## 2. UX & Design Rules
- **No Virtual Gamepads:** Never add on-screen game buttons, virtual joysticks, or touch-controller overlays to the web client. Touch events map cleanly to desktop pointer input.
- **30 FPS First:** The default launch profile is always **Desktop (30 FPS, ~6 Mbps)** for sharp text and low battery/bandwidth draw. High Frame Rate (**60 FPS+, ~25 Mbps**) must be an explicit, single-click toggle.
- **Minimal Dark UI:** Use Tailwind CSS v4 (`@import "tailwindcss";`), `zinc-950` / `zinc-900` dark surfaces, crisp typography, and an auto-collapsing top pill toolbar inside the stream viewer.

## 3. API & Contract Rules
- Every backend endpoint must be versioned under `/api/v1/*` and kept strictly in sync with `openapi.yaml`.
- Never hardcode hostnames, IPs, or credentials in source files. Read from environment variables loaded via `~/.config/bazzite-remote/api.env`.
- Keep `/api/v1/status` fast and non-blocking so the dashboard never hangs.

## 4. Coding Conventions
- **Python (`control-plane/`):** FastAPI + Pydantic v2 + `httpx` (async) + PyGObject (`gi.repository.Gio`, `GLib`, `Gst`, `GstWebRTC`, `GstSdp`). Keep portal handling in `portal.py`, GStreamer/WebRTC in `webrtc_streamer.py`, and HTTP/WS routing in `main.py`.
- **TypeScript (`web/`):** React 18, strict TypeScript, functional components, `lucide-react` icons, same-origin `fetch`/`WebSocket` calls (no hardcoded `localhost` URLs in production code).
- **Shell (`bootstrap.sh`):** Always use `set -euo pipefail`, make operations idempotent (safe to re-run), and avoid requiring `sudo` except for the one-time `tailscale set --operator=$USER` fallback.

## 5. Verification Before Finishing a Task
When modifying files, verify:
1. `bash -n bootstrap.sh` passes with zero syntax errors.
2. `python3 -m py_compile control-plane/main.py control-plane/portal.py control-plane/webrtc_streamer.py` passes.
3. `npm run build` in `web/` compiles cleanly with zero TypeScript or Vite errors.
4. Any new or changed API endpoint is reflected in `openapi.yaml`.
