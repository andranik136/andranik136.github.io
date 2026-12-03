import {
  BoxGeometry,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { CURB_HEIGHT } from '../config';
import { RNG } from '../core/rng';
import { patchCityMaterial } from './cityMaterials';
import { mergeColored } from './geometry';
import { TerrainField } from './terrain';

/** 0: Broadleaf Oak/Maple, 1: Conifer/Spruce, 2: Silver Birch, 3: Cherry Blossom/Ornamental, 4: Columnar Cypress */
export type TreeSpecies = 0 | 1 | 2 | 3 | 4;

export interface TreePlacement {
  x: number;
  z: number;
  scale: number;
  species: TreeSpecies;
  inPark: boolean;
}

interface SpeciesArchetype {
  trunkGeo: BufferGeometry;
  crownGeo: BufferGeometry;
  palette: string[];
}

const SPECIES_PALETTES: Record<TreeSpecies, string[]> = {
  // Broadleaf Oak / Maple (greens + autumn gold/amber/crimson)
  0: ['#2d6230', '#3d7634', '#4e8338', '#265331', '#38682b', '#c98c24', '#c55a24', '#ab3828', '#768730'],
  // Conifer / Pine & Blue Spruce
  1: ['#1d4530', '#25543b', '#1b3e2c', '#2d5b49', '#366256', '#244a2a'],
  // Silver Birch (spring greens + golden birch)
  2: ['#5a8d3c', '#6c9e43', '#487a35', '#76a448', '#dbb02e', '#e3bf3d', '#c89928'],
  // Flowering Cherry Blossom / Magnolia / Plum
  3: ['#e79cb5', '#da7f9f', '#f1bad0', '#ece5d9', '#7b334e', '#672a43'],
  // Columnar Cypress / Italian Poplar
  4: ['#224a2c', '#2b5835', '#1f4128', '#355e38'],
};

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler(0, 0, 0, 'YXZ');
const _p = new Vector3();
const _s = new Vector3();
const _c = new Color();

function buildBroadleafArchetype(): SpeciesArchetype {
  const trunkGeo = mergeColored([
    { geo: new CylinderGeometry(0.18, 0.30, 0.95, 7).translate(0, 0.475, 0), color: '#4c3627' },
    { geo: new CylinderGeometry(0.12, 0.18, 1.95, 7).translate(0, 1.85, 0), color: '#583f2d' },
    { geo: new CylinderGeometry(0.065, 0.11, 1.35, 6).rotateZ(0.58).translate(-0.42, 2.85, 0.12), color: '#583f2d' },
    { geo: new CylinderGeometry(0.065, 0.11, 1.35, 6).rotateZ(-0.54).translate(0.40, 2.90, -0.15), color: '#583f2d' },
    { geo: new CylinderGeometry(0.06, 0.095, 1.25, 6).rotateX(0.52).translate(0.06, 2.95, 0.36), color: '#583f2d' },
    { geo: new CylinderGeometry(0.055, 0.09, 1.20, 6).rotateX(-0.50).translate(-0.08, 2.88, -0.34), color: '#583f2d' },
  ]);
  const crownGeo = mergeColored([
    { geo: new IcosahedronGeometry(1.36, 1).scale(1.12, 0.94, 1.08).translate(0, 4.55, 0), color: '#ffffff' },
    { geo: new IcosahedronGeometry(1.02, 1).translate(-0.92, 3.78, 0.24), color: '#d4dfd0' },
    { geo: new IcosahedronGeometry(0.98, 1).translate(0.88, 3.85, -0.28), color: '#dde7d8' },
    { geo: new IcosahedronGeometry(0.94, 1).translate(0.18, 3.74, 0.85), color: '#cedac9' },
    { geo: new IcosahedronGeometry(0.92, 1).translate(-0.22, 3.88, -0.82), color: '#e1ebd9' },
    { geo: new IcosahedronGeometry(0.84, 1).translate(-0.56, 4.78, -0.45), color: '#f3f7ef' },
    { geo: new IcosahedronGeometry(0.82, 1).translate(0.62, 4.72, 0.48), color: '#eef4e9' },
    { geo: new IcosahedronGeometry(0.74, 1).translate(0.05, 5.45, -0.05), color: '#ffffff' },
    { geo: new IcosahedronGeometry(0.76, 1).translate(-0.70, 3.45, -0.62), color: '#c3cfbe' },
  ]);
  return { trunkGeo, crownGeo, palette: SPECIES_PALETTES[0] };
}

function buildConiferArchetype(): SpeciesArchetype {
  const trunkGeo = mergeColored([
    { geo: new CylinderGeometry(0.16, 0.27, 0.75, 7).translate(0, 0.375, 0), color: '#472e20' },
    { geo: new CylinderGeometry(0.06, 0.16, 4.4, 7).translate(0, 2.75, 0), color: '#563928' },
  ]);
  const crownGeo = mergeColored([
    { geo: new ConeGeometry(1.52, 1.75, 8).translate(0.04, 2.35, -0.03), color: '#c6d4c8' },
    { geo: new ConeGeometry(1.32, 1.70, 8).rotateY(0.35).translate(-0.04, 3.25, 0.04), color: '#d6e2d7' },
    { geo: new ConeGeometry(1.08, 1.65, 7).rotateY(0.7).translate(0.03, 4.15, 0.02), color: '#e3ede3' },
    { geo: new ConeGeometry(0.82, 1.55, 7).rotateY(0.2).translate(-0.02, 5.02, -0.03), color: '#f2f7f2' },
    { geo: new ConeGeometry(0.52, 1.40, 7).translate(0, 5.88, 0), color: '#ffffff' },
  ]);
  return { trunkGeo, crownGeo, palette: SPECIES_PALETTES[1] };
}

function buildBirchArchetype(): SpeciesArchetype {
  const trunkGeo = mergeColored([
    { geo: new CylinderGeometry(0.09, 0.14, 1.6, 6).rotateZ(0.09).translate(-0.12, 0.80, 0.04), color: '#dad5cb' },
    { geo: new CylinderGeometry(0.055, 0.09, 2.5, 6).rotateZ(0.14).translate(-0.34, 2.65, 0.09), color: '#e2ddd3' },
    { geo: new CylinderGeometry(0.075, 0.11, 2.2, 6).rotateZ(-0.13).translate(0.16, 1.15, -0.06), color: '#d6d0c5' },
    { geo: new CylinderGeometry(0.045, 0.075, 2.1, 6).rotateZ(-0.18).translate(0.42, 2.95, -0.14), color: '#e2ddd3' },
    { geo: new CylinderGeometry(0.05, 0.08, 2.0, 6).rotateX(0.14).translate(0.02, 2.35, 0.22), color: '#dcd7cd' },
    // Dark characteristic birch bark knots & collars
    { geo: new CylinderGeometry(0.115, 0.12, 0.12, 6).translate(-0.10, 0.65, 0.03), color: '#353330' },
    { geo: new CylinderGeometry(0.085, 0.09, 0.10, 6).translate(-0.24, 1.85, 0.07), color: '#353330' },
    { geo: new CylinderGeometry(0.085, 0.09, 0.10, 6).translate(0.24, 1.75, -0.09), color: '#353330' },
  ]);
  const crownGeo = mergeColored([
    { geo: new IcosahedronGeometry(0.86, 1).scale(0.95, 1.28, 0.95).translate(-0.36, 4.15, 0.12), color: '#f3f7ef' },
    { geo: new IcosahedronGeometry(0.82, 1).scale(0.95, 1.24, 0.95).translate(0.48, 4.35, -0.16), color: '#ffffff' },
    { geo: new IcosahedronGeometry(0.76, 1).scale(0.95, 1.20, 0.95).translate(0.06, 3.65, 0.42), color: '#dde7d5' },
    { geo: new IcosahedronGeometry(0.72, 1).translate(-0.12, 5.15, -0.08), color: '#ffffff' },
    { geo: new IcosahedronGeometry(0.68, 1).translate(-0.68, 3.45, -0.22), color: '#d4decb' },
    { geo: new IcosahedronGeometry(0.66, 1).translate(0.62, 3.55, 0.24), color: '#e0ead8' },
    { geo: new IcosahedronGeometry(0.62, 1).translate(0.10, 4.95, 0.34), color: '#f5f8f0' },
  ]);
  return { trunkGeo, crownGeo, palette: SPECIES_PALETTES[2] };
}

function buildBlossomArchetype(): SpeciesArchetype {
  const trunkGeo = mergeColored([
    { geo: new CylinderGeometry(0.14, 0.24, 0.95, 7).rotateZ(0.06).translate(0, 0.47, 0), color: '#3c2a23' },
    { geo: new CylinderGeometry(0.095, 0.14, 1.15, 6).rotateZ(-0.12).translate(0.08, 1.40, 0), color: '#453129' },
    { geo: new CylinderGeometry(0.055, 0.09, 1.35, 6).rotateZ(0.68).translate(-0.46, 2.15, 0.15), color: '#453129' },
    { geo: new CylinderGeometry(0.055, 0.09, 1.30, 6).rotateZ(-0.62).translate(0.50, 2.22, -0.12), color: '#453129' },
    { geo: new CylinderGeometry(0.05, 0.08, 1.25, 6).rotateX(0.60).translate(0.06, 2.20, 0.44), color: '#453129' },
  ]);
  const crownGeo = mergeColored([
    { geo: new IcosahedronGeometry(1.18, 1).scale(1.22, 0.78, 1.18).translate(0, 3.42, 0), color: '#ffffff' },
    { geo: new IcosahedronGeometry(0.95, 1).scale(1.15, 0.76, 1.10).translate(-0.92, 2.95, 0.25), color: '#efe6eb' },
    { geo: new IcosahedronGeometry(0.92, 1).scale(1.15, 0.76, 1.10).translate(0.92, 3.02, -0.22), color: '#f6eef2' },
    { geo: new IcosahedronGeometry(0.88, 1).scale(1.12, 0.74, 1.12).translate(0.14, 2.90, 0.88), color: '#eadfe5' },
    { geo: new IcosahedronGeometry(0.86, 1).scale(1.12, 0.74, 1.12).translate(-0.18, 2.96, -0.82), color: '#f5ecf0' },
    { geo: new IcosahedronGeometry(0.76, 1).scale(1.1, 0.72, 1.1).translate(-0.55, 3.72, -0.35), color: '#ffffff' },
    { geo: new IcosahedronGeometry(0.74, 1).scale(1.1, 0.72, 1.1).translate(0.55, 3.68, 0.35), color: '#faf6f8' },
    { geo: new IcosahedronGeometry(0.65, 1).scale(1.1, 0.75, 1.1).translate(0, 4.02, 0), color: '#ffffff' },
  ]);
  return { trunkGeo, crownGeo, palette: SPECIES_PALETTES[3] };
}

function buildCypressArchetype(): SpeciesArchetype {
  const trunkGeo = mergeColored([
    { geo: new CylinderGeometry(0.11, 0.18, 1.35, 7).translate(0, 0.675, 0), color: '#3b2c22' },
    { geo: new CylinderGeometry(0.06, 0.11, 2.6, 6).translate(0, 2.35, 0), color: '#47362a' },
  ]);
  const crownGeo = mergeColored([
    { geo: new IcosahedronGeometry(0.74, 1).scale(0.86, 1.65, 0.86).translate(0, 2.45, 0), color: '#c7d3c5' },
    { geo: new IcosahedronGeometry(0.68, 1).scale(0.84, 1.75, 0.84).translate(0.03, 3.65, -0.02), color: '#d8e3d6' },
    { geo: new IcosahedronGeometry(0.56, 1).scale(0.82, 1.80, 0.82).translate(-0.02, 4.78, 0.02), color: '#eaefe8' },
    { geo: new ConeGeometry(0.46, 1.75, 7).translate(0, 5.95, 0), color: '#ffffff' },
  ]);
  return { trunkGeo, crownGeo, palette: SPECIES_PALETTES[4] };
}

/**
 * Generates instanced multi-species urban & park trees (Oak/Maple, Conifer/Spruce,
 * Silver Birch, Cherry Blossom/Ornamental, Columnar Cypress) plus sidewalk pit grates.
 */
export function buildTrees(
  placements: TreePlacement[],
  terrain: TerrainField,
  rng: RNG,
): { meshes: InstancedMesh[]; count: number } {
  const archetypes: SpeciesArchetype[] = [
    buildBroadleafArchetype(),
    buildConiferArchetype(),
    buildBirchArchetype(),
    buildBlossomArchetype(),
    buildCypressArchetype(),
  ];

  const bySpecies: TreePlacement[][] = [[], [], [], [], []];
  const sidewalkTrees: TreePlacement[] = [];
  for (const t of placements) {
    bySpecies[t.species].push(t);
    if (!t.inPark) sidewalkTrees.push(t);
  }

  const trunkMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), { key: 'prop-trunk' });
  const crownMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.84, flatShading: true }), {
    key: 'prop-crown',
  });

  const meshes: InstancedMesh[] = [];

  archetypes.forEach((arch, spIdx) => {
    const list = bySpecies[spIdx];
    if (list.length === 0) {
      arch.trunkGeo.dispose();
      arch.crownGeo.dispose();
      return;
    }

    const trunks = new InstancedMesh(arch.trunkGeo, trunkMat, list.length);
    const crowns = new InstancedMesh(arch.crownGeo, crownMat, list.length);
    trunks.count = crowns.count = list.length;

    list.forEach((t, i) => {
      const yaw = rng.range(0, Math.PI * 2);
      const tiltX = rng.range(-0.045, 0.045);
      const tiltZ = rng.range(-0.045, 0.045);
      _e.set(tiltX, yaw, tiltZ, 'YXZ');
      _q.setFromEuler(_e);

      const y = terrain.height(t.x, t.z) + CURB_HEIGHT + (t.inPark ? 0.03 : 0);
      const sx = t.scale * rng.range(0.88, 1.14);
      const sy = t.scale * rng.range(0.90, 1.24);
      const sz = t.scale * rng.range(0.88, 1.14);
      _p.set(t.x, y, t.z);
      _m.compose(_p, _q, _s.set(sx, sy, sz));
      trunks.setMatrixAt(i, _m);
      crowns.setMatrixAt(i, _m);

      const baseHex = rng.pick(arch.palette);
      _c.set(baseHex).offsetHSL(rng.range(-0.025, 0.025), rng.range(-0.04, 0.04), rng.range(-0.045, 0.045));
      crowns.setColorAt(i, _c);
    });

    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    trunks.castShadow = crowns.castShadow = true;
    crowns.receiveShadow = true;
    trunks.computeBoundingSphere();
    crowns.computeBoundingSphere();
    meshes.push(trunks, crowns);
  });

  // Iron sidewalk tree-pit grates only under sidewalk trees (parks sit cleanly on turf)
  if (sidewalkTrees.length > 0) {
    const grateGeo = mergeColored([
      { geo: new BoxGeometry(1.18, 0.045, 1.18).translate(0, 0.022, 0), color: '#24282e' },
      { geo: new BoxGeometry(0.68, 0.055, 0.68).translate(0, 0.027, 0), color: '#1b1d21' },
    ]);
    const grateMat = patchCityMaterial(new MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.45 }), {
      key: 'prop-grate',
    });
    const grates = new InstancedMesh(grateGeo, grateMat, sidewalkTrees.length);
    grates.count = sidewalkTrees.length;
    sidewalkTrees.forEach((t, i) => {
      const y = terrain.height(t.x, t.z) + CURB_HEIGHT;
      _p.set(t.x, y, t.z);
      _m.compose(_p, _q.identity(), _s.set(1, 1, 1));
      grates.setMatrixAt(i, _m);
    });
    grates.receiveShadow = true;
    grates.computeBoundingSphere();
    meshes.push(grates);
  }

  return { meshes, count: placements.length };
}
