# DuskGrid

**DuskGrid** is a procedural 3D architectural and street-life sandbox built with **TypeScript**, **Vite**, and **Three.js**. It generates deterministic multi-tier skylines, rolling terrain, street grids, traffic, and pedestrians at 60 FPS using `InstancedMesh` batching and custom shader extensions.

## Core Features

1. **Procedural City & Terrain Generator (`src/generator/`)**
   - Configurable grid dimensions (`6×6` up to `24×24` blocks), block size (`24–64 m`), terrain slope/hill intensity, skyline height scale, and deterministic seed string with **Randomize Seed**.
   - Terrain-draped sidewalks, curbs, asphalt roads, crosswalks, stop lines, streetlights, traffic signals, parks, plazas, and multi-tier architectural buildings with setbacks, trim ledges, rooftop penthouses, water tanks, aircraft beacons, neon signage, and procedural emissive window grids.

2. **Dusk Lighting & Atmosphere Moodboard (`src/lighting/`)**
   - Smooth **Time of Day / Dusk** scrubber (`0.0` Late Afternoon → `0.5` Golden/Blue Dusk → `1.0` Night) driving directional sun/moon lighting, sky dome gradients, clouds, stars, exponential distance fog, ACES Filmic exposure, HDR UnrealBloom, wet-asphalt puddle sheen, baked streetlamp & neon spill maps, vehicle headlights/taillights, and building window emission.
   - Built-in mood presets (**Late Afternoon**, **Golden Dusk**, **Cobalt Twilight**, **Rainy Neon Night**, **Midnight Noir**) plus custom preset saving, deleting (`localStorage`), and JSON export/import.

3. **Simulated Traffic & Pedestrians (`src/simulation/`)**
   - Instanced sedans, SUVs, taxis, vans, and city buses following road lanes with smooth Bézier intersection turns, timed traffic signals, spatial-hash car-following, brake lights, additive headlight road beams, and click-to-select inspection.
   - Instanced pedestrians walking along sidewalk loops and crosswalks across the grid.

4. **Multi-POV Camera System (`src/cameras/`)**
   - **Pedestrian POV (`1`)**: Street-level camera with `WASD`/Arrow walking, `Shift` sprint, pointer-drag look, terrain following, and building collision sliding.
   - **Free-Fly POV (`2`)**: 3D architectural inspection camera with `WASD`/Arrows, `Q`/`E` vertical lift, `Shift` boost, and scroll-wheel / slider speed control.
   - **Vehicle Chase POV (`3`)**: Smooth dynamic chase camera tracking a selected or random vehicle with orbit look, scroll-wheel zoom, and Prev/Next/Random switching.
   - Collapsible HUD (`H` hotkey) for unobstructed architectural framing and a **Capture PNG** button to save canvas screenshots.

## Project Structure

```text
webapps/duskgrid/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── src/
    ├── main.ts                  # Application entrypoint
    ├── app.ts                   # Main loop, world lifecycle, PNG capture & hotkeys
    ├── config.ts                # Shared constants, defaults & settings types
    ├── core/
    │   ├── math.ts              # Clamping, damping & easing helpers
    │   ├── noise.ts             # Seeded 2D Value Noise & fBm
    │   └── rng.ts               # Deterministic Mulberry32 PRNG & seed generator
    ├── generator/
    │   ├── buildings.ts         # Parcel splitting, setbacks, ledges, roof details & neon signs
    │   ├── city.ts              # City assembly, instanced buildings & spatial queries
    │   ├── cityMaterials.ts     # Shared shader patches (windows, wet puddles, lamp/neon maps)
    │   ├── geometry.ts          # Terrain-draped mesh builder & colored geometry merging
    │   ├── layout.ts            # Block grid, downtown density field & park/plaza zoning
    │   ├── streets.ts           # Sidewalk plinths, road markings, lamps, signals & lightmaps
    │   └── terrain.ts           # Variable-resolution rolling terrain & outer rim hills
    ├── lighting/
    │   ├── atmosphere.ts        # Sun/moon lights, fog, PMREM sky reflections & uniforms
    │   ├── keyframes.ts         # Time-of-day keyframe interpolation curves
    │   ├── postfx.ts            # EffectComposer with UnrealBloomPass & OutputPass
    │   ├── presets.ts           # Built-in mood presets & localStorage persistence
    │   ├── rain.ts              # GPU-animated rain streaks
    │   └── sky.ts               # Procedural sky dome shader (sun, moon, stars, clouds)
    ├── simulation/
    │   ├── pedestrians.ts       # Sidewalk/crosswalk graph & instanced pedestrians
    │   ├── roadGraph.ts         # Street intersection graph & traffic signal timing
    │   ├── traffic.ts           # Instanced vehicles, lane/turn kinematics & picking
    │   └── vehicleGeometry.ts   # Unit car, van/bus, headlight, taillight & beam geometries
    ├── cameras/
    │   ├── cameraManager.ts     # Seamless POV switching & pointer/keyboard dispatch
    │   ├── chaseCamera.ts       # Dynamic vehicle chase & orbit camera
    │   ├── freeFlyCamera.ts     # 3D architectural flight camera
    │   └── pedestrianCamera.ts  # Street-level camera with wall sliding
    └── ui/
        ├── hud.ts               # Collapsible HUD, moodboard, city controls & vehicle card
        └── styles.css           # Glassmorphic overlay styling
```

## Setup & Running

Requires **Node.js** (v18+ recommended) and **npm**.

```bash
cd webapps/duskgrid
npm install
npm run dev
```

Then open the local URL printed by Vite (default `http://localhost:5173`).

### Production Build & Typecheck

```bash
cd webapps/duskgrid
npm run typecheck
npm run build
npm run preview
```

## Controls & Hotkeys

| Input | Action |
| --- | --- |
| `1` / `2` / `3` | Switch between **Pedestrian**, **Free-Fly**, and **Vehicle Chase** POV |
| `W A S D` / `Arrow Keys` | Move horizontally (or forward/strafe in Free-Fly) |
| `E` / `Space` & `Q` / `C` | Ascend / descend (Free-Fly POV) |
| `Shift` | Sprint (Pedestrian) / Speed boost (Free-Fly) |
| Left-Click + Drag | Look around / Orbit chased vehicle |
| Mouse Wheel | Adjust flight speed (Free-Fly) or chase distance (Chase) |
| Click Vehicle | Select & inspect vehicle (or chase immediately in Chase POV) |
| `H` | Hide / show HUD for clean architectural framing |
| `P` | Pause / resume traffic & pedestrian simulation |
| `R` | Randomize seed & regenerate city |
