import { Color } from 'three';
import { RNG } from '../core/rng';
import { CityLayout } from '../generator/layout';
import { SignalProps } from '../generator/streets';

export interface RoadNode {
  id: number;
  i: number;
  j: number;
  x: number;
  z: number;
  neighbors: number[];
}

/** Intersection graph of the street grid. */
export class RoadGraph {
  readonly nodes: RoadNode[] = [];
  readonly n1: number;

  constructor(layout: CityLayout) {
    const n1 = layout.n + 1;
    this.n1 = n1;
    for (let j = 0; j < n1; j++) {
      for (let i = 0; i < n1; i++) {
        const neighbors: number[] = [];
        if (i > 0) neighbors.push(j * n1 + i - 1);
        if (i < n1 - 1) neighbors.push(j * n1 + i + 1);
        if (j > 0) neighbors.push((j - 1) * n1 + i);
        if (j < n1 - 1) neighbors.push((j + 1) * n1 + i);
        this.nodes.push({ id: j * n1 + i, i, j, x: layout.lines[i], z: layout.lines[j], neighbors });
      }
    }
  }
}

export type SignalColor = 'green' | 'yellow' | 'red';

/** Fixed-time traffic signals with a per-junction phase offset. */
export class SignalSystem {
  static readonly CYCLE = 26;
  private readonly offsets: Float32Array;
  private visualTimer = 0;
  private readonly green = new Color(0.1, 1.0, 0.35);
  private readonly yellow = new Color(1.0, 0.6, 0.05);
  private readonly red = new Color(1.0, 0.06, 0.04);

  constructor(private readonly graph: RoadGraph, rng: RNG) {
    this.offsets = new Float32Array(graph.nodes.length);
    for (let k = 0; k < this.offsets.length; k++) this.offsets[k] = rng.range(0, SignalSystem.CYCLE);
  }

  state(node: number, axis: 'x' | 'z', time: number): SignalColor {
    if (this.graph.nodes[node].neighbors.length < 3) return 'green';
    const ph = (time + this.offsets[node]) % SignalSystem.CYCLE;
    if (axis === 'z') return ph < 10.5 ? 'green' : ph < 13 ? 'yellow' : 'red';
    return ph >= 13 && ph < 23.5 ? 'green' : ph >= 23.5 ? 'yellow' : 'red';
  }

  updateVisuals(props: SignalProps, time: number, dt: number): void {
    this.visualTimer -= dt;
    if (this.visualTimer > 0) return;
    this.visualTimer = 0.2;
    const { heads, entries } = props;
    for (let k = 0; k < entries.length; k++) {
      const s = this.state(entries[k].node, entries[k].axis, time);
      heads.setColorAt(k, s === 'green' ? this.green : s === 'yellow' ? this.yellow : this.red);
    }
    if (heads.instanceColor) heads.instanceColor.needsUpdate = true;
  }
}
