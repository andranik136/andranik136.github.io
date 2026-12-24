# Dark Glass — KDE Plasma 6 Theme Suite

A deep AMOLED obsidian KDE Plasma 6 theme suite crafted for **Bazzite Linux**, featuring a native 4K Dark Glass rings wallpaper, borderless obsidian glass floating dock & task pills, Electric Amethyst (`#A855F7` / `#9333EA`) and Electric Cyan (`#00E5FF`) neon accents, matching Konsole terminal theme, Fastfetch preset, and a centered floating dock Global Theme.

## Included Components

- **KDE Color Scheme** (`color-schemes/DarkGlass.colors`) — AMOLED `#040407` views, `#08090D` windows, `#1270FF` electric selection pills, and `contrast=7` crisp dividers.
- **Plasma 6 Desktop Style** (`plasma/desktoptheme/Dark-Glass/`) — Borderless rounded `.svgz` panels and task manager pills, plus obsidian dialogs, tooltips, desktop widget cards, and plasmoid headings (with `translucent/`, `opaque/`, and `solid/` variants).
- **Global Theme (Look & Feel)** (`plasma/look-and-feel/io.github.andranik136.DarkGlass/`) — Wires the Color Scheme, Plasma Style, Wallpaper, Breeze `Tiny` window border, and optional centered floating dock layout with the Bazzite launcher icon.
- **4K Dark Glass Wallpaper** (`wallpapers/DarkGlass/`) — `3840x2160`, `2560x1440`, and `1920x1080` variants.
- **Konsole Color Scheme & Profile** (`konsole/DarkGlass.*`) — True black `#000000` background (`0.95` opacity) with Electric Cyan, Cobalt, and Amethyst ANSI palette.
- **Fastfetch Preset** (`fastfetch/dark-glass.jsonc`) — Matching cyan & amethyst system info layout.

## Installation (Bazzite / KDE Plasma 6)

```bash
tar -xzf dark-glass.tar.gz
cd dark-glass

# One-step install and apply (colors, Plasma style, 4K wallpaper, Breeze outline, & Konsole profile):
./apply.sh

# Or also apply the centered floating dock Global Theme layout:
./apply.sh --layout

# Or install files only without activating:
./install.sh
```

### Optional Fastfetch Preset

```bash
fastfetch --config ~/.config/fastfetch/dark-glass.jsonc
```

## Uninstall

```bash
./uninstall.sh
```
