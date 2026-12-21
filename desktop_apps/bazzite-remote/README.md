# Remote Desktop (Bazzite / KDE Wayland)

Stream and control your **Bazzite Linux (KDE Wayland)** desktop from your phone, tablet, or laptop over **Tailscale HTTPS** — no `rpm-ostree` layering, no Sunshine, no Podman, and no Node.js required. Includes **hardware GPU H.264 streaming (NVENC / VAAPI)**, **128 kbps Opus audio passthrough** with automatic host speaker mute, **multi-viewer view-only screen sharing** over Tailscale, and a **native GTK 4 / WebKit desktop app window**.

---

## Option 1: AppImage Install (Recommended — Easiest)

No terminal commands needed. Everything is bundled in a single file (`RemoteDesktop-1.6.0-x86_64.AppImage`).

1. **Download** `RemoteDesktop-1.6.0-x86_64.AppImage`.
2. **Make it runnable** (pick either way):
   - **Using AppImage Installer (easiest on Bazzite):** Drag and drop `RemoteDesktop-1.6.0-x86_64.AppImage` into AppImage Installer, click **Install**, then launch **Remote Desktop** from your KDE Application Launcher.
   - **Directly in Dolphin:** Right-click `RemoteDesktop-1.6.0-x86_64.AppImage` → **Properties** → **Permissions** → check **Is executable** → click **OK** → double-click the file.
     *(Or in a terminal: `chmod +x RemoteDesktop-1.6.0-x86_64.AppImage && ./RemoteDesktop-1.6.0-x86_64.AppImage`)*
3. **Click _Install & Launch_** in the Remote Desktop setup window.
   - Installs everything in your home folder (`~/.local/share/bazzite-remote/`).
   - Adds a **Remote Desktop** icon to your KDE menu, Desktop, and system tray.
   - Opens **Remote Desktop** in its own native desktop app window (GTK 4 / WebKit), with a quick option to open in a browser too.

---

## First-Time Setup (2 Clicks)

After installing, Remote Desktop opens its native window (connected to `http://127.0.0.1:8787`):

1. **Tailscale (Anywhere) or Local Wi-Fi Only (No Tailscale):**
   - **Tailscale:** If Tailscale isn't installed on Bazzite yet, run `ujust setup-tailscale` once in a terminal, then click **Connect Tailscale** (and **Grant Permission** when prompted) for a private `https://<your-pc>.<your-tailnet>.ts.net/` URL.
   - **Local Wi-Fi Only (no Tailscale account needed):** Switch Step 1 to **Local Wi-Fi Only** and click **Enable Local Wi-Fi (HTTPS + HTTP)**. This starts **Local HTTPS (`:8788`)** and **Local HTTP (`:8789`)**, protected by a **6-digit Access PIN** and instant-login **QR code** (with a one-click firewall button if `firewalld` blocks those ports).
     - On phones/tablets, download the optional **Local Root CA certificate (`.crt`)** from the **Host** tab to enable trusted HTTPS (for clipboard sync & iOS Home Screen PWA). On iPhone, install the profile and enable it under *Settings → General → About → Certificate Trust Settings*.
2. **Screen Sharing Permission (one-time KDE popup):**
   - Click **Approve Screen Sharing**, then click **Share / Allow** on the KDE Wayland dialog.
   - Your permission token is saved securely in `~/.config/bazzite-remote/portal.json` (`chmod 600`) so future sessions connect silently.
3. **Open on Your Phone, Tablet, or Laptop:**
   - Install and sign in to **Tailscale** on the other device using the same account.
   - On your PC's **Host** tab, scan the **QR code** with your phone camera.
   - Use the interactive **Quality Dial** to pick a tier (**Performance** `1080p / 30 FPS / 10 Mbps`, **Standard** `1440p / 60 FPS / 25 Mbps`, or **Quality** `4K / 60+ FPS / Max Mbps`) — then tap **Connect**. On multi-monitor setups, only the **primary display** is streamed.
   - Host audio automatically streams as **128 kbps Opus** while muting host speakers (toggleable in the Viewer settings or Host tab).
4. **View-Only Screen Sharing (Multi-Viewer):**
   - On the **Host** tab, start **Screen Share (View Only)** to share a Tailscale watch link/QR code with multiple viewers who see video and audio with zero mouse/keyboard control.

> **iPhone App Tip:** Open your Tailscale URL in **Safari** → tap **Share** → **Add to Home Screen**. Remote Desktop launches fullscreen with safe-area padding around the status bar, Dynamic Island, and home bar.

---

## Option 2: ZIP / Terminal Install (Advanced)

If you prefer the source archive (`remote-desktop.zip`), it already includes the pre-built web UI so you don't need Node.js or Podman:

```bash
unzip remote-desktop.zip
cd remote-desktop
./bootstrap.sh
```

`bootstrap.sh` is safe to re-run and preserves your existing `api.env` secret and saved screen-sharing permission token.

---

## Controls & Trackpad Gestures

| Action | Gesture / Control |
| --- | --- |
| Move cursor | 1-finger drag (with velocity-based cursor acceleration) |
| Left-click | 1-finger tap |
| Click and drag | Tap, then tap-and-drag |
| Scroll | 2-finger drag |
| Right-click | 2-finger tap |
| Pinch (2 fingers) | Zoom & pan the live stream (`1×`–`4×`) |
| Host Screen Fit | Tap top pill → **Sliders** icon → **Native / iPad (4:3) / iPhone Wide (16:9) / iPhone Tall (9:16)** (auto-restores on disconnect) |
| Cursor speed & acceleration | Tap top pill → **Sliders** icon (`0.5×`–`3.5×`, `On`/`Off`, saved automatically) |
| Remote keyboard | Tap the **Keyboard** button next to the FPS pill |
| Switch to Direct Touch | Tap top pill → **Trackpad / Direct** toggle |
| Switch quality tier live | Tap the FPS/resolution pill to open the interactive **Quality Dial** (**Performance** `1080p · 30 FPS · 10 Mbps`, **Standard** `1440p · 60 FPS · 25 Mbps`, **Quality** `4K · 60+ FPS · Max Mbps`) without freezing the stream |

---

## AppImage Options & Management

You can also run the AppImage from a terminal with flags:

```bash
./RemoteDesktop-1.6.0-x86_64.AppImage --setup       # Open the installer / management GUI
./RemoteDesktop-1.6.0-x86_64.AppImage --install     # Install or update directly in terminal
./RemoteDesktop-1.6.0-x86_64.AppImage --open        # Start services and open the dashboard
./RemoteDesktop-1.6.0-x86_64.AppImage --status      # Check service status & Tailscale URL
./RemoteDesktop-1.6.0-x86_64.AppImage --uninstall   # Cleanly remove all user-space files & services
```

Or use standard `systemd --user` commands:

```bash
systemctl --user status bazzite-remote-api.service bazzite-remote-tray.service
journalctl --user -u bazzite-remote-api.service -n 50
tailscale serve status
```

---

## Troubleshooting on a Fresh PC

- **Double-clicking the AppImage opens a text editor or asks what to run:**
  Make sure **Is executable** is checked (Right-click → **Properties** → **Permissions**), or drop it into **AppImage Installer**.
- **"Python 'venv' module is missing" (Ubuntu/Debian):**
  Bazzite ships `venv` built in. On Debian/Ubuntu, run `sudo apt install python3-venv` and retry.
- **No screen sharing / black video:**
  Open the **Host** tab and click **Approve Screen Sharing** again to re-grant the KDE Wayland XDG Desktop Portal permission. Confirm PipeWire GStreamer plugin is available (`gst-inspect-1.0 pipewiresrc`).
- **Can't reach `https://<your-pc>.<your-tailnet>.ts.net/` from phone:**
  1. Confirm both devices are signed into the **same Tailscale account**.
  2. Run `tailscale serve status` on the host — it should show `/` proxying to `http://127.0.0.1:8787`.
  3. If prompted for operator permission in the setup wizard, click **Grant Permission** (or run `sudo tailscale set --operator=$USER` once).
- **Still stuck?** Open `./RemoteDesktop-1.6.0-x86_64.AppImage --setup` and expand **Installation Log**, or check `journalctl --user -u bazzite-remote-api.service -n 50`.
- **In-app Updates & Diagnostics:** Open the **Host** tab to check GitHub for newer versions (**Software Update** → **Download Update** → **Restart App**) or use the **Action Needed** troubleshooter for one-click Tailscale/firewall/portal fixes.

---

## Manual Uninstall (Without AppImage)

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

---

## Architecture

| Component | Purpose | Location |
| --- | --- | --- |
| `control-plane/main.py` | FastAPI control plane, setup wizard, static PWA host, WebSocket signaling | `127.0.0.1:8787` |
| `control-plane/portal.py` | XDG Desktop Portal (`RemoteDesktop` + `ScreenCast`) + input injection | `~/.config/bazzite-remote/portal.json` |
| `control-plane/display.py` | KDE Wayland aspect-ratio presets (`kscreen-doctor`) + auto-restore | `~/.config/bazzite-remote/display_restore.json` |
| `control-plane/webrtc_streamer.py` | GStreamer PipeWire capture → `aiortc` WebRTC H.264 + input DataChannel | In-process |
| `control-plane/tray.py` | Native KDE system tray indicator & quick actions | `bazzite-remote-tray.service` |
| `desktop/appimage_gui.py` | Native GTK 4 + Libadwaita AppImage installer & management window | Bundled in AppImage |
| `web/` | React 18 + TypeScript + Tailwind CSS v4 PWA & Info view | `~/.local/share/bazzite-remote/web/dist` |
| `openapi.yaml` | Versioned `/api/v1/*` OpenAPI 3.1 contract | Bundled in AppImage & ZIP |
