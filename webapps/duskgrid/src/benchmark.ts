import { PerspectiveCamera, Vector3 } from 'three';
import { STANDARD_BENCHMARK } from './config';
import { City } from './generator/city';

export interface BenchmarkStepSpec {
  step: number;
  vehicles: number;
  pedestrians: number;
}

export const BENCHMARK_STEPS: BenchmarkStepSpec[] = [
  { step: 1, vehicles: 500, pedestrians: 1000 },
  { step: 2, vehicles: 1000, pedestrians: 2000 },
  { step: 3, vehicles: 1600, pedestrians: 3200 },
  { step: 4, vehicles: 2300, pedestrians: 4600 },
  { step: 5, vehicles: 3100, pedestrians: 6200 },
  { step: 6, vehicles: 4000, pedestrians: 8000 },
  { step: 7, vehicles: 5000, pedestrians: 10000 },
  { step: 8, vehicles: 6200, pedestrians: 12400 },
  { step: 9, vehicles: 7500, pedestrians: 15000 },
  { step: 10, vehicles: 9000, pedestrians: 18000 },
  { step: 11, vehicles: 10500, pedestrians: 21000 },
  { step: 12, vehicles: 12500, pedestrians: 25000 },
  { step: 13, vehicles: 14500, pedestrians: 29000 },
  { step: 14, vehicles: 17000, pedestrians: 34000 },
];

export interface BenchmarkRating {
  title: string;
  tagline: string;
  color: string;
}

export function rateBenchmark(passedSteps: number): BenchmarkRating {
  if (passedSteps === 0) {
    return {
      title: 'Smart Toaster',
      tagline: 'Bread-browning silicon. Great for bagels, allergic to WebGL.',
      color: '#f46666',
    };
  }
  if (passedSteps <= 2) {
    return {
      title: 'Office Potato',
      tagline: 'Built for spreadsheets and 47 browser tabs, not evening rush hour.',
      color: '#fb923c',
    };
  }
  if (passedSteps <= 4) {
    return {
      title: 'Coffee-Shop Laptop',
      tagline: 'Respectable commuter rig. Handles dusk traffic before the fans lift off.',
      color: '#f59e42',
    };
  }
  if (passedSteps <= 5) {
    return {
      title: 'Street-Legal Rig',
      tagline: 'Solid gaming PC. Smooth twilight cruising through dense city blocks.',
      color: '#facc15',
    };
  }
  if (passedSteps <= 8) {
    return {
      title: 'Turbocharged Workstation',
      tagline: 'High-end laptop / desktop muscle. Chews through massive crowds effortlessly.',
      color: '#4ade80',
    };
  }
  if (passedSteps <= 12) {
    return {
      title: 'NASA Mission Control',
      tagline: 'Flagship silicon. Launching skylines into orbit without breaking a sweat.',
      color: '#38bdf8',
    };
  }
  return {
    title: 'Area 51 UFO',
    tagline: 'Reverse-engineered alien hardware. Defies frame-time physics.',
    color: '#c084fc',
  };
}

export interface BenchmarkStepResult {
  step: number;
  vehicles: number;
  pedestrians: number;
  totalAgents: number;
  avgFps: number;
  low1Fps: number;
  avgFrameMs: number;
  drawCalls: number;
  triangles: number;
  passed: boolean;
}

export interface BenchmarkProgress {
  step: number;
  totalSteps: number;
  vehicles: number;
  pedestrians: number;
  stepElapsed: number;
  stepDuration: number;
  liveFps: number;
}

export interface BenchmarkResult {
  rating: BenchmarkRating;
  steps: BenchmarkStepResult[];
  passedSteps: number;
  maxVehicles: number;
  maxPedestrians: number;
  maxAgents: number;
  peakFps: number;
  finalFps: number;
  breakingStep: number | null;
  resolution: string;
  drawCalls: number;
  triangles: number;
}

const _look = new Vector3();

/**
 * Stepped PC stress benchmark on a fixed 16x16 city that ramps up traffic and
 * pedestrian counts step-by-step until average FPS drops below 29.
 */
export class BenchmarkRunner {
  static readonly WARMUP = 0.55;
  static readonly MEASURE = 2.0;
  static readonly EARLY_BAIL_MEASURE = 1.2;

  active = false;
  private stepIndex = 0;
  private stepElapsed = 0;
  private totalElapsed = 0;
  private frameTimesMs: number[] = [];
  private history: BenchmarkStepResult[] = [];

  start(): BenchmarkStepSpec {
    this.active = true;
    this.stepIndex = 0;
    this.stepElapsed = 0;
    this.totalElapsed = 0;
    this.frameTimesMs = [];
    this.history = [];
    return BENCHMARK_STEPS[0];
  }

  cancel(): void {
    this.active = false;
    this.stepIndex = 0;
    this.stepElapsed = 0;
    this.frameTimesMs = [];
    this.history = [];
  }

  step(
    dt: number,
    rawFrameMs: number,
    camera: PerspectiveCamera,
    city: City,
    actualVehicles: number,
    actualPedestrians: number,
    resolution: string,
    drawCalls: number,
    triangles: number,
  ): {
    progress: BenchmarkProgress;
    nextStep: BenchmarkStepSpec | null;
    result: BenchmarkResult | null;
  } {
    this.stepElapsed += dt;
    this.totalElapsed += dt;

    if (this.stepElapsed > BenchmarkRunner.WARMUP) {
      this.frameTimesMs.push(Math.max(0.1, rawFrameMs));
    }

    // Continuous deterministic architectural flythrough over downtown
    const e = city.layout.edge;
    const angle = this.totalElapsed * 0.14 - 0.55;
    const radius = e * (0.56 - 0.14 * Math.sin(this.totalElapsed * 0.22));
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    const ground = city.terrain.height(cx, cz);
    const altitude = 46 - 16 * Math.sin(this.totalElapsed * 0.25);
    camera.position.set(cx, ground + Math.max(16, altitude), cz);

    const lookAngle = angle + 0.55;
    const lx = Math.cos(lookAngle) * (e * 0.14);
    const lz = Math.sin(lookAngle) * (e * 0.14);
    _look.set(lx, city.terrain.height(lx, lz) + 16, lz);
    camera.lookAt(_look);

    const spec = BENCHMARK_STEPS[this.stepIndex];
    const stepTotal = BenchmarkRunner.WARMUP + BenchmarkRunner.MEASURE;
    const liveFps = rawFrameMs > 0.1 ? 1000 / rawFrameMs : 60;

    const progress: BenchmarkProgress = {
      step: spec.step,
      totalSteps: BENCHMARK_STEPS.length,
      vehicles: actualVehicles,
      pedestrians: actualPedestrians,
      stepElapsed: Math.min(this.stepElapsed, stepTotal),
      stepDuration: stepTotal,
      liveFps,
    };

    const measuredSec = Math.max(0, this.stepElapsed - BenchmarkRunner.WARMUP);
    const bailEarly = measuredSec >= BenchmarkRunner.EARLY_BAIL_MEASURE && this.currentAvgFps() < 12;

    if (this.stepElapsed < stepTotal && !bailEarly) {
      return { progress, nextStep: null, result: null };
    }

    const stepRes = this.finishCurrentStep(actualVehicles, actualPedestrians, drawCalls, triangles);
    this.history.push(stepRes);

    const isLast = this.stepIndex >= BENCHMARK_STEPS.length - 1;
    if (!stepRes.passed || isLast) {
      const result = this.buildFinalResult(resolution, drawCalls, triangles);
      this.active = false;
      return { progress, nextStep: null, result };
    }

    this.stepIndex += 1;
    this.stepElapsed = 0;
    this.frameTimesMs = [];
    return {
      progress,
      nextStep: BENCHMARK_STEPS[this.stepIndex],
      result: null,
    };
  }

  private currentAvgFps(): number {
    if (!this.frameTimesMs.length) return 60;
    let sum = 0;
    for (const ms of this.frameTimesMs) sum += ms;
    return 1000 / (sum / this.frameTimesMs.length);
  }

  private finishCurrentStep(
    vehicles: number,
    pedestrians: number,
    drawCalls: number,
    triangles: number,
  ): BenchmarkStepResult {
    const samples = this.frameTimesMs.length ? this.frameTimesMs : [16.67];
    let sum = 0;
    for (const ms of samples) sum += ms;
    const avgFrameMs = sum / samples.length;
    const avgFps = 1000 / avgFrameMs;

    const sortedDesc = [...samples].sort((a, b) => b - a);
    const top1 = Math.max(1, Math.ceil(sortedDesc.length * 0.01));
    let worst1 = 0;
    for (let i = 0; i < top1; i++) worst1 += sortedDesc[i];
    const low1Fps = 1000 / (worst1 / top1);

    const spec = BENCHMARK_STEPS[this.stepIndex];
    return {
      step: spec.step,
      vehicles,
      pedestrians,
      totalAgents: vehicles + pedestrians,
      avgFps,
      low1Fps,
      avgFrameMs,
      drawCalls,
      triangles,
      passed: avgFps >= STANDARD_BENCHMARK.fpsThreshold,
    };
  }

  private buildFinalResult(resolution: string, drawCalls: number, triangles: number): BenchmarkResult {
    const passed = this.history.filter((s) => s.passed);
    const passedSteps = passed.length;
    const lastPassing = passedSteps > 0 ? passed[passedSteps - 1] : null;
    const failed = this.history.find((s) => !s.passed) ?? null;

    let peakFps = 0;
    for (const s of this.history) {
      if (s.avgFps > peakFps) peakFps = s.avgFps;
    }
    const finalFps = this.history.length ? this.history[this.history.length - 1].avgFps : 0;

    return {
      rating: rateBenchmark(passedSteps),
      steps: [...this.history],
      passedSteps,
      maxVehicles: lastPassing ? lastPassing.vehicles : 0,
      maxPedestrians: lastPassing ? lastPassing.pedestrians : 0,
      maxAgents: lastPassing ? lastPassing.totalAgents : 0,
      peakFps,
      finalFps,
      breakingStep: failed ? failed.step : null,
      resolution,
      drawCalls,
      triangles,
    };
  }
}
