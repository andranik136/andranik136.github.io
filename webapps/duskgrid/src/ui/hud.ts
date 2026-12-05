import {
  CameraMode,
  CitySettings,
  DroneAltitudeMode,
  LIMITS,
  RenderSettings,
  SimSettings,
  STANDARD_BENCHMARK,
} from '../config';
import { BENCHMARK_STEPS, BenchmarkProgress, BenchmarkResult } from '../benchmark';
import { MoodPreset, MoodSettings } from '../lighting/presets';

export interface VehicleSummary {
  name: string;
  speedKmh: number;
  id: number;
  color: string;
  height: number;
}

export interface PerfSnapshot {
  fps: number;
  frameMs: number;
  avgFps: number;
  low1Fps: number;
  drawCalls: number;
  triangles: number;
  resolution: string;
  buildings: number;
  vehicles: number;
  pedestrians: number;
}

export interface HUDCallbacks {
  onCityChange: (settings: CitySettings) => void;
  onRandomizeSeed: () => void;
  onMoodChange: (partial: Partial<MoodSettings>) => void;
  onPresetSelect: (name: string) => void;
  onPresetSave: (name: string) => void;
  onPresetDelete: (name: string) => void;
  onPresetExport: () => string;
  onPresetImport: (json: string) => number;
  onSimChange: (partial: Partial<SimSettings>) => void;
  onRenderChange: (partial: Partial<RenderSettings>) => void;
  onCameraMode: (mode: CameraMode) => void;
  onCinematicNext: (step: number) => void;
  onCinematicAuto: (enabled: boolean) => void;
  onDashcamFov: (fov: number) => void;
  onDroneSpeed: (speed: number) => void;
  onDroneAltitude: (mode: DroneAltitudeMode) => void;
  onDroneNewRoute: () => void;
  onDroneSkyscraper: () => void;
  onFlySpeed: (speed: number) => void;
  onCycleVehicle: (step: number) => void;
  onRandomVehicle: () => void;
  onClearSelection: () => void;
  onCapturePNG: () => void;
  onToggleHUD: () => void;
  onStartBenchmark: () => void;
  onCancelBenchmark: () => void;
}

interface RangeBinding {
  input: HTMLInputElement;
  valueEl: HTMLElement;
  format: (v: number) => string;
}

export function timePhaseLabel(t: number): string {
  if (t < 0.18) return 'Late Afternoon';
  if (t < 0.38) return 'Golden Hour';
  if (t < 0.52) return 'Golden Dusk';
  if (t < 0.68) return 'Blue Hour';
  if (t < 0.85) return 'Cobalt Twilight';
  return 'Night';
}

const HISTORY_LEN = 120;

/**
 * Full-page benchmark & sandbox menu plus top-left live FPS graph & GPU telemetry HUD.
 */
export class HUD {
  private readonly hudEl: HTMLDivElement;
  private readonly menuEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;

  // Top-left performance card elements
  private readonly fpsValEl: HTMLElement;
  private readonly msValEl: HTMLElement;
  private readonly avgValEl: HTMLElement;
  private readonly low1ValEl: HTMLElement;
  private readonly callsValEl: HTMLElement;
  private readonly trisValEl: HTMLElement;
  private readonly resValEl: HTMLElement;
  private readonly entitiesValEl: HTMLElement;
  private readonly graphCanvas: HTMLCanvasElement;
  private readonly graphCtx: CanvasRenderingContext2D;
  private readonly fpsHistory: number[] = [];

  // Benchmark UI elements
  private readonly menuBadgeEl: HTMLElement;
  private readonly scorecardEl: HTMLDivElement;
  private readonly ratingBoxEl: HTMLDivElement;
  private readonly ratingTitleEl: HTMLElement;
  private readonly ratingTaglineEl: HTMLElement;
  private readonly benchGraphCanvas: HTMLCanvasElement;
  private readonly benchGraphCtx: CanvasRenderingContext2D;
  private readonly scoreGridEl: HTMLDivElement;
  private readonly benchBannerEl: HTMLDivElement;
  private readonly benchBannerTextEl: HTMLElement;
  private readonly benchProgressFillEl: HTMLDivElement;

  // Controls
  private readonly modeButtons = new Map<CameraMode, HTMLButtonElement>();
  private readonly cinematicBox: HTMLElement;
  private readonly cinematicShotEl: HTMLElement;
  private readonly dashcamBox: HTMLElement;
  private readonly dashcamVehicleEl: HTMLElement;
  private readonly droneBox: HTMLElement;
  private readonly droneAltButtons = new Map<DroneAltitudeMode, HTMLButtonElement>();
  private readonly flyBox: HTMLElement;
  private readonly selectedToastEl: HTMLDivElement;
  private readonly selectedTextEl: HTMLElement;
  private readonly presetChipsEl: HTMLDivElement;
  private readonly seedInput: HTMLInputElement;
  private readonly presetNameInput: HTMLInputElement;
  private readonly importInput: HTMLInputElement;

  private readonly moodRanges = new Map<keyof MoodSettings, RangeBinding>();
  private readonly moodColors = new Map<keyof MoodSettings, HTMLInputElement>();
  private readonly cityRanges = new Map<keyof CitySettings, RangeBinding>();
  private readonly simRanges = new Map<keyof SimSettings, RangeBinding>();
  private flySpeedBinding!: RangeBinding;
  private dashcamFovBinding!: RangeBinding;
  private droneSpeedBinding!: RangeBinding;
  private pixelRatioBinding!: RangeBinding;
  private motionBlurBinding!: RangeBinding;
  private readonly fpsCapButtons = new Map<number, HTMLButtonElement>();
  private fpsCapValueEl!: HTMLElement;
  private pauseCheck!: HTMLInputElement;
  private audioCheck!: HTMLInputElement;
  private bloomCheck!: HTMLInputElement;
  private shadowsCheck!: HTMLInputElement;
  private crtCheck!: HTMLInputElement;
  private ambientCheck!: HTMLInputElement;
  private ambientQuickBtn!: HTMLButtonElement;
  private dashcamCrtCheck!: HTMLInputElement;
  private readonly crtOverlayEl: HTMLDivElement;
  private readonly crtTimeEl: HTMLElement;
  private readonly crtTeleEl: HTMLElement;

  private cityDraft: CitySettings;
  private activePresetName: string | null = 'Golden Dusk';
  private backendLabel = 'WebGPU';
  private lastResult: BenchmarkResult | null = null;
  private menuOpen = false;
  private hidden = false;
  private toastTimer = 0;

  constructor(
    private readonly root: HTMLElement,
    initialCity: CitySettings,
    initialMood: MoodSettings,
    initialSim: SimSettings,
    initialRender: RenderSettings,
    presets: MoodPreset[],
    private readonly cb: HUDCallbacks,
  ) {
    this.cityDraft = { ...initialCity };

    this.hudEl = el('div', 'dg-hud');
    this.root.appendChild(this.hudEl);

    // ---- Frameless Vice City Dashcam CRT Viewfinder Overlay (visible when CRT + Dashcam are active)
    this.crtOverlayEl = el('div', 'dg-crt-overlay hidden');
    const recBox = el('div', 'dg-crt-rec');
    const recRow = el('div', 'dg-crt-rec-row');
    recRow.append(el('span', 'dg-crt-dot'), textEl('span', '', 'REC · DASHCAM CH-02'));
    this.crtTimeEl = textEl('div', 'dg-crt-stamp', 'CAM 02 · 00:00:00');
    recBox.append(recRow, this.crtTimeEl);
    this.crtTeleEl = textEl('div', 'dg-crt-tele', '0 KM/H · 0 MPH');
    this.crtOverlayEl.append(recBox, this.crtTeleEl);
    this.hudEl.appendChild(this.crtOverlayEl);

    this.toastEl = el('div', 'dg-toast');
    this.root.appendChild(this.toastEl);

    // ---- Top-left Performance Telemetry + FPS Graph (flush full-width Menu button attached below)
    const perfCard = el('div', 'dg-panel dg-perf-card');
    const perfBody = el('div', 'dg-perf-body');

    const kpis = el('div', 'dg-perf-kpis');
    this.fpsValEl = textEl('span', 'dg-kpi-val fps-main', '--');
    this.msValEl = textEl('span', 'dg-kpi-val', '-- ms');
    this.avgValEl = textEl('span', 'dg-kpi-val', '--');
    this.low1ValEl = textEl('span', 'dg-kpi-val', '--');
    kpis.append(
      this.kpi('FPS', this.fpsValEl),
      this.kpi('Frame', this.msValEl),
      this.kpi('Avg', this.avgValEl),
      this.kpi('1% Low', this.low1ValEl),
    );

    this.graphCanvas = document.createElement('canvas');
    this.graphCanvas.className = 'dg-fps-canvas';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.graphCanvas.width = Math.round(278 * dpr);
    this.graphCanvas.height = Math.round(54 * dpr);
    const ctx = this.graphCanvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable for FPS graph');
    this.graphCtx = ctx;

    const meta = el('div', 'dg-perf-meta');
    this.callsValEl = textEl('span', '', 'Calls: 0');
    this.trisValEl = textEl('span', '', 'Tris: 0');
    this.resValEl = textEl('span', '', '0×0');
    this.entitiesValEl = textEl('span', '', '0 bldgs · 0 cars · 0 peds');
    this.entitiesValEl.style.gridColumn = '1 / -1';
    meta.append(this.callsValEl, this.trisValEl, this.resValEl, this.entitiesValEl);

    perfBody.append(kpis, this.graphCanvas, meta);
    const menuBtn = btn('Menu (M)', 'dg-perf-menu-btn', () => this.setMenuOpen(true));
    perfCard.append(perfBody, menuBtn);
    this.hudEl.appendChild(perfCard);

    // ---- Active Benchmark Progress Banner (top-center)
    this.benchBannerEl = el('div', 'dg-panel dg-bench-banner hidden');
    const bannerRow = el('div', 'dg-bench-banner-row');
    this.benchBannerTextEl = textEl('strong', '', 'Benchmark Running...');
    const stopBenchBtn = btn('Stop', 'dg-btn small', () => this.cb.onCancelBenchmark());
    bannerRow.append(this.benchBannerTextEl, stopBenchBtn);
    const track = el('div', 'dg-progress-track');
    this.benchProgressFillEl = el('div', 'dg-progress-fill');
    track.appendChild(this.benchProgressFillEl);
    this.benchBannerEl.append(bannerRow, track);
    this.hudEl.appendChild(this.benchBannerEl);

    // ---- Selected vehicle floating card (bottom-left)
    this.selectedToastEl = el('div', 'dg-panel dg-selected-toast hidden');
    this.selectedTextEl = textEl('span', '', '');
    const dashSelBtn = btn('Dashcam', 'dg-btn small primary', () => this.cb.onCameraMode('dashcam'));
    const clearSelBtn = btn('×', 'dg-btn small', () => this.cb.onClearSelection());
    this.selectedToastEl.append(this.selectedTextEl, dashSelBtn, clearSelBtn);
    this.hudEl.appendChild(this.selectedToastEl);

    // ---- Full-Page Menu Overlay
    this.menuEl = el('div', 'dg-menu-overlay closed');
    const menuHeader = el('div', 'dg-menu-header');
    const menuTitle = el('div', 'dg-menu-title');
    const h1 = textEl('h1', '', 'Tiny Living City — Sandbox & Benchmark');
    this.menuBadgeEl = textEl('span', 'dg-badge', 'Standard Stress Test');
    const sub = textEl('span', 'dg-menu-subtitle', 'Procedural 3D WebGPU / WebGL PC Stress Suite');
    menuTitle.append(el('span', 'dg-logo-dot'), h1, this.menuBadgeEl, sub);

    const menuHeaderActions = el('div', 'dg-menu-header-actions');
    this.ambientQuickBtn = btn('Ambient Mode (O)', 'dg-btn', () => {
      const next = !this.ambientCheck.checked;
      this.cb.onRenderChange({ ambientMode: next });
      this.showToast(`Ambient Mode: ${next ? 'ON (Optimized)' : 'OFF'}`);
    });
    this.ambientQuickBtn.title = 'Toggle Ambient Performance Mode (O): tighter draw distance, atmospheric fog & off-screen culling';
    const runBenchHeaderBtn = btn('Bench', 'dg-btn', () => this.cb.onStartBenchmark());
    runBenchHeaderBtn.title = 'Run Standard Stress Benchmark (B)';
    const hideUiHeaderBtn = btn('Hide UI (H)', 'dg-btn', () => {
      this.setMenuOpen(false);
      this.cb.onToggleHUD();
    });
    hideUiHeaderBtn.title = 'Hide all HUD overlays (press H to restore)';
    const pngHeaderBtn = btn('Capture PNG', 'dg-btn', () => this.cb.onCapturePNG());
    const closeMenuBtn = btn('Resume Viewport (Esc)', 'dg-btn resume', () => this.setMenuOpen(false));
    menuHeaderActions.append(this.ambientQuickBtn, runBenchHeaderBtn, hideUiHeaderBtn, pngHeaderBtn, closeMenuBtn);
    menuHeader.append(menuTitle, menuHeaderActions);

    const menuScroll = el('div', 'dg-menu-scroll');
    const menuGrid = el('div', 'dg-menu-grid');
    menuScroll.appendChild(menuGrid);
    this.menuEl.append(menuHeader, menuScroll);
    this.hudEl.appendChild(this.menuEl);

    // Card 1: PC Performance Benchmark (Single Standard Stress Preset + Graph + Rating)
    const benchCard = this.card('PC Performance Benchmark');
    const specBox = el('div', 'dg-bench-spec');
    const specTop = el('div', 'dg-bench-spec-title');
    specTop.append(
      textEl('span', '', STANDARD_BENCHMARK.name),
      textEl('span', 'dg-badge', `${BENCHMARK_STEPS.length} Steps`),
    );
    specBox.append(specTop, textEl('div', 'dg-bench-spec-sub', STANDARD_BENCHMARK.subtitle));

    const runBenchBtn = btn('Run Stress Benchmark', 'dg-btn primary', () => this.cb.onStartBenchmark());

    this.scorecardEl = el('div', 'dg-scorecard hidden');
    this.ratingBoxEl = el('div', 'dg-rating-box');
    this.ratingTitleEl = textEl('div', 'dg-rating-title', 'Street-Legal Rig');
    this.ratingTaglineEl = textEl('div', 'dg-rating-tagline', '');
    this.ratingBoxEl.append(
      textEl('span', 'dg-rating-kicker', 'Hardware Verdict'),
      this.ratingTitleEl,
      this.ratingTaglineEl,
    );

    this.benchGraphCanvas = document.createElement('canvas');
    this.benchGraphCanvas.className = 'dg-bench-graph';
    this.benchGraphCanvas.width = 760;
    this.benchGraphCanvas.height = 312;
    const bctx = this.benchGraphCanvas.getContext('2d');
    if (!bctx) throw new Error('2D canvas unavailable for benchmark graph');
    this.benchGraphCtx = bctx;

    this.scoreGridEl = el('div', 'dg-score-grid');
    const copyScoreBtn = btn('Copy Benchmark Summary', 'dg-btn small', () => {
      if (!this.lastResult) return;
      const r = this.lastResult;
      const fpsCurve = r.steps.map((s) => `S${s.step}(${s.totalAgents}):${s.avgFps.toFixed(1)}`).join(', ');
      const summary = `Tiny Living City Benchmark | Verdict: ${r.rating.title} | Steps Passed: ${r.passedSteps}/${BENCHMARK_STEPS.length} | Max Load (<29 FPS cutoff): ${r.maxVehicles} cars + ${r.maxPedestrians} peds (${r.maxAgents} total) | Peak: ${r.peakFps.toFixed(1)} FPS | ${r.resolution} | [${fpsCurve}]`;
      navigator.clipboard?.writeText(summary).catch(() => {});
      this.showToast('Copied benchmark summary to clipboard');
    });
    this.scorecardEl.append(this.ratingBoxEl, this.benchGraphCanvas, this.scoreGridEl, copyScoreBtn);
    benchCard.append(specBox, runBenchBtn, this.scorecardEl);
    menuGrid.appendChild(benchCard);

    // Card 2: Camera & Framing
    const camCard = this.card('Camera & Framing');
    const seg = el('div', 'dg-seg quad');
    const modes: [CameraMode, string][] = [
      ['cinematic', 'Cinematic [1]'],
      ['dashcam', 'Dashcam [2]'],
      ['drone', 'FPV Drone [3]'],
      ['fly', 'Free-Fly [4]'],
    ];
    for (const [m, label] of modes) {
      const b = btn(label, 'dg-btn', () => this.cb.onCameraMode(m));
      this.modeButtons.set(m, b);
      seg.appendChild(b);
    }
    camCard.appendChild(seg);

    const cameraContextEl = el('div', '');

    // 1: Cinematic Mode context
    this.cinematicBox = el('div', 'dg-vehicle-card');
    this.cinematicShotEl = textEl('div', '', '1/6 · Downtown Avenue Glide');
    const cineBtns = el('div', 'dg-inline');
    cineBtns.append(
      btn('Prev Shot', 'dg-btn small', () => this.cb.onCinematicNext(-1)),
      btn('Next Shot', 'dg-btn small', () => this.cb.onCinematicNext(1)),
    );
    this.addToggle(this.cinematicBox, 'Auto-Cycle Shots', true, (v) =>
      this.cb.onCinematicAuto(v),
    );
    this.cinematicBox.prepend(this.cinematicShotEl, cineBtns);

    // 2: Dashcam Mode context
    this.dashcamBox = el('div', 'dg-vehicle-card');
    this.dashcamVehicleEl = textEl('div', '', 'No vehicle selected');
    const dashBtns = el('div', 'dg-inline');
    dashBtns.append(
      btn('Prev', 'dg-btn small', () => this.cb.onCycleVehicle(-1)),
      btn('Next', 'dg-btn small', () => this.cb.onCycleVehicle(1)),
      btn('Random', 'dg-btn small', () => this.cb.onRandomVehicle()),
    );
    this.dashcamFovBinding = this.makeRange(
      'Wide FOV',
      72,
      105,
      1,
      84,
      (v) => `${Math.round(v)}°`,
      (v) => this.cb.onDashcamFov(v),
    );
    this.dashcamBox.append(
      this.dashcamVehicleEl,
      dashBtns,
      this.dashcamFovBinding.input.closest('.dg-row') as HTMLElement,
      textEl('div', 'dg-hint', 'Wide-angle moving car POV · Press V for CRT · Drag to glance'),
    );
    this.dashcamCrtCheck = this.addToggle(this.dashcamBox, 'CRT Video Effect (V)', initialRender.crt, (v) =>
      this.cb.onRenderChange({ crt: v }),
    );

    // 3: FPV Drone Mode context
    this.droneBox = el('div', 'dg-vehicle-card');
    this.droneSpeedBinding = this.makeRange(
      'Drone Speed',
      6,
      36,
      1,
      14,
      (v) => `${Math.round(v)} m/s`,
      (v) => this.cb.onDroneSpeed(v),
    );
    const altRow = el('div', 'dg-row');
    altRow.appendChild(textEl('span', '', 'Altitude Profile'));
    const altSeg = el('div', 'dg-seg');
    const alts: [DroneAltitudeMode, string][] = [
      ['low', 'Low'],
      ['dynamic', 'Dynamic'],
      ['high', 'High'],
    ];
    for (const [am, label] of alts) {
      const ab = btn(label, 'dg-btn small', () => this.cb.onDroneAltitude(am));
      this.droneAltButtons.set(am, ab);
      altSeg.appendChild(ab);
    }
    altRow.appendChild(altSeg);
    const droneBtns = el('div', 'dg-inline');
    droneBtns.append(
      btn('New Corridor', 'dg-btn small', () => this.cb.onDroneNewRoute()),
      btn('Skyscraper Shot', 'dg-btn small primary', () => this.cb.onDroneSkyscraper()),
    );
    this.droneBox.append(
      this.droneSpeedBinding.input.closest('.dg-row') as HTMLElement,
      altRow,
      droneBtns,
      textEl('div', 'dg-hint', 'Smooth avenue cruise & automatic skyscraper climb-orbit shots'),
    );

    // 4: Free-Fly Mode context
    this.flyBox = el('div', 'dg-vehicle-card');
    this.flySpeedBinding = this.makeRange(
      'Fly Speed',
      8,
      160,
      1,
      45,
      (v) => `${Math.round(v)} m/s`,
      (v) => this.cb.onFlySpeed(v),
    );
    this.flyBox.append(
      this.flySpeedBinding.input.closest('.dg-row') as HTMLElement,
      textEl('div', 'dg-hint', 'WASD / Arrows move · Q/E up/down · Scroll speed · Drag look'),
    );

    cameraContextEl.append(this.cinematicBox, this.dashcamBox, this.droneBox, this.flyBox);
    camCard.appendChild(cameraContextEl);

    const captureRow = el('div', 'dg-inline');
    const captureBtn = btn('Capture PNG', 'dg-btn primary', () => this.cb.onCapturePNG());
    captureBtn.style.flex = '1';
    const resetViewBtn = btn('Cinematic Reel', 'dg-btn', () => {
      this.cb.onCameraMode('cinematic');
      this.cb.onCinematicNext(1);
    });
    captureRow.append(captureBtn, resetViewBtn);
    camCard.appendChild(captureRow);

    const hotkeysHint = textEl(
      'div',
      'dg-hint',
      'Hotkeys: [M / Esc] Menu · [B] Benchmark · [H] Hide HUD · [1] Cinematic · [2] Dashcam · [3] FPV Drone · [4] Free-Fly · [P] Pause · [R] Seed',
    );
    camCard.appendChild(hotkeysHint);
    menuGrid.appendChild(camCard);

    // Card 3: Dusk & Moodboard
    const moodCard = this.card('Dusk & Moodboard');
    const duskRange = this.makeRange(
      'Time of Day',
      0,
      1,
      0.005,
      initialMood.time,
      (v) => `${v.toFixed(2)} · ${timePhaseLabel(v)}`,
      (v) => this.emitMood({ time: v }),
    );
    duskRange.input.classList.add('dg-dusk-track');
    this.moodRanges.set('time', duskRange);
    moodCard.appendChild(duskRange.input.closest('.dg-row') as HTMLElement);

    this.presetChipsEl = el('div', 'dg-chips');
    moodCard.appendChild(this.presetChipsEl);

    const saveRow = el('div', 'dg-inline');
    this.presetNameInput = document.createElement('input');
    this.presetNameInput.type = 'text';
    this.presetNameInput.placeholder = 'Custom preset name...';
    this.presetNameInput.className = 'dg-input';
    const saveBtn = btn('Save', 'dg-btn small primary', () => {
      const name = this.presetNameInput.value.trim();
      if (!name) {
        this.showToast('Enter a preset name first');
        return;
      }
      this.cb.onPresetSave(name);
      this.presetNameInput.value = '';
    });
    saveRow.append(this.presetNameInput, saveBtn);
    moodCard.appendChild(saveRow);

    const jsonRow = el('div', 'dg-inline');
    const exportBtn = btn('Export Presets', 'dg-btn small', () => {
      const json = this.cb.onPresetExport();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'tiny-living-city-presets.json';
      a.click();
      URL.revokeObjectURL(url);
      this.showToast('Exported custom presets JSON');
    });
    this.importInput = document.createElement('input');
    this.importInput.type = 'file';
    this.importInput.accept = 'application/json,.json';
    this.importInput.style.display = 'none';
    this.importInput.addEventListener('change', async () => {
      const file = this.importInput.files?.[0];
      if (!file) return;
      try {
        const count = this.cb.onPresetImport(await file.text());
        this.showToast(`Imported ${count} preset${count === 1 ? '' : 's'}`);
      } catch {
        this.showToast('Invalid preset JSON file');
      }
      this.importInput.value = '';
    });
    const importBtn = btn('Import Presets', 'dg-btn small', () => this.importInput.click());
    jsonRow.append(exportBtn, importBtn, this.importInput);
    moodCard.appendChild(jsonRow);

    const fineDetails = document.createElement('details');
    fineDetails.className = 'dg-subdetails';
    fineDetails.open = true;
    fineDetails.appendChild(textEl('summary', '', 'Atmosphere & Shaders'));
    const fineBody = el('div', 'dg-fine-grid');
    this.addMoodSlider(fineBody, 'sunAzimuth', 'Sun Azimuth', 0, 360, 1, initialMood.sunAzimuth, (v) => `${Math.round(v)}°`);
    this.addMoodSlider(fineBody, 'fog', 'Distance Fog', 0.2, 3, 0.05, initialMood.fog, (v) => `${v.toFixed(2)}×`);
    this.addMoodSlider(fineBody, 'exposure', 'Exposure', 0.5, 1.8, 0.02, initialMood.exposure, (v) => `${v.toFixed(2)}`);
    this.addMoodSlider(fineBody, 'lampIntensity', 'Streetlamps', 0, 2, 0.05, initialMood.lampIntensity, (v) => `${v.toFixed(2)}×`);
    this.addMoodSlider(fineBody, 'windowLit', 'Lit Windows', 0, 1.6, 0.05, initialMood.windowLit, (v) => `${Math.round(v * 100)}%`);
    this.addMoodSlider(fineBody, 'windowWarmth', 'Window Warmth', 0, 1, 0.02, initialMood.windowWarmth, (v) => `${Math.round(v * 100)}%`);
    this.addMoodSlider(fineBody, 'neon', 'Neon Signage', 0, 1, 0.02, initialMood.neon, (v) => `${Math.round(v * 100)}%`);
    this.addMoodSlider(fineBody, 'wetness', 'Road Wetness', 0, 1, 0.02, initialMood.wetness, (v) => `${Math.round(v * 100)}%`);
    this.addMoodSlider(fineBody, 'rain', 'Rain', 0, 1, 0.02, initialMood.rain, (v) => `${Math.round(v * 100)}%`);
    this.addMoodSlider(fineBody, 'clouds', 'Cloud Cover', 0, 1, 0.02, initialMood.clouds, (v) => `${Math.round(v * 100)}%`);
    this.addMoodSlider(fineBody, 'bloom', 'Bloom Glow', 0, 2, 0.05, initialMood.bloom, (v) => `${v.toFixed(2)}`);
    this.addMoodColor(fineBody, 'skyTint', 'Sky Tint', initialMood.skyTint);
    this.addMoodColor(fineBody, 'lampTint', 'Lamp Tint', initialMood.lampTint);
    fineDetails.appendChild(fineBody);
    moodCard.appendChild(fineDetails);
    menuGrid.appendChild(moodCard);

    // Card 4: City & Terrain
    const cityCard = this.card('City & Terrain');
    this.addCitySlider(cityCard, 'gridSize', 'Grid Blocks', LIMITS.gridMin, LIMITS.gridMax, 1, initialCity.gridSize, (v) => `${v}×${v}`);
    this.addCitySlider(cityCard, 'blockSize', 'Block Size', LIMITS.blockMin, LIMITS.blockMax, 2, initialCity.blockSize, (v) => `${v} m`);
    this.addCitySlider(cityCard, 'hills', 'Hill Slope', 0, 1, 0.05, initialCity.hills, (v) => `${Math.round(v * 100)}%`);
    this.addCitySlider(cityCard, 'heightScale', 'Skyline Height', 0.5, 2.0, 0.05, initialCity.heightScale, (v) => `${v.toFixed(2)}×`);

    const seedRow = el('div', 'dg-inline');
    this.seedInput = document.createElement('input');
    this.seedInput.type = 'text';
    this.seedInput.className = 'dg-input';
    this.seedInput.value = initialCity.seed;
    this.seedInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.applyCityDraft();
    });
    const randBtn = btn('Randomize Seed', 'dg-btn small', () => this.cb.onRandomizeSeed());
    seedRow.append(this.seedInput, randBtn);
    cityCard.appendChild(seedRow);

    const rebuildBtn = btn('Generate City', 'dg-btn primary', () => this.applyCityDraft());
    cityCard.appendChild(rebuildBtn);
    menuGrid.appendChild(cityCard);

    // Card 5: Traffic, Pedestrians & Render
    const simCard = this.card('Traffic, Pedestrians & Render');
    this.addSimSlider(simCard, 'trafficDensity', 'Traffic Density', 0, 1, 0.05, initialSim.trafficDensity, (v) => `${Math.round(v * 100)}%`);
    this.addSimSlider(simCard, 'pedestrianDensity', 'Pedestrians', 0, 1, 0.05, initialSim.pedestrianDensity, (v) => `${Math.round(v * 100)}%`);
    this.addSimSlider(simCard, 'simSpeed', 'Sim Speed', 0, 3, 0.1, initialSim.simSpeed, (v) => `${v.toFixed(1)}×`);
    this.addSimSlider(simCard, 'audioVolume', 'City Audio Volume', 0, 1, 0.05, initialSim.audioVolume, (v) => `${Math.round(v * 100)}%`);

    this.pixelRatioBinding = this.makeRange(
      'Resolution Scale',
      0.5,
      2.0,
      0.25,
      initialRender.pixelRatio,
      (v) => `${v.toFixed(2)}× DPR`,
      (v) => this.cb.onRenderChange({ pixelRatio: v }),
    );
    simCard.appendChild(this.pixelRatioBinding.input.closest('.dg-row') as HTMLElement);

    this.motionBlurBinding = this.makeRange(
      'Motion Blur',
      0,
      1,
      0.05,
      initialRender.motionBlur,
      (v) => (v <= 0.001 ? 'Off' : `${Math.round(v * 100)}%`),
      (v) => this.cb.onRenderChange({ motionBlur: v }),
    );
    simCard.appendChild(this.motionBlurBinding.input.closest('.dg-row') as HTMLElement);

    // FPS Cap selector (24 / 30 / 60 / Unlimited)
    const fpsCapRow = el('div', 'dg-row');
    const fpsCapHead = el('div', 'dg-row-head');
    this.fpsCapValueEl = textEl('strong', '', initialRender.fpsCap > 0 ? `${initialRender.fpsCap} FPS` : 'Unlimited');
    fpsCapHead.append(textEl('span', '', 'FPS Cap'), this.fpsCapValueEl);
    const fpsCapGroup = el('div', 'dg-inline');
    const fpsOptions: { val: number; label: string }[] = [
      { val: 24, label: '24' },
      { val: 30, label: '30' },
      { val: 60, label: '60' },
      { val: 0, label: 'Max' },
    ];
    for (const opt of fpsOptions) {
      const b = btn(opt.label, 'dg-btn small', () => this.cb.onRenderChange({ fpsCap: opt.val }));
      b.classList.toggle('active', initialRender.fpsCap === opt.val);
      this.fpsCapButtons.set(opt.val, b);
      fpsCapGroup.appendChild(b);
    }
    fpsCapRow.append(fpsCapHead, fpsCapGroup);
    simCard.appendChild(fpsCapRow);

    this.pauseCheck = this.addToggle(simCard, 'Pause Simulation (P)', initialSim.paused, (v) => this.cb.onSimChange({ paused: v }));
    this.audioCheck = this.addToggle(simCard, 'Ambient City Audio (U)', initialSim.audioEnabled, (v) => this.cb.onSimChange({ audioEnabled: v }));
    this.bloomCheck = this.addToggle(simCard, 'HDR Bloom', initialRender.bloom, (v) => this.cb.onRenderChange({ bloom: v }));
    this.shadowsCheck = this.addToggle(simCard, 'Sun Shadows', initialRender.shadows, (v) => this.cb.onRenderChange({ shadows: v }));
    this.crtCheck = this.addToggle(simCard, 'CRT Video Effect (V)', initialRender.crt, (v) => this.cb.onRenderChange({ crt: v }));
    this.ambientCheck = this.addToggle(simCard, 'Ambient Mode (O)', initialRender.ambientMode, (v) => this.cb.onRenderChange({ ambientMode: v }));
    menuGrid.appendChild(simCard);

    this.syncPresets(presets, this.activePresetName);
    this.syncDroneAltitude('dynamic');
    this.syncCameraMode('cinematic');
  }

  /* ------------------------------------------------------------- builders */

  private card(title: string): HTMLDivElement {
    const c = el('div', 'dg-menu-card');
    c.appendChild(textEl('h2', 'dg-card-title', title));
    return c;
  }

  private kpi(label: string, valEl: HTMLElement): HTMLDivElement {
    const box = el('div', 'dg-kpi');
    box.append(textEl('span', 'dg-kpi-label', label), valEl);
    return box;
  }

  private makeRange(
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    format: (v: number) => string,
    onChange: (v: number) => void,
  ): RangeBinding {
    const row = el('div', 'dg-row');
    const head = el('div', 'dg-row-head');
    head.appendChild(textEl('span', '', label));
    const valueEl = textEl('strong', '', format(initial));
    head.appendChild(valueEl);

    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      valueEl.textContent = format(v);
      onChange(v);
    });
    row.append(head, input);
    return { input, valueEl, format };
  }

  private addMoodSlider(
    parent: HTMLElement,
    key: keyof MoodSettings,
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    format: (v: number) => string,
  ): void {
    const binding = this.makeRange(label, min, max, step, initial, format, (v) => this.emitMood({ [key]: v } as Partial<MoodSettings>));
    this.moodRanges.set(key, binding);
    parent.appendChild(binding.input.closest('.dg-row') as HTMLElement);
  }

  private addMoodColor(parent: HTMLElement, key: keyof MoodSettings, label: string, initial: string): void {
    const row = el('div', 'dg-color-row');
    row.appendChild(textEl('span', '', label));
    const input = document.createElement('input');
    input.type = 'color';
    input.value = initial;
    input.addEventListener('input', () => this.emitMood({ [key]: input.value } as Partial<MoodSettings>));
    row.appendChild(input);
    this.moodColors.set(key, input);
    parent.appendChild(row);
  }

  private addCitySlider(
    parent: HTMLElement,
    key: keyof CitySettings,
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    format: (v: number) => string,
  ): void {
    const binding = this.makeRange(label, min, max, step, initial, format, (v) => {
      (this.cityDraft as unknown as Record<string, number | string>)[key] = v;
    });
    this.cityRanges.set(key, binding);
    parent.appendChild(binding.input.closest('.dg-row') as HTMLElement);
  }

  private addSimSlider(
    parent: HTMLElement,
    key: keyof SimSettings,
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    format: (v: number) => string,
  ): void {
    const binding = this.makeRange(label, min, max, step, initial, format, (v) => {
      this.cb.onSimChange({ [key]: v } as Partial<SimSettings>);
    });
    this.simRanges.set(key, binding);
    parent.appendChild(binding.input.closest('.dg-row') as HTMLElement);
  }

  private addToggle(parent: HTMLElement, label: string, initial: boolean, onChange: (v: boolean) => void): HTMLInputElement {
    const lbl = document.createElement('label');
    lbl.className = 'dg-toggle';
    lbl.appendChild(textEl('span', '', label));
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = initial;
    input.addEventListener('change', () => onChange(input.checked));
    lbl.appendChild(input);
    parent.appendChild(lbl);
    return input;
  }

  private emitMood(partial: Partial<MoodSettings>): void {
    this.activePresetName = null;
    this.highlightPresetChip();
    if (partial.time !== undefined) {
      const timeRange = this.moodRanges.get('time');
      if (timeRange) {
        timeRange.input.value = String(partial.time);
        timeRange.valueEl.textContent = timeRange.format(partial.time);
      }
    }
    this.cb.onMoodChange(partial);
  }

  private applyCityDraft(): void {
    this.cityDraft.seed = this.seedInput.value.trim() || 'duskgrid';
    this.cb.onCityChange({ ...this.cityDraft });
  }

  private highlightPresetChip(): void {
    const chips = this.presetChipsEl.querySelectorAll<HTMLElement>('.dg-chip');
    chips.forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.preset === this.activePresetName);
    });
  }

  private drawFpsGraph(): void {
    const ctx = this.graphCtx;
    const w = this.graphCanvas.width;
    const h = this.graphCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const maxFps = Math.max(70, ...this.fpsHistory, 65);
    const yFor = (fps: number) => h - Math.min(1, Math.max(0, fps / maxFps)) * (h - 6) - 3;

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    for (const ref of [60, 29]) {
      const ry = Math.round(yFor(ref)) + 0.5;
      ctx.strokeStyle = ref === 60 ? 'rgba(74, 222, 128, 0.28)' : 'rgba(244, 102, 102, 0.32)';
      ctx.beginPath();
      ctx.moveTo(0, ry);
      ctx.lineTo(w, ry);
      ctx.stroke();
    }
    ctx.restore();

    if (this.fpsHistory.length < 2) return;

    const latest = this.fpsHistory[this.fpsHistory.length - 1];
    const stroke = latest >= 50 ? '#4ade80' : latest >= 29 ? '#f59e42' : '#f46666';

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, latest >= 50 ? 'rgba(74, 222, 128, 0.34)' : latest >= 29 ? 'rgba(245, 158, 66, 0.34)' : 'rgba(244, 102, 102, 0.34)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

    const stepX = w / (HISTORY_LEN - 1);
    const startX = w - (this.fpsHistory.length - 1) * stepX;

    ctx.beginPath();
    for (let i = 0; i < this.fpsHistory.length; i++) {
      const px = startX + i * stepX;
      const py = yFor(this.fpsHistory[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.lineTo(w, h);
    ctx.lineTo(startX, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  private drawBenchmarkGraph(result: BenchmarkResult): void {
    const ctx = this.benchGraphCtx;
    const w = this.benchGraphCanvas.width;
    const h = this.benchGraphCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const steps = result.steps;
    if (!steps.length) return;

    const padL = 62;
    const padR = 26;
    const padT = 32;
    const padB = 46;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const maxFps = Math.max(70, Math.ceil((result.peakFps + 10) / 10) * 10);
    const yFor = (fps: number) => padT + ph - Math.min(1, Math.max(0, fps / maxFps)) * ph;
    const xFor = (idx: number) =>
      steps.length === 1 ? padL + pw / 2 : padL + (idx / (steps.length - 1)) * pw;

    // Subtle horizontal grid + Y labels
    ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const ticks = [0, 29, 60];
    if (maxFps >= 90) ticks.push(90);
    if (maxFps >= 120) ticks.push(120);

    for (const tick of ticks) {
      if (tick > maxFps) continue;
      const y = Math.round(yFor(tick)) + 0.5;
      ctx.save();
      if (tick === STANDARD_BENCHMARK.fpsThreshold) {
        ctx.setLineDash([7, 5]);
        ctx.strokeStyle = 'rgba(244, 102, 102, 0.72)';
        ctx.lineWidth = 2;
        ctx.fillStyle = '#f87171';
      } else {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 1;
        ctx.fillStyle = '#8b97b0';
      }
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(String(tick), padL - 10, y);
      ctx.restore();
    }

    // Area gradient + line connecting steps
    const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
    grad.addColorStop(0, 'rgba(122, 162, 255, 0.34)');
    grad.addColorStop(1, 'rgba(122, 162, 255, 0.02)');

    ctx.beginPath();
    steps.forEach((s, i) => {
      const px = xFor(i);
      const py = yFor(s.avgFps);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = '#7aa2ff';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    if (steps.length > 1) {
      ctx.lineTo(xFor(steps.length - 1), padT + ph);
      ctx.lineTo(xFor(0), padT + ph);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Step dots + FPS labels + agent load labels
    ctx.textAlign = 'center';
    steps.forEach((s, i) => {
      const px = xFor(i);
      const py = yFor(s.avgFps);
      const dotColor = s.avgFps >= 50 ? '#4ade80' : s.passed ? '#f59e42' : '#f46666';

      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#070a12';
      ctx.stroke();

      // FPS label above dot
      ctx.font = '700 17px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = '#eef1f7';
      ctx.textBaseline = 'bottom';
      ctx.fillText(s.avgFps.toFixed(0), px, Math.max(20, py - 10));

      // Total agent count below X axis (thin out labels when > 10 steps so they never collide)
      if (steps.length <= 10 || i % 2 === 0 || i === steps.length - 1) {
        ctx.font = '500 16px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = '#94a0b8';
        ctx.textBaseline = 'top';
        const loadLabel = s.totalAgents >= 1000 ? `${(s.totalAgents / 1000).toFixed(1)}k` : String(s.totalAgents);
        ctx.fillText(loadLabel, px, padT + ph + 10);
      }
    });
  }

  /* --------------------------------------------------------- public sync */

  setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    this.menuEl.classList.toggle('closed', !open);
  }

  isMenuOpen(): boolean {
    return this.menuOpen;
  }

  syncBenchmarkProgress(progress: BenchmarkProgress | null): void {
    if (!progress) {
      this.benchBannerEl.classList.add('hidden');
      this.menuBadgeEl.textContent = this.ambientCheck.checked ? 'Ambient Mode' : 'Standard Stress Test';
      return;
    }
    this.menuBadgeEl.textContent = `Bench ${progress.step}/${progress.totalSteps}`;
    this.benchBannerEl.classList.remove('hidden');
    this.benchBannerTextEl.textContent = `Step ${progress.step}/${progress.totalSteps} · ${progress.vehicles} cars + ${progress.pedestrians} peds · ${Math.round(progress.liveFps)} FPS (< 29 stops)`;
    const pct = Math.min(100, (progress.stepElapsed / progress.stepDuration) * 100);
    this.benchProgressFillEl.style.width = `${pct.toFixed(1)}%`;
  }

  showBenchmarkResult(result: BenchmarkResult): void {
    this.lastResult = result;
    this.scorecardEl.classList.remove('hidden');

    this.ratingBoxEl.style.borderLeftColor = result.rating.color;
    this.ratingTitleEl.textContent = result.rating.title;
    this.ratingTitleEl.style.color = result.rating.color;
    this.ratingTaglineEl.textContent = result.rating.tagline;

    this.drawBenchmarkGraph(result);

    this.scoreGridEl.replaceChildren();
    const breakLabel = result.breakingStep ? `Step ${result.breakingStep} (${result.finalFps.toFixed(1)} FPS)` : 'None (Cleared All!)';
    const maxLoadLabel = result.maxAgents > 0 ? `${result.maxVehicles} cars + ${result.maxPedestrians} peds` : '0 (Below 29 on S1)';
    const rows: [string, string][] = [
      ['Steps Passed', `${result.passedSteps} / ${BENCHMARK_STEPS.length}`],
      ['Peak FPS', `${result.peakFps.toFixed(1)} FPS`],
      ['Max Passing Load', maxLoadLabel],
      ['Breaking Point', breakLabel],
      ['Draw Calls', String(result.drawCalls)],
      ['Triangles', `${(result.triangles / 1000).toFixed(0)}k`],
      ['Resolution', result.resolution],
      ['Cutoff Rule', `< ${STANDARD_BENCHMARK.fpsThreshold} FPS`],
    ];
    for (const [k, v] of rows) {
      const item = document.createElement('div');
      item.append(document.createTextNode(`${k}: `), textEl('strong', '', v));
      this.scoreGridEl.appendChild(item);
    }
    this.setMenuOpen(true);
  }

  syncPerf(snap: PerfSnapshot): void {
    this.fpsHistory.push(snap.fps);
    if (this.fpsHistory.length > HISTORY_LEN) this.fpsHistory.shift();
    this.drawFpsGraph();

    this.fpsValEl.textContent = `${Math.round(snap.fps)}`;
    this.fpsValEl.style.color = snap.fps >= 50 ? 'var(--dg-green)' : snap.fps >= 29 ? 'var(--dg-amber)' : 'var(--dg-danger)';
    this.msValEl.textContent = `${snap.frameMs.toFixed(1)} ms`;
    this.avgValEl.textContent = `${Math.round(snap.avgFps)}`;
    this.low1ValEl.textContent = `${Math.round(snap.low1Fps)}`;

    this.callsValEl.textContent = `Calls: ${snap.drawCalls}`;
    this.trisValEl.textContent = `Tris: ${(snap.triangles / 1000).toFixed(0)}k`;
    this.resValEl.textContent = snap.resolution;
    this.entitiesValEl.textContent = `${snap.buildings} bldgs · ${snap.vehicles} cars · ${snap.pedestrians} peds · ${this.backendLabel}`;
  }

  syncBackend(label: string): void {
    this.backendLabel = label;
  }

  syncMood(mood: MoodSettings, presetName: string | null = null): void {
    this.activePresetName = presetName;
    for (const [k, b] of this.moodRanges) {
      const v = mood[k] as number;
      b.input.value = String(v);
      b.valueEl.textContent = b.format(v);
    }
    for (const [k, input] of this.moodColors) {
      input.value = mood[k] as string;
    }
    this.highlightPresetChip();
  }

  syncPresets(presets: MoodPreset[], activeName: string | null = this.activePresetName): void {
    this.activePresetName = activeName;
    this.presetChipsEl.replaceChildren();
    for (const preset of presets) {
      const chip = el('div', 'dg-chip');
      chip.dataset.preset = preset.name;
      if (preset.name === activeName) chip.classList.add('active');
      chip.appendChild(textEl('span', '', preset.name));
      chip.addEventListener('click', () => this.cb.onPresetSelect(preset.name));
      if (!preset.builtin) {
        const del = textEl('button', 'dg-chip-del', '×');
        del.title = `Delete ${preset.name}`;
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cb.onPresetDelete(preset.name);
        });
        chip.appendChild(del);
      }
      this.presetChipsEl.appendChild(chip);
    }
  }

  syncCameraMode(mode: CameraMode): void {
    for (const [m, b] of this.modeButtons) {
      b.classList.toggle('active', m === mode);
    }
    this.cinematicBox.style.display = mode === 'cinematic' ? '' : 'none';
    this.dashcamBox.style.display = mode === 'dashcam' ? '' : 'none';
    this.droneBox.style.display = mode === 'drone' ? '' : 'none';
    this.flyBox.style.display = mode === 'fly' ? '' : 'none';
  }

  syncCinematicShot(label: string): void {
    this.cinematicShotEl.textContent = label;
  }

  syncDroneAltitude(mode: DroneAltitudeMode): void {
    for (const [m, b] of this.droneAltButtons) {
      b.classList.toggle('active', m === mode);
    }
  }

  syncFlySpeed(speed: number): void {
    this.flySpeedBinding.input.value = String(speed);
    this.flySpeedBinding.valueEl.textContent = this.flySpeedBinding.format(speed);
  }

  syncCity(settings: CitySettings): void {
    this.cityDraft = { ...settings };
    this.seedInput.value = settings.seed;
    for (const [k, b] of this.cityRanges) {
      const v = settings[k] as number;
      b.input.value = String(v);
      b.valueEl.textContent = b.format(v);
    }
  }

  syncSim(sim: SimSettings): void {
    for (const [k, b] of this.simRanges) {
      const v = sim[k] as number;
      b.input.value = String(v);
      b.valueEl.textContent = b.format(v);
    }
    this.pauseCheck.checked = sim.paused;
    this.audioCheck.checked = sim.audioEnabled;
  }

  syncRender(render: RenderSettings): void {
    this.bloomCheck.checked = render.bloom;
    this.shadowsCheck.checked = render.shadows;
    this.crtCheck.checked = render.crt;
    this.dashcamCrtCheck.checked = render.crt;
    this.ambientCheck.checked = render.ambientMode;
    this.ambientQuickBtn.classList.toggle('active', render.ambientMode);
    if (!this.benchBannerEl || this.benchBannerEl.classList.contains('hidden')) {
      this.menuBadgeEl.textContent = render.ambientMode ? 'Ambient Mode' : 'Standard Stress Test';
    }
    this.pixelRatioBinding.input.value = String(render.pixelRatio);
    this.pixelRatioBinding.valueEl.textContent = this.pixelRatioBinding.format(render.pixelRatio);
    this.motionBlurBinding.input.value = String(render.motionBlur);
    this.motionBlurBinding.valueEl.textContent = this.motionBlurBinding.format(render.motionBlur);
    this.fpsCapValueEl.textContent = render.fpsCap > 0 ? `${render.fpsCap} FPS` : 'Unlimited';
    for (const [val, b] of this.fpsCapButtons) {
      b.classList.toggle('active', render.fpsCap === val);
    }
  }

  syncCrtOverlay(crt: boolean, mode: CameraMode): void {
    const show = crt && mode === 'dashcam';
    this.crtOverlayEl.classList.toggle('hidden', !show);
    if (show) this.tickDashcamClock();
  }

  tickDashcamClock(): void {
    if (this.crtOverlayEl.classList.contains('hidden')) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    this.crtTimeEl.textContent = `CAM 02 · ${hh}:${mm}:${ss}`;
  }

  syncSelectedVehicle(info: VehicleSummary | null, mode: CameraMode): void {
    if (!info) {
      this.dashcamVehicleEl.textContent = 'No vehicles active';
      this.crtTeleEl.textContent = '0 KM/H · 0 MPH · STANDBY';
      this.selectedToastEl.classList.add('hidden');
      return;
    }
    const kmh = Math.round(info.speedKmh);
    const mph = Math.round(kmh * 0.621371);
    this.crtTeleEl.textContent = `${String(kmh).padStart(2, '0')} KM/H · ${String(mph).padStart(2, '0')} MPH · ${info.name.toUpperCase()} #${info.id + 1}`;
    const html = `<span class="dg-swatch" style="background:${info.color}"></span><strong>${info.name}</strong> #${info.id + 1} · ${kmh} km/h`;
    this.dashcamVehicleEl.innerHTML = html;
    if (mode === 'dashcam') {
      this.selectedToastEl.classList.add('hidden');
    } else {
      this.selectedTextEl.innerHTML = html;
      this.selectedToastEl.classList.remove('hidden');
    }
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.hudEl.classList.toggle('hud-hidden', hidden);
    if (hidden) this.showToast('HUD hidden — press H to restore');
  }

  isHidden(): boolean {
    return this.hidden;
  }

  showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 2200);
  }

  dispose(): void {
    window.clearTimeout(this.toastTimer);
    this.root.replaceChildren();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function textEl<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const node = el(tag, className);
  node.textContent = text;
  return node;
}

function btn(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', className);
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}
