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
  private readonly redOn = new Color(1.0, 0.07, 0.04);
  private readonly yellowOn = new Color(1.0, 0.78, 0.04);
  private readonly greenOn = new Color(0.06, 1.0, 0.42);
  private readonly redOff = new Color(0.07, 0.015, 0.012);
  private readonly yellowOff = new Color(0.07, 0.052, 0.008);
  private readonly greenOff = new Color(0.012, 0.055, 0.025);

  constructor(private readonly graph: RoadGraph, rng: RNG) {
    this.offsets = new Float32Array(graph.nodes.length);
    for (let k = 0; k < this.offsets.length; k++) this.offsets[k] = rng.range(0, SignalSystem.CYCLE);
  }

  state(node: number, axis: 'x' | 'z', time: number): SignalColor {
    if (this.graph.nodes[node].neighbors.length < 3) return 'green';
    const ph = (time + this.offsets[node]) % SignalSystem.CYCLE;
    // 9.2s green, 3.2s yellow, 0.6s all-red clearance per direction
    if (axis === 'z') return ph < 9.2 ? 'green' : ph < 12.4 ? 'yellow' : 'red';
    return ph >= 13.0 && ph < 22.2 ? 'green' : ph >= 22.2 && ph < 25.4 ? 'yellow' : 'red';
  }

  updateVisuals(props: SignalProps, time: number, dt: number): void {
    this.visualTimer -= dt;
    if (this.visualTimer > 0) return;
    this.visualTimer = 0.1;
    const { redHeads, yellowHeads, greenHeads, entries } = props;
    for (let k = 0; k < entries.length; k++) {
      const s = this.state(entries[k].node, entries[k].axis, time);
      redHeads.setColorAt(k, s === 'red' ? this.redOn : this.redOff);
      yellowHeads.setColorAt(k, s === 'yellow' ? this.yellowOn : this.yellowOff);
      greenHeads.setColorAt(k, s === 'green' ? this.greenOn : this.greenOff);
    }
    if (redHeads.instanceColor) redHeads.instanceColor.needsUpdate = true;
    if (yellowHeads.instanceColor) yellowHeads.instanceColor.needsUpdate = true;
    if (greenHeads.instanceColor) greenHeads.instanceColor.needsUpdate = true;
  }
}
