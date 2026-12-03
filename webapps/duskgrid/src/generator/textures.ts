import { RepeatWrapping, SRGBColorSpace, Texture, TextureLoader } from 'three';
import asphaltUrl from '../assets/textures/asphalt.jpg';
import sidewalkUrl from '../assets/textures/sidewalk.jpg';
import brickUrl from '../assets/textures/building-brick.jpg';
import concreteUrl from '../assets/textures/building-concrete.jpg';
import claddingUrl from '../assets/textures/building-cladding.jpg';
import { cityUniforms } from './cityMaterials';

let loadPromise: Promise<void> | null = null;

function configureTile(tex: Texture): Texture {
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Asynchronously loads the seamless architectural & street PBR albedo textures
 * and binds them into the shared `cityUniforms` TSL texture nodes.
 */
export function loadCityTextures(): Promise<void> {
  if (loadPromise) return loadPromise;

  const loader = new TextureLoader();
  const entries: { url: string; assign: (tex: Texture) => void }[] = [
    { url: asphaltUrl, assign: (t) => (cityUniforms.uAsphaltTex.value = t) },
    { url: sidewalkUrl, assign: (t) => (cityUniforms.uSidewalkTex.value = t) },
    { url: brickUrl, assign: (t) => (cityUniforms.uBrickTex.value = t) },
    { url: concreteUrl, assign: (t) => (cityUniforms.uConcreteTex.value = t) },
    { url: claddingUrl, assign: (t) => (cityUniforms.uCladdingTex.value = t) },
  ];

  loadPromise = Promise.all(
    entries.map(async ({ url, assign }) => {
      try {
        const tex = await loader.loadAsync(url);
        assign(configureTile(tex));
      } catch (err) {
        console.warn(`Failed to load city texture (${url}):`, err);
      }
    }),
  ).then(() => undefined);

  return loadPromise;
}
