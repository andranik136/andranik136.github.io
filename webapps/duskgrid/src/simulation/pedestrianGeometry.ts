import { BoxGeometry, BufferGeometry, ConeGeometry, CylinderGeometry, SphereGeometry, TorusGeometry } from 'three';
import { mergeColored } from '../generator/geometry';

/*
 * Canonical standing pedestrian coordinate space:
 *   +Z forward, +Y up, feet at y = 0, hips at y = 0.78, shoulders at y = 1.37,
 *   head center at y = 1.59, crown at y ~ 1.72.
 *   Character right side is -X, character left side is +X.
 *
 * Limbs are authored around their joint pivot at (0, 0, 0) extending downward
 * along -Y so per-frame stride rotation is a simple local X rotation.
 */

const SHOE = '#232429';
const TRIM_DARK = '#2a2c33';
const TRIM_LIGHT = '#d6d4ce';
const HAND_NEUTRAL = '#b89f8d';
const STRAP_DARK = '#34363d';

/* ----------------------------------------------------------- torso outfits */

/** 0: Long tailored trench / overcoat with belt and collar lapels. */
export function createTrenchTorsoGeo(): BufferGeometry {
  return mergeColored([
    // Upper chest & shoulders
    { geo: new CylinderGeometry(0.18, 0.16, 0.44, 8).scale(1.22, 1, 0.72).translate(0, 1.18, 0), color: '#ffffff' },
    // Flared lower coat skirt (y = 0.56..0.98)
    { geo: new CylinderGeometry(0.155, 0.215, 0.44, 8).scale(1.18, 1, 0.76).translate(0, 0.78, 0), color: '#ffffff' },
    // Waist belt
    { geo: new CylinderGeometry(0.162, 0.165, 0.055, 8).scale(1.2, 1, 0.75).translate(0, 0.98, 0), color: TRIM_DARK },
    // Collar / lapels
    { geo: new BoxGeometry(0.18, 0.08, 0.19).translate(0, 1.40, 0.01), color: TRIM_LIGHT },
  ]);
}

/** 1: Waist-length street jacket with layered inner shirt hem and collar. */
export function createJacketTorsoGeo(): BufferGeometry {
  return mergeColored([
    // Main jacket torso
    { geo: new CylinderGeometry(0.185, 0.16, 0.54, 8).scale(1.22, 1, 0.74).translate(0, 1.12, 0), color: '#ffffff' },
    // Layered shirt hem peaking below jacket
    { geo: new CylinderGeometry(0.155, 0.16, 0.12, 8).scale(1.16, 1, 0.72).translate(0, 0.81, 0), color: TRIM_LIGHT },
    // Raised collar / hood ridge
    { geo: new CylinderGeometry(0.11, 0.13, 0.09, 8).translate(0, 1.41, -0.02), color: TRIM_DARK },
    // Front zipper / placket accent
    { geo: new BoxGeometry(0.035, 0.52, 0.03).translate(0, 1.12, 0.125), color: TRIM_DARK },
  ]);
}

/** 2: Quilted puffer parka with 3 horizontal baffles and snug high collar. */
export function createPufferTorsoGeo(): BufferGeometry {
  return mergeColored([
    { geo: new CylinderGeometry(0.20, 0.19, 0.21, 8).scale(1.24, 1, 0.80).translate(0, 1.27, 0), color: '#ffffff' },
    { geo: new CylinderGeometry(0.195, 0.185, 0.21, 8).scale(1.22, 1, 0.78).translate(0, 1.08, 0), color: '#ffffff' },
    { geo: new CylinderGeometry(0.19, 0.185, 0.21, 8).scale(1.20, 1, 0.77).translate(0, 0.89, 0), color: '#ffffff' },
    // High insulated collar
    { geo: new CylinderGeometry(0.115, 0.135, 0.10, 8).translate(0, 1.41, 0), color: TRIM_DARK },
  ]);
}

/** 3: Structured blazer & long tailored coat / skirt silhouette. */
export function createBlazerCoatGeo(): BufferGeometry {
  return mergeColored([
    // Structured upper torso
    { geo: new CylinderGeometry(0.175, 0.145, 0.42, 8).scale(1.20, 1, 0.70).translate(0, 1.19, 0), color: '#ffffff' },
    // Inner V-shirt front
    { geo: new BoxGeometry(0.09, 0.24, 0.03).translate(0, 1.25, 0.115), color: TRIM_LIGHT },
    // Tailored lower hem (y = 0.62..1.00)
    { geo: new CylinderGeometry(0.145, 0.195, 0.40, 8).scale(1.16, 1, 0.74).translate(0, 0.81, 0), color: '#ffffff' },
  ]);
}

/* ------------------------------------------------------- articulated limbs */

/** Tapered trouser leg + shoe + sole, pivoted at hip (0, 0, 0), bottom at y = -0.78. */
export function createLegGeo(): BufferGeometry {
  return mergeColored([
    { geo: new CylinderGeometry(0.082, 0.062, 0.69, 7).translate(0, -0.345, 0), color: '#ffffff' },
    { geo: new BoxGeometry(0.112, 0.065, 0.215).translate(0, -0.722, 0.042), color: SHOE },
    { geo: new BoxGeometry(0.118, 0.025, 0.225).translate(0, -0.767, 0.042), color: '#d4d0c8' },
  ]);
}

/** Rounded shoulder cap + tapered sleeve + cuff + hand, pivoted at shoulder (0, 0, 0), hand at y = -0.53. */
export function createArmGeo(): BufferGeometry {
  return mergeColored([
    { geo: new SphereGeometry(0.064, 6, 5), color: '#ffffff' },
    { geo: new CylinderGeometry(0.064, 0.048, 0.47, 6).translate(0, -0.235, 0), color: '#ffffff' },
    { geo: new CylinderGeometry(0.050, 0.048, 0.04, 6).translate(0, -0.48, 0), color: TRIM_LIGHT },
    { geo: new SphereGeometry(0.046, 5, 4).translate(0, -0.53, 0), color: HAND_NEUTRAL },
  ]);
}

/* -------------------------------------------------------------------- head */

/** Neck + slightly ovoid head in #ffffff for per-instance skin tone tinting. */
export function createHeadGeo(): BufferGeometry {
  return mergeColored([
    { geo: new CylinderGeometry(0.055, 0.065, 0.12, 7).translate(0, 1.46, 0), color: '#ffffff' },
    { geo: new SphereGeometry(0.122, 8, 7).scale(0.94, 1.12, 1.02).translate(0, 1.59, 0.01), color: '#ffffff' },
  ]);
}

/* --------------------------------------------------------- hair & headwear */

/** 0: Short cropped hair cap leaving the face (+Z) clear. */
export function createShortHairGeo(): BufferGeometry {
  return mergeColored([
    { geo: new SphereGeometry(0.126, 8, 6).scale(0.97, 0.92, 1.02).translate(0, 1.635, -0.025), color: '#ffffff' },
  ]);
}

/** 1: Longer flowing back hair / shoulder-length bob. */
export function createLongHairGeo(): BufferGeometry {
  return mergeColored([
    { geo: new SphereGeometry(0.132, 8, 6).scale(1.02, 0.98, 1.06).translate(0, 1.63, -0.025), color: '#ffffff' },
    { geo: new CylinderGeometry(0.125, 0.145, 0.24, 7).scale(1.02, 1, 0.65).translate(0, 1.48, -0.065), color: '#ffffff' },
  ]);
}

/** 2: Knit beanie with folded cuff rim. */
export function createBeanieGeo(): BufferGeometry {
  return mergeColored([
    { geo: new SphereGeometry(0.132, 8, 6, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(0.98, 1.12, 1.02).translate(0, 1.64, -0.005), color: '#ffffff' },
    { geo: new CylinderGeometry(0.135, 0.135, 0.065, 8).scale(0.99, 1, 1.03).translate(0, 1.655, -0.005), color: '#ffffff' },
  ]);
}

/** 3: Classic dusk brimmed hat / fedora. */
export function createBrimmedHatGeo(): BufferGeometry {
  return mergeColored([
    { geo: new CylinderGeometry(0.102, 0.122, 0.11, 8).translate(0, 1.72, 0), color: '#ffffff' },
    { geo: new CylinderGeometry(0.22, 0.22, 0.022, 10).translate(0, 1.665, 0.01), color: '#ffffff' },
  ]);
}

/* ------------------------------------------------------------- accessories */

/** Commuter backpack mounted behind the torso. */
export function createBackpackGeo(): BufferGeometry {
  return mergeColored([
    { geo: new BoxGeometry(0.27, 0.36, 0.14).translate(0, 1.14, -0.175), color: '#ffffff' },
    { geo: new BoxGeometry(0.22, 0.15, 0.05).translate(0, 1.04, -0.255), color: STRAP_DARK },
    { geo: new BoxGeometry(0.05, 0.32, 0.03).translate(-0.11, 1.16, 0.115), color: STRAP_DARK },
    { geo: new BoxGeometry(0.05, 0.32, 0.03).translate(0.11, 1.16, 0.115), color: STRAP_DARK },
  ]);
}

/** Briefcase / tote pivoted at the hand grip (0, 0, 0). */
export function createBriefcaseGeo(): BufferGeometry {
  return mergeColored([
    { geo: new BoxGeometry(0.09, 0.26, 0.36).translate(0, -0.17, 0.01), color: '#ffffff' },
    { geo: new BoxGeometry(0.03, 0.06, 0.12).translate(0, -0.02, 0.01), color: STRAP_DARK },
  ]);
}

/** Cozy wrapped scarf around neck with a short draped chest tail. */
export function createScarfGeo(): BufferGeometry {
  return mergeColored([
    { geo: new TorusGeometry(0.105, 0.038, 6, 10).rotateX(Math.PI / 2).translate(0, 1.41, 0.01), color: '#ffffff' },
    { geo: new BoxGeometry(0.08, 0.22, 0.035).translate(0.03, 1.28, 0.135), color: '#ffffff' },
  ]);
}

/** Rain umbrella pivoted at hand grip (0, 0, 0), shaft extending along +Y. */
export function createUmbrellaGeo(): BufferGeometry {
  return mergeColored([
    // J-handle & slender shaft
    { geo: new CylinderGeometry(0.014, 0.016, 0.94, 5).translate(0, 0.45, 0), color: '#1b1d22' },
    { geo: new BoxGeometry(0.028, 0.08, 0.05).translate(0, -0.03, -0.015), color: '#3b2c22' },
    // 8-sided umbrella canopy (open-ended cone, rendered DoubleSide)
    { geo: new ConeGeometry(0.56, 0.22, 8, 1, true).translate(0, 0.87, 0), color: '#ffffff' },
    // Metal finial tip
    { geo: new CylinderGeometry(0.005, 0.015, 0.07, 5).translate(0, 1.00, 0), color: '#22242a' },
  ]);
}
