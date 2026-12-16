import { EMBEDDED_TEXTURES } from './textureData';

/**
 * Texturas de chão pixel art (David 16/12): quadrado de textura gira
 * 45 graus e achata a altura pela metade, virando losango isométrico;
 * estradas e rios são pintados com a textura em pattern contínuo,
 * sem peças de encaixe. Slots preparados: grama (recebida), grama
 * seca, terra batida, lama, lavoura em fileiras, asfalto e água de
 * rio — quando a textura chegar, entra em public/textures/<slot>.png
 * + EMBEDDED_TEXTURES e o bake passa a usá-la; sem ela, procedural.
 */
export type GroundTexture =
  | 'grama'
  | 'grama-seca'
  | 'terra-batida'
  | 'lama'
  | 'lavoura'
  | 'asfalto'
  | 'agua-rio';

const images = new Map<GroundTexture, HTMLImageElement>();
const patterns = new Map<string, CanvasPattern>();
const loadCallbacks: Array<() => void> = [];

export function whenGroundTexturesReady(cb: () => void) {
  loadCallbacks.push(cb);
}

function textureImage(name: GroundTexture): HTMLImageElement | null {
  const hit = images.get(name);
  if (hit) return hit.complete && hit.naturalWidth > 0 ? hit : null;
  const embedded = EMBEDDED_TEXTURES[name];
  if (!embedded) return null;
  const img = new Image();
  img.onload = () => { patterns.clear(); for (const cb of loadCallbacks) cb(); };
  img.src = embedded;
  images.set(name, img);
  return null; // primeiro bake pode ser procedural; rebake ao carregar
}

/** Pattern isométrico: textura girada 45° e achatada (altura/2). */
export function isoGroundPattern(
  ctx: CanvasRenderingContext2D,
  name: GroundTexture,
  tile = 256
): CanvasPattern | null {
  const key = `${name}:${tile}`;
  const hit = patterns.get(key);
  if (hit) return hit;
  const img = textureImage(name);
  if (!img) return null;
  const c = document.createElement('canvas');
  c.width = tile * 2;
  c.height = tile;
  const g = c.getContext('2d');
  if (!g) return null;
  // Losango 2:1: gira o quadrado 45° e achata a vertical pela metade.
  g.translate(tile, tile / 2);
  g.scale(1, 0.5);
  g.rotate(Math.PI / 4);
  const s = tile * Math.SQRT2;
  g.drawImage(img, -s / 2, -s / 2, s, s);
  const pattern = ctx.createPattern(c, 'repeat');
  if (pattern) patterns.set(key, pattern);
  return pattern;
}

export function hasGroundTexture(name: GroundTexture): boolean {
  return !!EMBEDDED_TEXTURES[name];
}
