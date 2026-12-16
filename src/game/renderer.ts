import { BUILDING_SPECS } from './buildings';
import { FOG_CELL, FOG_COLS, FOG_ROWS, RTSGameEngine } from './engine';
import { FACTIONS } from './factions';
import {
  BRIDGES,
  getRiverCenterX,
  isOnRoad,
  isPointInRiver,
  MAIN_ROADS,
  RIVER_WIDTH,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from './mapGen';
import {
  Building,
  Civilian,
  FpvDrone,
  PlacementState,
  Projectile,
  Soldier,
  Squad,
  TrenchDrawPreview,
  TrenchSegment,
  UrbanBuilding,
  Vehicle,
} from './types';

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface DragBox {
  active: boolean;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

// Round F (volumetric pass): one sun for the whole map. Late-afternoon light
// comes from the NW, so every cast shadow falls to the SE, elongated by
// SHADOW_DX/DY per unit of object height. Terrain hillshade, road/river
// banks, building/vehicle/prop/tree shadows all share this direction.
const TERRAIN_SCALE = 0.8;
const SHADOW_DX = 0.74;
const SHADOW_DY = 0.96;

export class RTSRenderer {
  private terrainCanvas: HTMLCanvasElement;
  private fogCanvas: HTMLCanvasElement;
  private fogCtx: CanvasRenderingContext2D;
  private fogImageData: ImageData;
  private fogBufA: Uint8Array;
  private fogBufB: Uint8Array;
  private vignetteCanvas: HTMLCanvasElement | null = null;
  private vignetteW = 0;
  private vignetteH = 0;
  // Trench strips are static between progress buckets: pre-render each segment
  // once per 5% bucket instead of re-stroking mounds/bags/boards every frame.
  private trenchSpriteCache = new Map<number, { bucket: number; canvas: HTMLCanvasElement }>();
  // Round D: static urban-building bodies (facades/roof/wear) and crater
  // sprites are painted once and blitted; only garrison figures, smoke and
  // the occupation badge stay dynamic per frame.
  private urbanSpriteCache = new Map<string, HTMLCanvasElement>();
  private craterSpriteCache = new Map<string, HTMLCanvasElement>();
  // Round F: trees/palms are static props with layered canopies and long SE
  // shadows; paint each variant once (2x supersampled) and blit per frame.
  private treeSpriteCache = new Map<string, HTMLCanvasElement>();
  private houseFenceIds = new Set<number>();

  /** Deterministic 0..1 hash so painted wear never flickers between frames. */
  private hash01(seed: number): number {
    let n = Math.imul(seed | 0, 374761393) ^ 0x5bf03635;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }

  /** Irregular closed blob path (mud, brush, canopy, crater rim): no circles. */
  private blobPath(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    seed: number,
    wobble = 0.34
  ) {
    const pts = 9;
    ctx.beginPath();
    for (let i = 0; i < pts; i++) {
      const a = (i / pts) * Math.PI * 2;
      const r = 1 - wobble * 0.5 + this.hash01(seed + i * 17) * wobble;
      const x = cx + Math.cos(a) * rx * r;
      const y = cy + Math.sin(a) * ry * r;
      if (i === 0) ctx.moveTo(x, y);
      else {
        const pa = ((i - 0.5) / pts) * Math.PI * 2;
        ctx.quadraticCurveTo(
          cx + Math.cos(pa) * rx * (r + 0.08),
          cy + Math.sin(pa) * ry * (r + 0.08),
          x,
          y
        );
      }
    }
    ctx.closePath();
  }

  /** Extruded cast shadow of an axis-aligned rect, stepped for a soft edge.
   *  `angle` is the object's own rotation: the shadow offset is rotated into
   *  local space so it always falls SE in world space, whatever the heading
   *  (previously vehicle/prop shadows rotated with the object). */
  private castShadowRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    height: number,
    angle = 0,
    alpha = 0.34
  ) {
    const wx = height * SHADOW_DX;
    const wy = height * SHADOW_DY;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const ox = wx * cos - wy * sin;
    const oy = wx * sin + wy * cos;
    const steps = 4;
    ctx.fillStyle = `rgba(12, 11, 8, ${alpha / steps})`;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      ctx.fillRect(x + ox * t, y + oy * t, w, h);
    }
  }

  /** Same extrusion for an irregular blob silhouette (canopies, turrets). */
  private castShadowBlob(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    height: number,
    seed: number,
    alpha = 0.3,
    angle = 0
  ) {
    const wx = height * SHADOW_DX;
    const wy = height * SHADOW_DY;
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const ox = wx * cos - wy * sin;
    const oy = wx * sin + wy * cos;
    const steps = 4;
    ctx.fillStyle = `rgba(12, 11, 8, ${alpha / steps})`;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.blobPath(
        ctx,
        cx + ox * t,
        cy + oy * t,
        rx * (1 - t * 0.12),
        ry * (1 - t * 0.12),
        seed,
        0.3
      );
      ctx.fill();
    }
  }

  constructor(engine: RTSGameEngine) {
    this.terrainCanvas = document.createElement('canvas');
    this.terrainCanvas.width = Math.round(WORLD_WIDTH * TERRAIN_SCALE);
    this.terrainCanvas.height = Math.round(WORLD_HEIGHT * TERRAIN_SCALE);
    for (const p of engine.props) {
      if (p.kind !== 'fence') continue;
      const nearHouse = engine.urbanBuildings.some(
        (ub) => Math.abs(p.x - ub.x) < ub.width * 0.5 + 24 && Math.abs(p.y - ub.y) < ub.height * 0.5 + 24
      );
      if (nearHouse) this.houseFenceIds.add(p.id);
    }
    this.bakeTerrain(engine);

    this.fogCanvas = document.createElement('canvas');
    this.fogCanvas.width = FOG_COLS;
    this.fogCanvas.height = FOG_ROWS;
    const fCtx = this.fogCanvas.getContext('2d');
    if (!fCtx) throw new Error('Could not initialize fog 2D context');
    this.fogCtx = fCtx;
    this.fogImageData = this.fogCtx.createImageData(FOG_COLS, FOG_ROWS);
    this.fogBufA = new Uint8Array(FOG_COLS * FOG_ROWS);
    this.fogBufB = new Uint8Array(FOG_COLS * FOG_ROWS);
  }

  private bakeTerrain(engine: RTSGameEngine) {
    const ctx = this.terrainCanvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(TERRAIN_SCALE, TERRAIN_SCALE);

    // Desaturated Warfare 1917/1944 olive-earth base
    const bgGrad = ctx.createLinearGradient(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    bgGrad.addColorStop(0, '#454a34');
    bgGrad.addColorStop(0.5, '#3e432e');
    bgGrad.addColorStop(1, '#363b29');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

    // Deterministic PRNG + fine multi-octave procedural noise (no circular blotches!)
    let s = 918273;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    const hash2 = (ix: number, iy: number, seed: number) => {
      let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
      n = (n ^ (n >>> 13)) >>> 0;
      n = Math.imul(n, 1274126177) >>> 0;
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };

    const valueNoise = (x: number, y: number, seed: number) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash2(ix, iy, seed);
      const b = hash2(ix + 1, iy, seed);
      const c = hash2(ix, iy + 1, seed);
      const d = hash2(ix + 1, iy + 1, seed);
      return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };

    const fbm = (x: number, y: number, seed: number) => {
      let v = 0;
      let amp = 0.52;
      let freq = 1;
      for (let o = 0; o < 4; o++) {
        v += valueNoise(x * freq, y * freq, seed + o * 31) * amp;
        freq *= 2.07;
        amp *= 0.48;
      }
      return v;
    };

    // Round F relief: a low-frequency fbm height field on a coarse grid,
    // flattened where people built (city, bases, farms, roads) and carved
    // down into a valley along the river. The pixel loop below hillshades
    // from its gradient with the same NW sun as every cast shadow, so
    // NW-facing slopes catch warm light and SE slopes/valleys fall cool.
    const HG_W = 301;
    const HG_H = 176;
    const heights = new Float32Array(HG_W * HG_H);
    const smoothstep = (a: number, b: number, v: number) => {
      const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    for (let gy = 0; gy < HG_H; gy++) {
      const wy = (gy / (HG_H - 1)) * WORLD_HEIGHT;
      for (let gx = 0; gx < HG_W; gx++) {
        const wx = (gx / (HG_W - 1)) * WORLD_WIDTH;
        let h =
          (0.62 * fbm(wx * 0.00135, wy * 0.00135, 211) +
            0.38 * fbm(wx * 0.0042 + 31.7, wy * 0.0042 - 17.3, 307)) /
          0.95;
        // Flattening masks (1 = fully levelled toward the plain)
        const cityDx = Math.max(1900 - wx, 0, wx - 3060);
        const cityDy = Math.max(510 - wy, 0, wy - 2210);
        let flat = 1 - smoothstep(0, 280, Math.hypot(cityDx, cityDy));
        for (const base of [
          [500, 1400],
          [4260, 1400],
        ] as const) {
          flat = Math.max(flat, 1 - smoothstep(380, 780, Math.hypot(wx - base[0], wy - base[1])));
        }
        for (const farm of engine.farms) {
          const fdx = Math.max(Math.abs(wx - farm.x) - farm.width * 0.62, 0);
          const fdy = Math.max(Math.abs(wy - farm.y) - farm.height * 0.62, 0);
          flat = Math.max(flat, 1 - smoothstep(0, 190, Math.hypot(fdx, fdy)));
        }
        if (isOnRoad(wx, wy, 105)) flat = Math.max(flat, 0.72);
        if (isOnRoad(wx, wy, 34)) flat = Math.max(flat, 0.94);
        const riverDist = Math.abs(wx - getRiverCenterX(wy));
        const valley = 1 - smoothstep(RIVER_WIDTH * 0.5, RIVER_WIDTH * 0.5 + 330, riverDist);
        flat = Math.max(flat, valley * 0.8);
        h = h * (1 - flat * 0.88) + 0.46 * flat * 0.88;
        h -= valley * 0.3; // incised river valley below the plain
        heights[gy * HG_W + gx] = h;
      }
    }
    const sampleHeight = (gx: number, gy: number) => {
      const cx = Math.max(0, Math.min(HG_W - 1, gx));
      const cy = Math.max(0, Math.min(HG_H - 1, gy));
      return heights[cy * HG_W + cx];
    };

    // Fine grass, dry earth, and mud procedural noise layer (zero recognizable ellipses)
    const nw = 1120;
    const nh = 652;
    const noiseCanvas = document.createElement('canvas');
    noiseCanvas.width = nw;
    noiseCanvas.height = nh;
    const nCtx = noiseCanvas.getContext('2d');
    if (nCtx) {
      const img = nCtx.createImageData(nw, nh);
      const data = img.data;
      for (let py = 0; py < nh; py++) {
        for (let px = 0; px < nw; px++) {
          const nGrass = fbm(px * 0.032, py * 0.032, 11);
          const nMud = fbm(px * 0.05 + 17.3, py * 0.05 - 9.1, 47);
          const nFine = valueNoise(px * 0.68, py * 0.68, 93);

          // Base olive grass palette
          let r = 63 + (nGrass - 0.5) * 26 + (nFine - 0.5) * 14;
          let g = 70 + (nGrass - 0.5) * 24 + (nFine - 0.5) * 12;
          let b = 45 + (nGrass - 0.5) * 14 + (nFine - 0.5) * 8;

          // Patchy earth & mud blend using smooth thresholded noise
          if (nMud > 0.57) {
            const m = Math.min(1, (nMud - 0.57) * 3.1);
            r = r * (1 - m) + (82 + (nFine - 0.5) * 16) * m;
            g = g * (1 - m) + (63 + (nFine - 0.5) * 12) * m;
            b = b * (1 - m) + (42 + (nFine - 0.5) * 10) * m;
          } else if (nMud < 0.36) {
            const d = Math.min(1, (0.36 - nMud) * 2.5);
            r = r * (1 - d) + 52 * d;
            g = g * (1 - d) + 58 * d;
            b = b * (1 - d) + 39 * d;
          }

          // Hillshade from the relief gradient (grid step ~16 world units),
          // bilinearly smoothed so slopes shade continuously, not in facets.
          const hfx = (px / (nw - 1)) * (HG_W - 1);
          const hfy = (py / (nh - 1)) * (HG_H - 1);
          const hix = Math.min(HG_W - 2, Math.floor(hfx));
          const hiy = Math.min(HG_H - 2, Math.floor(hfy));
          const htx = hfx - hix;
          const hty = hfy - hiy;
          const h00 = sampleHeight(hix, hiy);
          const h10 = sampleHeight(hix + 1, hiy);
          const h01 = sampleHeight(hix, hiy + 1);
          const h11 = sampleHeight(hix + 1, hiy + 1);
          const hC =
            h00 * (1 - htx) * (1 - hty) + h10 * htx * (1 - hty) + h01 * (1 - htx) * hty + h11 * htx * hty;
          const dhdx =
            ((sampleHeight(hix + 1, hiy) - sampleHeight(hix - 1, hiy)) * (1 - htx) +
              (sampleHeight(hix + 2, hiy) - sampleHeight(hix, hiy)) * htx) /
            32;
          const dhdy =
            ((sampleHeight(hix, hiy + 1) - sampleHeight(hix, hiy - 1)) * (1 - hty) +
              (sampleHeight(hix, hiy + 2) - sampleHeight(hix, hiy)) * hty) /
            32;
          const relief = 880;
          const nx = -dhdx * relief;
          const ny = -dhdy * relief;
          const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
          // Unit vector toward the NW sun; flat ground shades at ~0.54.
          const shade = (nx * -0.5 + ny * -0.64 + 0.54) * invLen;
          const alt = hC - 0.46;
          let light = 0.8 + (shade - 0.54) * 0.9 + alt * 0.16;
          light = Math.max(0.52, Math.min(1.3, light));
          r *= light;
          g *= light;
          b *= light;
          if (shade > 0.54) {
            // Warm late-afternoon catch-light on NW slopes and high ground
            r += (shade - 0.54) * 36 + Math.max(0, alt) * 22;
            g += (shade - 0.54) * 17 + Math.max(0, alt) * 10;
            b -= Math.max(0, alt) * 8;
          } else {
            // Cool ambient fill in SE shade and the river valley
            b += (0.54 - shade) * 20;
            r -= (0.54 - shade) * 10;
          }

          const idx = (py * nw + px) * 4;
          data[idx] = Math.max(0, Math.min(255, r));
          data[idx + 1] = Math.max(0, Math.min(255, g));
          data[idx + 2] = Math.max(0, Math.min(255, b));
          data[idx + 3] = 255;
        }
      }
      nCtx.putImageData(img, 0, 0);
      ctx.drawImage(noiseCanvas, 0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    }

    // Fine painted soil & pebble grain
    for (let i = 0; i < 12000; i++) {
      const gx = rand() * WORLD_WIDTH;
      const gy = rand() * WORLD_HEIGHT;
      const p = rand();
      ctx.fillStyle =
        p < 0.45
          ? 'rgba(22, 20, 15, 0.16)'
          : p < 0.78
          ? 'rgba(132, 124, 92, 0.11)'
          : 'rgba(84, 64, 43, 0.15)';
      ctx.fillRect(gx, gy, 1.8 + rand() * 3.8, 1.4 + rand() * 2.8);
    }

    // Dry grass tufts across rural terrain
    ctx.strokeStyle = 'rgba(142, 132, 86, 0.24)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 1150; i++) {
      const tx = rand() * WORLD_WIDTH;
      const ty = rand() * WORLD_HEIGHT;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - 2.8, ty - 5.5);
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx + 2.4, ty - 4.8);
      ctx.stroke();
    }

    // Farm fields (tilled earth, desaturated crop rows, barn & silo)
    for (const farm of engine.farms) {
      ctx.save();
      ctx.fillStyle = '#534433';
      ctx.fillRect(farm.x - farm.width * 0.53, farm.y - farm.height * 0.53, farm.width * 1.06, farm.height * 1.06);
      ctx.fillStyle = '#423121';
      ctx.fillRect(farm.x - farm.width * 0.48, farm.y - farm.height * 0.48, farm.width * 0.96, farm.height * 0.96);

      for (let ry = farm.y - farm.height * 0.42; ry <= farm.y + farm.height * 0.42; ry += 14) {
        ctx.strokeStyle = '#536236';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(farm.x - farm.width * 0.44, ry);
        ctx.lineTo(farm.x + farm.width * 0.44, ry);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(176, 158, 86, 0.24)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(farm.x - farm.width * 0.44, ry - 1);
        ctx.lineTo(farm.x + farm.width * 0.44, ry - 1);
        ctx.stroke();
        // Furrow shadow on the SE side of each crop ridge
        ctx.strokeStyle = 'rgba(24, 18, 12, 0.4)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(farm.x - farm.width * 0.44, ry + 4.5);
        ctx.lineTo(farm.x + farm.width * 0.44, ry + 4.5);
        ctx.stroke();
      }
      // Raised field edge: lit NW lip, shadow spilling SE off the plot
      ctx.fillStyle = 'rgba(12, 11, 8, 0.26)';
      ctx.fillRect(
        farm.x - farm.width * 0.53 + 9,
        farm.y + farm.height * 0.53,
        farm.width * 1.06,
        9
      );
      ctx.fillRect(
        farm.x + farm.width * 0.53,
        farm.y - farm.height * 0.53 + 9,
        9,
        farm.height * 1.06
      );
      ctx.strokeStyle = 'rgba(198, 172, 118, 0.35)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(farm.x - farm.width * 0.53, farm.y + farm.height * 0.53);
      ctx.lineTo(farm.x - farm.width * 0.53, farm.y - farm.height * 0.53);
      ctx.lineTo(farm.x + farm.width * 0.53, farm.y - farm.height * 0.53);
      ctx.stroke();

      // Farm shed & silo with shadow
      const bx = farm.x + farm.width * 0.24;
      const by = farm.y + farm.height * 0.11;
      this.castShadowRect(ctx, bx, by, 58, 42, 17, 0, 0.4);
      ctx.fillStyle = '#6c665d';
      ctx.fillRect(bx, by, 58, 42);
      ctx.fillStyle = '#7e3b2b';
      ctx.fillRect(bx, by, 58, 20);
      ctx.fillStyle = '#683022';
      ctx.fillRect(bx, by + 20, 58, 22);
      ctx.strokeStyle = 'rgba(20, 14, 10, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(bx, by, 58, 42);
      ctx.restore();
    }

    // River: incised channel in the valley carved by the height field.
    // Layered centreline strokes give depth (shallow shelf -> deep thalweg),
    // the west cut bank sits in shade, the east bank catches the NW sun,
    // and a broken warm glint lane runs off-centre. All baked once.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const riverPath = (offX: number) => {
      ctx.beginPath();
      for (let y = -30; y <= WORLD_HEIGHT + 30; y += 18) {
        const x = getRiverCenterX(y) + offX;
        if (y === -30) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    };
    const riverStroke = (offX: number, width: number, style: string) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      riverPath(offX);
      ctx.stroke();
    };
    riverStroke(10, RIVER_WIDTH + 108, 'rgba(34, 32, 20, 0.34)'); // damp valley floor, spilling SE
    riverStroke(0, RIVER_WIDTH + 76, '#4a3826'); // eroded outer bank
    riverStroke(0, RIVER_WIDTH + 46, '#5c4632'); // exposed earth bank
    riverStroke(0, RIVER_WIDTH + 22, '#463322'); // wet mud at the waterline
    riverStroke(0, RIVER_WIDTH, '#2e474a'); // shallow shelf
    riverStroke(0, RIVER_WIDTH * 0.8, '#274047');
    riverStroke(-4, RIVER_WIDTH * 0.58, '#1f363e');
    riverStroke(-6, RIVER_WIDTH * 0.34, '#182f38'); // deep channel
    // Sunlit east shelf + shaded west cut bank
    riverStroke(RIVER_WIDTH * 0.34, 13, 'rgba(122, 134, 94, 0.2)');
    riverStroke(-RIVER_WIDTH * 0.5 + 3, 6, 'rgba(14, 18, 16, 0.55)');
    riverStroke(RIVER_WIDTH * 0.5 - 3, 4.5, 'rgba(198, 170, 116, 0.38)');
    // Broken late-afternoon glint lanes
    ctx.save();
    ctx.setLineDash([30, 38]);
    riverStroke(-RIVER_WIDTH * 0.2, 3.2, 'rgba(236, 190, 112, 0.22)');
    ctx.setLineDash([18, 52]);
    ctx.lineDashOffset = 40;
    riverStroke(RIVER_WIDTH * 0.14, 2.2, 'rgba(214, 196, 150, 0.14)');
    ctx.restore();
    // Bank rocks (lit NW face, SE shadow) and reed beds along both margins
    for (let y = 46; y < WORLD_HEIGHT - 30; y += 42) {
      if (BRIDGES.some((b) => Math.abs(y - b.y) < 78)) continue;
      const side = rand() < 0.5 ? -1 : 1;
      const bx = getRiverCenterX(y) + side * (RIVER_WIDTH * 0.5 + 4 + rand() * 20);
      const by = y + rand() * 30;
      if (rand() < 0.62) {
        const rw = 5 + rand() * 9;
        ctx.fillStyle = 'rgba(12, 11, 8, 0.34)';
        ctx.beginPath();
        ctx.ellipse(bx + rw * 0.55, by + rw * 0.62, rw, rw * 0.52, 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = rand() < 0.5 ? '#6a6a62' : '#5b5a52';
        this.blobPath(ctx, bx, by, rw, rw * 0.66, 15000 + Math.floor(y), 0.36);
        ctx.fill();
        ctx.fillStyle = 'rgba(214, 206, 188, 0.4)';
        this.blobPath(ctx, bx - rw * 0.32, by - rw * 0.3, rw * 0.5, rw * 0.3, 15100 + Math.floor(y), 0.4);
        ctx.fill();
      }
      if (rand() < 0.72) {
        const rx = getRiverCenterX(by) + side * (RIVER_WIDTH * 0.5 - 3 - rand() * 9);
        ctx.lineWidth = 1.5;
        for (let k = 0; k < 6; k++) {
          const lean = (rand() - 0.5) * 7;
          const rh = 10 + rand() * 9;
          ctx.strokeStyle = k % 2 === 0 ? 'rgba(74, 96, 52, 0.9)' : 'rgba(96, 112, 60, 0.85)';
          ctx.beginPath();
          ctx.moveTo(rx + (rand() - 0.5) * 9, by + (rand() - 0.5) * 7);
          ctx.quadraticCurveTo(rx + lean * 0.4, by - rh * 0.6, rx + lean, by - rh);
          ctx.stroke();
        }
        // Reed shadows raking SE across the water edge
        ctx.strokeStyle = 'rgba(12, 16, 14, 0.3)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(rx, by);
        ctx.lineTo(rx - side * 2 + 11, by + 13);
        ctx.stroke();
      }
      // Foam eddy curling off the bank
      if (rand() < 0.4) {
        const fx = getRiverCenterX(by) + side * (RIVER_WIDTH * 0.5 - 13);
        ctx.strokeStyle = 'rgba(196, 210, 204, 0.24)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(fx, by, 6 + rand() * 6, side < 0 ? -0.6 : Math.PI - 1.4, side < 0 ? 1.5 : Math.PI + 0.7);
        ctx.stroke();
      }
    }

    // Central city concrete / worn cobble foundation
    ctx.fillStyle = 'rgba(58, 59, 55, 0.44)';
    ctx.fillRect(1950, 560, 1060, 1600);
    ctx.strokeStyle = 'rgba(28, 29, 27, 0.22)';
    ctx.lineWidth = 1.5;
    for (let cx = 1950; cx <= 3010; cx += 65) {
      ctx.beginPath();
      ctx.moveTo(cx, 560);
      ctx.lineTo(cx, 2160);
      ctx.stroke();
    }
    for (let cy = 560; cy <= 2160; cy += 65) {
      ctx.beginPath();
      ctx.moveTo(1950, cy);
      ctx.lineTo(3010, cy);
      ctx.stroke();
    }


    // --- Round D: lived-in ground, all baked once into the terrain canvas ---
    // Quintais + muros around every urban building (drawn before the roads so
    // asphalt cleanly cuts any yard that reaches a street edge).
    for (const ub of engine.urbanBuildings) {
      if (ub.kind === 'praca') continue;
      const hw = ub.width * 0.5;
      const hh = ub.height * 0.5;
      const x0 = ub.x - hw - 12;
      const x1 = ub.x + hw + 16;
      const y0 = ub.y - hh - 9;
      const y1 = ub.y + hh + 19;
      const j = (n: number) => (this.hash01(ub.id * 131 + n) - 0.5) * 7;
      // Worn dirt/grass yard with jittered (non-rectangular, non-circular) edge
      ctx.fillStyle = this.hash01(ub.id * 7) < 0.5 ? 'rgba(96, 82, 54, 0.55)' : 'rgba(74, 84, 50, 0.55)';
      ctx.beginPath();
      ctx.moveTo(x0 + j(1), y0 + j(2));
      ctx.lineTo(ub.x + j(3), y0 - 2 + j(4));
      ctx.lineTo(x1 + j(5), y0 + j(6));
      ctx.lineTo(x1 + 2 + j(7), ub.y + j(8));
      ctx.lineTo(x1 + j(9), y1 + j(10));
      ctx.lineTo(ub.x + j(11), y1 + 2 + j(12));
      ctx.lineTo(x0 + j(13), y1 + j(14));
      ctx.lineTo(x0 - 2 + j(15), ub.y + j(16));
      ctx.closePath();
      ctx.fill();
      // Beaten path from the south door to the gate
      ctx.fillStyle = 'rgba(140, 118, 84, 0.5)';
      ctx.beginPath();
      ctx.moveTo(ub.x - 6, ub.y + hh);
      ctx.lineTo(ub.x + 6, ub.y + hh);
      ctx.lineTo(ub.x + 9, y1);
      ctx.lineTo(ub.x - 9, y1);
      ctx.closePath();
      ctx.fill();
      // Muro (south + east, gate gap at the door) or hedge for some houses
      const hedge = ub.kind === 'casa' && this.hash01(ub.id * 19) < 0.35;
      ctx.lineCap = 'round';
      if (hedge) {
        ctx.strokeStyle = 'rgba(38, 56, 30, 0.9)';
        ctx.lineWidth = 6;
        ctx.setLineDash([7, 3]);
      } else {
        ctx.strokeStyle = 'rgba(10, 10, 8, 0.35)';
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.moveTo(x0 + 3, y1 + 3);
        ctx.lineTo(ub.x - 8, y1 + 3);
        ctx.moveTo(ub.x + 8, y1 + 3);
        ctx.lineTo(x1 + 3, y1 + 3);
        ctx.lineTo(x1 + 3, y0 + 6);
        ctx.stroke();
        ctx.strokeStyle = this.hash01(ub.id * 23) < 0.5 ? '#8a8478' : '#77685a';
        ctx.lineWidth = 3.2;
      }
      ctx.beginPath();
      ctx.moveTo(x0, y1);
      ctx.lineTo(ub.x - 8, y1);
      ctx.moveTo(ub.x + 8, y1);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x1, y0 + 4);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!hedge) {
        ctx.fillStyle = '#5d574e';
        for (const [px, py] of [[x0, y1], [ub.x - 8, y1], [ub.x + 8, y1], [x1, y1], [x1, y0 + 4]] as const) {
          ctx.fillRect(px - 2, py - 2, 4, 4);
        }
      }
      // Bushes in the yard corners + a water barrel / plant pots on the east side
      for (let bIdx = 0; bIdx < 3; bIdx++) {
        if (this.hash01(ub.id * 29 + bIdx) < 0.3) continue;
        const bx = bIdx === 0 ? x0 + 8 : bIdx === 1 ? x1 - 8 : ub.x - hw + 6;
        const by = bIdx === 2 ? y1 - 7 : y0 + 8 + this.hash01(ub.id + bIdx) * 10;
        ctx.fillStyle = 'rgba(10, 10, 8, 0.3)';
        this.blobPath(ctx, bx + 3, by + 4, 8, 5.5, ub.id * 37 + bIdx);
        ctx.fill();
        ctx.fillStyle = bIdx === 1 ? '#3d5a2e' : '#334e28';
        this.blobPath(ctx, bx, by, 8, 5.5, ub.id * 37 + bIdx);
        ctx.fill();
        ctx.strokeStyle = 'rgba(140, 164, 96, 0.5)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(bx - 4, by - 2);
        ctx.lineTo(bx - 2, by - 5);
        ctx.moveTo(bx + 2, by - 1);
        ctx.lineTo(bx + 4, by - 4);
        ctx.stroke();
      }
      if (this.hash01(ub.id * 41) < 0.55) {
        ctx.fillStyle = 'rgba(10, 10, 8, 0.35)';
        ctx.fillRect(ub.x + hw + 4, ub.y + 4, 7, 7);
        ctx.fillStyle = '#2c5a78';
        ctx.fillRect(ub.x + hw + 2, ub.y + 1, 7, 7);
        ctx.strokeStyle = '#183647';
        ctx.lineWidth = 1;
        ctx.strokeRect(ub.x + hw + 2, ub.y + 1, 7, 7);
      }
      // Varal (clothesline) in some house yards: two posts, sagging line, cloth
      if (ub.kind === 'casa' && this.hash01(ub.id * 43) < 0.4) {
        const lx = ub.x - hw - 4;
        const ly = ub.y + hh + 12;
        ctx.strokeStyle = 'rgba(220, 216, 200, 0.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.quadraticCurveTo(lx + 13, ly + 3, lx + 26, ly);
        ctx.stroke();
        ctx.fillStyle = 'rgba(196, 190, 172, 0.85)';
        ctx.fillRect(lx + 4, ly + 1, 7, 6);
        ctx.fillStyle = 'rgba(122, 140, 158, 0.85)';
        ctx.fillRect(lx + 15, ly + 1.5, 6, 5);
      }
    }

    // Wet mud (lama): elongated irregular puddles hugging road shoulders and
    // river banks, with a dull sky streak instead of a circular shine.
    const mudPuddle = (mx: number, my: number, ang: number, len: number, seed: number) => {
      ctx.save();
      ctx.translate(mx, my);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgba(52, 40, 26, 0.72)';
      this.blobPath(ctx, 0, 0, len, len * 0.34, seed, 0.42);
      ctx.fill();
      ctx.fillStyle = 'rgba(74, 60, 40, 0.65)';
      this.blobPath(ctx, -len * 0.15, -len * 0.06, len * 0.68, len * 0.2, seed + 5, 0.42);
      ctx.fill();
      ctx.strokeStyle = 'rgba(168, 176, 168, 0.28)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-len * 0.55, -len * 0.1);
      ctx.quadraticCurveTo(0, -len * 0.22, len * 0.5, -len * 0.08);
      ctx.stroke();
      ctx.restore();
    };
    let mudSeed = 7000;
    for (const r of MAIN_ROADS) {
      const dx = r.x2 - r.x1;
      const dy = r.y2 - r.y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / len;
      const ny = dx / len;
      const steps = Math.floor(len / 190);
      for (let k = 0; k < steps; k++) {
        if (rand() < 0.35) continue;
        const t = (k + rand()) / Math.max(1, steps);
        const side = rand() < 0.5 ? 1 : -1;
        const off = (r.width * 0.5 + 12 + rand() * 26) * side;
        mudPuddle(r.x1 + dx * t + nx * off, r.y1 + dy * t + ny * off, Math.atan2(dy, dx), 22 + rand() * 30, mudSeed += 13);
      }
    }
    for (let y = 120; y < WORLD_HEIGHT - 80; y += 150) {
      if (rand() < 0.3) continue;
      const side = rand() < 0.5 ? 1 : -1;
      mudPuddle(
        getRiverCenterX(y) + side * (RIVER_WIDTH * 0.5 + 24 + rand() * 30),
        y + rand() * 60,
        Math.PI / 2 + (rand() - 0.5) * 0.5,
        24 + rand() * 30,
        mudSeed += 13
      );
    }

    // Mato: scrub clusters off-road + weeds/rubble in vacant city lots.
    for (let i = 0; i < 300; i++) {
      const mx = 90 + rand() * (WORLD_WIDTH - 180);
      const my = 90 + rand() * (WORLD_HEIGHT - 180);
      const inCity = mx > 1950 && mx < 3010 && my > 560 && my < 2160;
      if (isPointInRiver(mx, my) || isOnRoad(mx, my, inCity ? 8 : 26)) continue;
      if (inCity && rand() < 0.55) continue;
      if (engine.urbanBuildings.some((ub) => Math.abs(mx - ub.x) < ub.width * 0.5 + 22 && Math.abs(my - ub.y) < ub.height * 0.5 + 22)) continue;
      const r = (inCity ? 7 : 11) + rand() * 13;
      ctx.fillStyle = 'rgba(10, 10, 8, 0.28)';
      this.blobPath(ctx, mx + r * 0.35, my + r * 0.4, r, r * 0.62, 9000 + i * 7, 0.45);
      ctx.fill();
      ctx.fillStyle = rand() < 0.5 ? 'rgba(52, 70, 36, 0.85)' : 'rgba(66, 80, 40, 0.85)';
      this.blobPath(ctx, mx, my, r, r * 0.62, 9000 + i * 7, 0.45);
      ctx.fill();
      ctx.strokeStyle = 'rgba(150, 148, 92, 0.45)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let tIdx = 0; tIdx < 5; tIdx++) {
        const tx = mx + (rand() - 0.5) * r * 1.4;
        const ty = my + (rand() - 0.5) * r * 0.7;
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - 2.4, ty - 5);
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx + 2.2, ty - 4.4);
      }
      ctx.stroke();
      if (inCity && rand() < 0.5) {
        ctx.fillStyle = 'rgba(112, 104, 94, 0.8)';
        ctx.fillRect(mx + r * 0.4, my + 2, 5 + rand() * 6, 3.5);
        ctx.fillRect(mx - r * 0.6, my + r * 0.3, 4 + rand() * 5, 3);
      }
    }

    // Roads: raised causeway beds. Each road casts a soft shadow SE off its
    // embankment, the NW shoulder lip catches warm light, the SE slope is in
    // shade, and the bed carries crown, ruts, patches and edge crumbling.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const r of MAIN_ROADS) {
      const dx = r.x2 - r.x1;
      const dy = r.y2 - r.y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / len;
      const uy = dy / len;
      const nx = -dy / len;
      const ny = dx / len;
      // Normal pointing SE (shadow side); its opposite is the lit NW lip.
      const seSign = nx + ny >= 0 ? 1 : -1;
      const seNx = nx * seSign;
      const seNy = ny * seSign;
      const roadLine = (offN: number, offX = 0, offY = 0) => {
        ctx.beginPath();
        ctx.moveTo(r.x1 + nx * offN + offX, r.y1 + ny * offN + offY);
        ctx.lineTo(r.x2 + nx * offN + offX, r.y2 + ny * offN + offY);
        ctx.stroke();
      };

      // Embankment cast shadow, two soft steps toward the SE
      ctx.strokeStyle = 'rgba(12, 11, 8, 0.2)';
      ctx.lineWidth = r.width + 30;
      roadLine(0, 13, 16);
      ctx.strokeStyle = 'rgba(12, 11, 8, 0.24)';
      ctx.lineWidth = r.width + 24;
      roadLine(0, 7, 9);

      // Gravel/dirt shoulder (the raised bed's skirt)
      ctx.strokeStyle = r.paved ? '#5c574d' : '#5e432d';
      ctx.lineWidth = r.width + 18;
      roadLine(0);
      // Shaded SE slope + sunlit NW lip of the shoulder
      ctx.strokeStyle = 'rgba(16, 14, 10, 0.42)';
      ctx.lineWidth = 5;
      roadLine(seSign * (r.width * 0.5 + 7));
      ctx.strokeStyle = 'rgba(216, 188, 130, 0.4)';
      ctx.lineWidth = 3;
      roadLine(-seSign * (r.width * 0.5 + 7));

      // Road bed + lighter crown where traffic polishes the centre
      ctx.strokeStyle = r.paved ? '#414446' : '#734d32';
      ctx.lineWidth = r.width;
      roadLine(0);
      ctx.strokeStyle = r.paved ? 'rgba(150, 152, 148, 0.13)' : 'rgba(172, 132, 90, 0.2)';
      ctx.lineWidth = r.width * 0.52;
      roadLine(0);

      const trackOff = r.width * 0.22;
      // Twin wheel ruts with a polished inner edge
      ctx.strokeStyle = r.paved ? 'rgba(24, 26, 28, 0.36)' : 'rgba(46, 27, 16, 0.56)';
      ctx.lineWidth = r.paved ? 7 : 9;
      for (const side of [-1, 1]) roadLine(trackOff * side);
      ctx.strokeStyle = r.paved ? 'rgba(168, 170, 164, 0.14)' : 'rgba(190, 152, 106, 0.22)';
      ctx.lineWidth = 2;
      for (const side of [-1, 1]) roadLine(trackOff * side - 4.5 * side);

      // Edge crumbling: gravel spilling off both shoulders in broken runs
      const edgeSteps = Math.floor(len / 52);
      for (let k = 0; k < edgeSteps; k++) {
        if (rand() < 0.38) continue;
        const t = (k + rand() * 0.7) / Math.max(1, edgeSteps);
        const side = rand() < 0.5 ? -1 : 1;
        const off = side * (r.width * 0.5 + 3 + rand() * 8);
        const px = r.x1 + dx * t + nx * off;
        const py = r.y1 + dy * t + ny * off;
        ctx.fillStyle = r.paved ? 'rgba(122, 118, 108, 0.55)' : 'rgba(96, 66, 40, 0.6)';
        ctx.fillRect(px, py, 3 + rand() * 7, 2.4 + rand() * 3.4);
      }

      if (r.paved) {
        ctx.save();
        ctx.setLineDash([18, 16]);
        ctx.strokeStyle = 'rgba(196, 173, 102, 0.42)';
        ctx.lineWidth = 2.0;
        roadLine(0);
        ctx.restore();

        // Repair patches, tar snakes and cracks (weathering, not decoration)
        const steps = Math.floor(len / 64);
        for (let k = 1; k < steps; k++) {
          const t = k / steps;
          const px = r.x1 + dx * t + (rand() - 0.5) * r.width * 0.62;
          const py = r.y1 + dy * t + (rand() - 0.5) * r.width * 0.62;
          const roll = rand();
          if (roll < 0.34) {
            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(Math.atan2(dy, dx));
            ctx.fillStyle = 'rgba(30, 32, 34, 0.5)';
            ctx.fillRect(-13 - rand() * 10, -7 - rand() * 5, 26 + rand() * 20, 14 + rand() * 10);
            ctx.fillStyle = 'rgba(190, 196, 198, 0.1)';
            ctx.fillRect(-13, -7, 26, 2);
            ctx.restore();
          } else if (roll < 0.62) {
            ctx.strokeStyle = 'rgba(18, 20, 21, 0.55)';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.quadraticCurveTo(
              px + ux * 16 + nx * (rand() - 0.5) * 14,
              py + uy * 16 + ny * (rand() - 0.5) * 14,
              px + ux * 34,
              py + uy * 34
            );
            ctx.stroke();
          } else if (roll < 0.86) {
            ctx.strokeStyle = 'rgba(20, 22, 23, 0.45)';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(px + (rand() - 0.5) * 20, py + (rand() - 0.5) * 20);
            ctx.lineTo(px + (rand() - 0.5) * 30, py + (rand() - 0.5) * 30);
            ctx.stroke();
          }
        }
      } else {
        // Dirt: pebble chatter + grass reclaiming the centre strip
        const steps = Math.floor(len / 36);
        for (let k = 1; k < steps; k++) {
          const t = k / steps;
          const px = r.x1 + dx * t + (rand() - 0.5) * r.width * 0.72;
          const py = r.y1 + dy * t + (rand() - 0.5) * r.width * 0.72;
          ctx.fillStyle = rand() < 0.5 ? 'rgba(42, 24, 14, 0.35)' : 'rgba(145, 110, 78, 0.25)';
          ctx.fillRect(px, py, 3 + rand() * 5, 2 + rand() * 3);
          if (rand() < 0.4) {
            const cxp = r.x1 + dx * t + nx * (rand() - 0.5) * 9;
            const cyp = r.y1 + dy * t + ny * (rand() - 0.5) * 9;
            ctx.strokeStyle = 'rgba(104, 116, 66, 0.6)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(cxp, cyp);
            ctx.lineTo(cxp - 2.4, cyp - 5);
            ctx.moveTo(cxp, cyp);
            ctx.lineTo(cxp + 2.2, cyp - 4.4);
            ctx.stroke();
          }
        }
      }
    }

    // Concrete bridges: deck raised over the channel, long SE shadow on the
    // water, abutments biting into both banks, parapets with post shadows.
    for (const b of BRIDGES) {
      const cx = getRiverCenterX(b.y);
      const deckX = cx - b.width * 0.5;
      const deckY = b.y - b.height * 0.45;
      const deckH = b.height * 0.9;
      // Cast shadow on water/banks (tallest static structure on the map)
      this.castShadowRect(ctx, deckX, deckY, b.width, deckH, 30, 0, 0.42);
      // Abutments
      ctx.fillStyle = '#4c4f4e';
      ctx.fillRect(deckX - 14, deckY + 6, 22, deckH - 12);
      ctx.fillRect(deckX + b.width - 8, deckY + 6, 22, deckH - 12);
      ctx.fillStyle = 'rgba(216, 200, 168, 0.28)';
      ctx.fillRect(deckX - 14, deckY + 6, 22, 3);
      ctx.fillRect(deckX + b.width - 8, deckY + 6, 22, 3);
      // Deck: sunlit north edge falling to a shaded south face
      const deckGrad = ctx.createLinearGradient(cx, deckY, cx, deckY + deckH);
      deckGrad.addColorStop(0, '#747775');
      deckGrad.addColorStop(0.55, '#626664');
      deckGrad.addColorStop(1, '#4a4e4c');
      ctx.fillStyle = deckGrad;
      ctx.fillRect(deckX, deckY, b.width, deckH);
      // Wheel-polished lanes + expansion joints
      ctx.fillStyle = 'rgba(28, 30, 30, 0.3)';
      ctx.fillRect(deckX, b.y - 26, b.width, 13);
      ctx.fillRect(deckX, b.y + 13, b.width, 13);
      ctx.strokeStyle = 'rgba(28, 30, 32, 0.45)';
      ctx.lineWidth = 2;
      for (let jx = cx - b.width * 0.4; jx <= cx + b.width * 0.4; jx += 44) {
        ctx.beginPath();
        ctx.moveTo(jx, deckY + 5);
        ctx.lineTo(jx, deckY + deckH - 5);
        ctx.stroke();
      }
      ctx.save();
      ctx.setLineDash([16, 14]);
      ctx.strokeStyle = 'rgba(198, 174, 102, 0.45)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(deckX + 4, b.y);
      ctx.lineTo(deckX + b.width - 4, b.y);
      ctx.stroke();
      ctx.restore();
      // Parapets: north rail lit, south rail throws its shadow onto the deck
      for (const railY of [deckY, deckY + deckH - 9]) {
        ctx.fillStyle = 'rgba(12, 11, 8, 0.34)';
        ctx.fillRect(deckX + 6, railY + 7, b.width, 5);
        ctx.fillStyle = railY === deckY ? '#7d807c' : '#5b5e5a';
        ctx.fillRect(deckX, railY, b.width, 9);
        ctx.fillStyle = 'rgba(232, 216, 182, 0.4)';
        ctx.fillRect(deckX, railY, b.width, 2.2);
        ctx.fillStyle = '#3c3f3c';
        for (let px = deckX + 8; px < deckX + b.width - 4; px += 26) {
          ctx.fillRect(px, railY + 2, 3, 6);
        }
      }
    }

    // Baked atmosphere: warm NW sun wash cooling toward the SE, so terrain,
    // roads and river share one late-afternoon light. Kept faint for play.
    const sunWash = ctx.createLinearGradient(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    sunWash.addColorStop(0, 'rgba(255, 178, 94, 0.1)');
    sunWash.addColorStop(0.45, 'rgba(255, 178, 94, 0.02)');
    sunWash.addColorStop(1, 'rgba(26, 34, 56, 0.1)');
    ctx.fillStyle = sunWash;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    const sunGlow = ctx.createRadialGradient(0, 0, 0, 0, 0, 2700);
    sunGlow.addColorStop(0, 'rgba(255, 196, 118, 0.09)');
    sunGlow.addColorStop(1, 'rgba(255, 196, 118, 0)');
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    ctx.restore();
  }

  public render(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    engine: RTSGameEngine,
    cam: CameraState,
    dragBox: DragBox,
    placement: PlacementState | null,
    airTargeting: { aircraftId: string; x: number; y: number } | null,
    trenchPreview: TrenchDrawPreview | null = null
  ) {
    this.currentZoom = cam.zoom;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#141611';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(width * 0.5, height * 0.5);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    const viewHalfW = (width * 0.5) / cam.zoom + 180;
    const viewHalfH = (height * 0.5) / cam.zoom + 180;
    const inView = (x: number, y: number, pad = 120) =>
      Math.abs(x - cam.x) <= viewHalfW + pad && Math.abs(y - cam.y) <= viewHalfH + pad;

    // 1. Baked terrain, blitted only for the visible world rect (the full
    // 4800x2800 canvas was redrawn every frame even at high zoom).
    const visX0 = Math.max(0, cam.x - viewHalfW);
    const visY0 = Math.max(0, cam.y - viewHalfH);
    const visX1 = Math.min(WORLD_WIDTH, cam.x + viewHalfW);
    const visY1 = Math.min(WORLD_HEIGHT, cam.y + viewHalfH);
    if (visX1 > visX0 && visY1 > visY0) {
      ctx.drawImage(
        this.terrainCanvas,
        visX0 * TERRAIN_SCALE,
        visY0 * TERRAIN_SCALE,
        (visX1 - visX0) * TERRAIN_SCALE,
        (visY1 - visY0) * TERRAIN_SCALE,
        visX0,
        visY0,
        visX1 - visX0,
        visY1 - visY0
      );
    }

    // 2. River current ripples
    this.drawRiverRipples(ctx, engine.time, cam, viewHalfH);

    // 2b. Standing puddles once the soil is soaked (under everything else)
    if (engine.groundWetness > 0.28) {
      this.drawGroundPuddles(ctx, engine, visX0, visY0, visX1, visY1);
    }

    // 3. Persistent Shell Craters (cached irregular sprites, no circles)
    for (const cr of engine.craters) {
      if (!inView(cr.x, cr.y, 60)) continue;
      const sprite = this.getCraterSprite(cr.radius, cr.x, cr.y);
      // No per-crater rotation: the sprite's lit NW rim / shadowed SE lip
      // must agree with the map sun, not spin with the crater.
      ctx.drawImage(sprite, cr.x - sprite.width * 0.5, cr.y - sprite.height * 0.5);
      // Rain-filled crater bowl
      if (engine.groundWetness > 0.35) {
        const w = engine.groundWetness;
        ctx.fillStyle = `rgba(52, 74, 78, ${0.25 + 0.45 * w})`;
        ctx.beginPath();
        ctx.ellipse(cr.x, cr.y + cr.radius * 0.12, cr.radius * (0.35 + 0.4 * w), cr.radius * (0.2 + 0.24 * w), 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(165, 192, 196, ${0.12 + 0.22 * w})`;
        ctx.beginPath();
        ctx.ellipse(cr.x - cr.radius * 0.14, cr.y, cr.radius * 0.34 * w, cr.radius * 0.13 * w, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Capture Points A/B/C (desaturated painted sector perimeter + tactical post, no neon)
    for (const cp of engine.capturePoints) {
      if (!inView(cp.x, cp.y, cp.radius)) continue;
      const borderColor =
        cp.owner === 'player'
          ? 'rgba(92, 128, 168, 0.65)'
          : cp.owner === 'enemy'
          ? 'rgba(156, 72, 68, 0.65)'
          : 'rgba(176, 156, 108, 0.55)';
      const badgeColor =
        cp.owner === 'player' ? '#4b729c' : cp.owner === 'enemy' ? '#9c413d' : '#9c834c';

      ctx.save();
      ctx.fillStyle =
        cp.owner === 'player'
          ? 'rgba(65, 92, 124, 0.06)'
          : cp.owner === 'enemy'
          ? 'rgba(128, 52, 48, 0.07)'
          : 'rgba(138, 120, 76, 0.05)';
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, cp.radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(16, 18, 14, 0.45)';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([10, 10]);
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, cp.radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cp.x, cp.y, cp.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Sector stakes around perimeter
      ctx.fillStyle = '#3b3326';
      for (let k = 0; k < 4; k++) {
        const a = (Math.PI / 4) + (k * Math.PI) / 2;
        const sx = cp.x + Math.cos(a) * cp.radius;
        const sy = cp.y + Math.sin(a) * cp.radius;
        ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
      }

      // Tactical Diamond Flag Marker
      ctx.translate(cp.x, cp.y);
      ctx.fillStyle = 'rgba(10, 10, 8, 0.45)';
      ctx.beginPath();
      ctx.ellipse(6, 7, 13, 8, 0.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = 'rgba(22, 24, 20, 0.92)';
      ctx.fillRect(-13, -13, 26, 26);
      ctx.strokeStyle = badgeColor;
      ctx.lineWidth = 2.2;
      ctx.strokeRect(-13, -13, 26, 26);
      ctx.rotate(-Math.PI / 4);

      ctx.fillStyle = '#e7e2d3';
      ctx.font = 'bold 14px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cp.id, 0, 1);
      ctx.restore();
    }

    // 5. Farms (Harvesters + Convoy Trucks)
    for (const farm of engine.farms) {
      if (inView(farm.x, farm.y, 200)) {
        ctx.fillStyle = 'rgba(18, 20, 16, 0.84)';
        ctx.fillRect(farm.x - 95, farm.y - farm.height * 0.5 - 26, 190, 19);
        ctx.strokeStyle = 'rgba(130, 122, 98, 0.4)';
        ctx.lineWidth = 1;
        ctx.strokeRect(farm.x - 95, farm.y - farm.height * 0.5 - 26, 190, 19);
        ctx.fillStyle =
          farm.ownerTeam === 'player' ? '#a8c2dc' : farm.ownerTeam === 'enemy' ? '#dca6a2' : '#ded0a6';
        ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(farm.name, farm.x, farm.y - farm.height * 0.5 - 13);

        this.drawHarvester(ctx, farm.harvester.x, farm.harvester.y, farm.harvester.angle, engine.time);
      }
      if (
        farm.truck.state !== 'destroyed' &&
        inView(farm.truck.x, farm.truck.y, 80) &&
        (farm.ownerTeam === 'player' || engine.isVisibleTo('player', farm.truck.x, farm.truck.y))
      ) {
        this.drawSupplyTruck(
          ctx,
          farm.truck.x,
          farm.truck.y,
          farm.truck.angle,
          farm.truck.cargo,
          farm.truck.maxCargo,
          farm.truck.hp,
          farm.truck.maxHp
        );
      }
    }

    // 5b. Drawn Trench Lines (underneath buildings & units)
    this.drawTrenchSegments(ctx, engine, inView);

    // 5c. Mini Base Avançada (FOB) Supply Convoys
    for (const b of engine.buildings) {
      if (b.kind !== 'base_avancada' || !b.fobSupply || b.fobSupply.truckState === 'destroyed') continue;
      const fs = b.fobSupply;
      if (
        inView(fs.truckX, fs.truckY, 80) &&
        (b.team === 'player' || engine.isVisibleTo('player', fs.truckX, fs.truckY))
      ) {
        this.drawSupplyTruck(
          ctx,
          fs.truckX,
          fs.truckY,
          fs.truckAngle,
          fs.cargo,
          fs.maxCargo,
          fs.truckHp,
          fs.truckMaxHp
        );
      }
    }

    // 6. Props (barricades, street lamps, supply crates, fences, civilian cars & wrecks)
    for (const p of engine.props) {
      if (p.kind === 'tree' || p.kind === 'palm') continue;
      if (!inView(p.x, p.y, 70)) continue;
      if (p.kind === 'barricade') {
        this.drawBarricade(ctx, p.x, p.y, p.rotation);
      } else if (p.kind === 'car' || p.kind === 'car_wreck') {
        this.drawPropCar(ctx, p.x, p.y, p.rotation, p.kind === 'car_wreck', p.color);
      } else if (p.kind === 'lamp') {
        this.drawLampPole(ctx, p.x, p.y, p.rotation, engine.isNight());
      } else if (p.kind === 'crates') {
        this.drawCrates(ctx, p.x, p.y, p.rotation);
      } else if (p.kind === 'fence') {
        if (!this.houseFenceIds.has(p.id)) this.drawFence(ctx, p.x, p.y, p.rotation, p.scale);
      }
    }

    // 7. Urban Buildings
    for (const ub of engine.urbanBuildings) {
      if (!inView(ub.x, ub.y, 120)) continue;
      this.drawUrbanBuilding(ctx, ub, engine);
    }

    // 8. Military Bases & Defenses
    for (const b of engine.buildings) {
      if (!inView(b.x, b.y, 160)) continue;
      if (b.team !== 'player' && !engine.isVisibleTo('player', b.x, b.y)) continue;
      this.drawMilitaryBuilding(ctx, b, engine.time);
    }

    // 9. Civilians (patrolling, working, fleeing)
    for (const c of engine.civilians) {
      if (!inView(c.x, c.y, 30)) continue;
      if (!engine.isVisibleTo('player', c.x, c.y)) continue;
      this.drawCivilian(ctx, c, engine.time);
    }

    // 10. Squads & Soldiers
    for (const sq of engine.squads) {
      if (sq.embarkedVehicleId !== null) continue;
      // Garrisoned squads are drawn by their building (figures in the
      // openings + occupation badge), not standing on the roof.
      if (sq.garrisonId !== null) continue;
      if (!inView(sq.x, sq.y, 150)) continue;

      const visible =
        sq.team === 'player' ||
        (sq.team === 'rebel' && engine.rebelDiplomacy.relation === 'allied') ||
        engine.isVisibleTo('player', sq.x, sq.y);
      if (!visible) continue;

      if (sq.selected && sq.team === 'player' && sq.order !== 'idle') {
        ctx.save();
        ctx.strokeStyle =
          sq.order === 'attack_move' ? 'rgba(198, 92, 86, 0.78)' : 'rgba(218, 192, 108, 0.72)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        ctx.moveTo(sq.x, sq.y);
        ctx.lineTo(sq.targetX, sq.targetY);
        ctx.stroke();
        ctx.restore();
      }

      this.drawSquad(ctx, sq, engine.time);
    }

    // 11. Vehicles
    for (const v of engine.vehicles) {
      if (!inView(v.x, v.y, 80)) continue;
      const visible = v.team === 'player' || engine.isVisibleTo('player', v.x, v.y);
      if (!visible) continue;

      if (v.selected && v.team === 'player' && v.isMoving) {
        ctx.save();
        ctx.strokeStyle =
          v.order === 'attack_move' ? 'rgba(198, 92, 86, 0.78)' : 'rgba(218, 192, 108, 0.75)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(v.x, v.y);
        ctx.lineTo(v.targetX, v.targetY);
        ctx.stroke();
        ctx.restore();
      }

      this.drawVehicle(ctx, v, engine.time);
    }

    // 12. Trees & Palms
    for (const p of engine.props) {
      if (p.kind !== 'tree' && p.kind !== 'palm') continue;
      if (!inView(p.x, p.y, 70)) continue;
      this.drawTree(ctx, p.x, p.y, p.kind, p.scale, p.color, p.rotation);
    }

    // 13. Smokes, Projectiles & Particles
    for (const sm of engine.smokes) {
      if (!inView(sm.x, sm.y, sm.radius)) continue;
      const alpha = Math.min(0.68, (sm.life / sm.maxLife) * 0.8);
      ctx.fillStyle = `rgba(182, 184, 178, ${alpha * 0.45})`;
      ctx.beginPath();
      ctx.arc(sm.x, sm.y, sm.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(164, 166, 160, ${alpha * 0.55})`;
      ctx.beginPath();
      ctx.arc(sm.x - sm.radius * 0.12, sm.y - sm.radius * 0.08, sm.radius * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const pr of engine.projectiles) {
      if (!inView(pr.x, pr.y, 50)) continue;
      this.drawProjectile(ctx, pr, engine.time, engine.rainIntensity);
    }

    for (const pt of engine.particles) {
      if (!inView(pt.x, pt.y, 60)) continue;
      const t = 1 - pt.life / pt.maxLife;
      const r = pt.size + (pt.endSize - pt.size) * t;
      const a = pt.alpha * (1 - t);
      ctx.save();
      if (pt.kind === 'ring') {
        ctx.strokeStyle = pt.color;
        ctx.globalAlpha = a;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.stroke();
      } else if (pt.kind === 'splash') {
        // Water crown: expanding flat ring + bright droplet core
        ctx.strokeStyle = pt.color;
        ctx.globalAlpha = a;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y, Math.max(1.5, r), Math.max(1, r * 0.45), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#d7e6e8';
        ctx.globalAlpha = a * 0.8;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y - r * 0.35, Math.max(0.8, r * 0.22), 0, Math.PI * 2);
        ctx.fill();
      } else if (pt.kind === 'mud') {
        // Heavy mud clod: dark blob, no soft dust halo
        ctx.fillStyle = pt.color;
        ctx.globalAlpha = Math.min(1, a * 1.3);
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y, Math.max(1, r * 0.8), Math.max(0.8, r * 0.55), 0.4, 0, Math.PI * 2);
        ctx.fill();
      } else if (pt.kind === 'spark') {
        // Crisp 4-point muzzle/impact flash
        ctx.translate(pt.x, pt.y);
        ctx.globalAlpha = Math.min(1, a * 1.15);
        ctx.fillStyle = '#ea580c';
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(1.5, r * 0.9), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        const spike = Math.max(2.5, r * 1.65);
        ctx.beginPath();
        ctx.moveTo(-spike, 0);
        ctx.lineTo(0, -spike * 0.38);
        ctx.lineTo(spike, 0);
        ctx.lineTo(0, spike * 0.38);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, -spike);
        ctx.lineTo(spike * 0.38, 0);
        ctx.lineTo(0, spike);
        ctx.lineTo(-spike * 0.38, 0);
        ctx.closePath();
        ctx.fill();
      } else if (pt.kind === 'explosion') {
        ctx.globalAlpha = a * 0.45;
        ctx.fillStyle = '#241e19';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(2, r * 1.18), 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = a;
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(1.5, r * 0.72), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(1, r * 0.34), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = pt.color;
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(1, r), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 14. FPV Drones & Aircraft
    for (const drone of engine.fpvDrones) {
      if (!inView(drone.x, drone.y, 70)) continue;
      const visible = drone.team === 'player' || engine.isVisibleTo('player', drone.x, drone.y);
      if (!visible) continue;
      this.drawFpvDrone(ctx, drone, engine.time);
    }

    for (const air of engine.aircraft) {
      this.drawAircraft(ctx, air, engine.time);
    }

    // 15. Soft Blurred Fog of War Layer
    this.drawFogOfWar(ctx, engine);

    // 16. Building Placement Ghost & Trench Draw Preview
    if (placement) {
      this.drawPlacementGhost(ctx, placement, engine);
    }
    if (trenchPreview) {
      this.drawTrenchPreview(ctx, trenchPreview, engine);
    }

    // 17. Air Call-in Reticle
    if (airTargeting) {
      const fac = FACTIONS[engine.config.playerFaction];
      const spec = fac.aircraft.find((a) => a.id === airTargeting.aircraftId);
      if (spec) {
        ctx.save();
        ctx.strokeStyle = 'rgba(218, 192, 108, 0.85)';
        ctx.lineWidth = 2.0;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(airTargeting.x, airTargeting.y, spec.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(186, 162, 88, 0.12)';
        ctx.fill();
        ctx.restore();
      }
    }

    // 18. Late-afternoon / Dusk / Night & Rain atmosphere (world space)
    this.drawAtmosphere(ctx, engine, cam, width, height);

    ctx.restore();

    // 19. Soft Late-Afternoon World Edge Vignette (screen space, before HUD)
    this.drawVignette(ctx, width, height);

    // 20. Screen-space Drag Selection Box
    if (dragBox.active) {
      const rx = Math.min(dragBox.startX, dragBox.endX);
      const ry = Math.min(dragBox.startY, dragBox.endY);
      const rw = Math.abs(dragBox.endX - dragBox.startX);
      const rh = Math.abs(dragBox.endY - dragBox.startY);
      ctx.save();
      ctx.fillStyle = 'rgba(232, 224, 198, 0.08)';
      ctx.strokeStyle = 'rgba(232, 224, 198, 0.78)';
      ctx.lineWidth = 1.4;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }
  }

  /** One crater painted per (radius bucket, variant): scorched irregular rim,
   *  dark bowl offset toward the light, ejecta streaks thrown outward. */
  private getCraterSprite(radius: number, x: number, y: number): HTMLCanvasElement {
    const bucket = Math.max(8, Math.round(radius / 6) * 6);
    const variant = Math.abs(Math.floor(x * 0.37 + y * 0.73)) % 3;
    const key = `${bucket}:${variant}`;
    const cached = this.craterSpriteCache.get(key);
    if (cached) return cached;
    const pad = bucket * 0.85;
    const c = document.createElement('canvas');
    c.width = Math.ceil((bucket + pad) * 2);
    c.height = Math.ceil((bucket * 0.82 + pad) * 2);
    const g = c.getContext('2d');
    if (g) {
      const cx = c.width * 0.5;
      const cy = c.height * 0.5;
      const seed = 4000 + variant * 101 + bucket;
      // Ejecta streaks
      g.strokeStyle = 'rgba(96, 76, 50, 0.5)';
      g.lineCap = 'round';
      for (let i = 0; i < 11; i++) {
        const a = this.hash01(seed + i * 13) * Math.PI * 2;
        const r0 = bucket * (0.95 + this.hash01(seed + i * 29) * 0.25);
        const r1 = r0 + bucket * (0.35 + this.hash01(seed + i * 43) * 0.55);
        g.lineWidth = 1.6 + this.hash01(seed + i * 7) * 2.4;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 0.82);
        g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1 * 0.82);
        g.stroke();
      }
      // Raised rim (lit NW lip, shadowed SE lip)
      g.fillStyle = 'rgba(104, 84, 56, 0.85)';
      this.blobPath(g, cx, cy, bucket * 1.14, bucket * 0.94, seed, 0.3);
      g.fill();
      g.fillStyle = 'rgba(58, 44, 28, 0.92)';
      this.blobPath(g, cx + bucket * 0.06, cy + bucket * 0.08, bucket * 0.98, bucket * 0.8, seed + 3, 0.3);
      g.fill();
      // Bowl
      g.fillStyle = 'rgba(24, 19, 13, 0.94)';
      this.blobPath(g, cx + bucket * 0.1, cy + bucket * 0.13, bucket * 0.62, bucket * 0.5, seed + 6, 0.36);
      g.fill();
      g.strokeStyle = 'rgba(150, 124, 84, 0.55)';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(cx, cy, bucket * 0.92, Math.PI * 0.95, Math.PI * 1.55);
      g.stroke();
      // Scattered clods
      g.fillStyle = 'rgba(70, 54, 34, 0.9)';
      for (let i = 0; i < 9; i++) {
        const a = this.hash01(seed + 200 + i * 19) * Math.PI * 2;
        const rr = bucket * (1.05 + this.hash01(seed + 300 + i * 23) * 0.6);
        const sz = 2 + this.hash01(seed + 400 + i) * 3.4;
        g.fillRect(cx + Math.cos(a) * rr - sz * 0.5, cy + Math.sin(a) * rr * 0.82 - sz * 0.35, sz, sz * 0.7);
      }
    }
    this.craterSpriteCache.set(key, c);
    return c;
  }

  private drawRiverRipples(ctx: CanvasRenderingContext2D, time: number, cam: CameraState, viewHalfH: number) {
    ctx.save();
    ctx.lineCap = 'round';
    const minY = Math.max(40, Math.floor((cam.y - viewHalfH) / 60) * 60);
    const maxY = Math.min(WORLD_HEIGHT - 40, cam.y + viewHalfH);
    for (let y = minY; y <= maxY; y += 55) {
      const cx = getRiverCenterX(y);
      const rx = cx + Math.sin(y * 0.05 + time * 1.4) * 24;
      const offset = (time * 26 + y) % 55;
      // Current streaks
      ctx.strokeStyle = 'rgba(162, 186, 188, 0.2)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(rx - 12, y + offset - 24);
      ctx.lineTo(rx - 7, y + offset - 8);
      ctx.stroke();
      // Warm sun glints dancing on the NW lane
      const glint = 0.5 + 0.5 * Math.sin(time * 2.6 + y * 0.11);
      ctx.strokeStyle = `rgba(240, 198, 120, ${0.08 + glint * 0.16})`;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(cx - RIVER_WIDTH * 0.22 + Math.sin(y * 0.07 + time) * 7, y + offset - 30);
      ctx.lineTo(cx - RIVER_WIDTH * 0.2 + Math.sin(y * 0.07 + time) * 7, y + offset - 17);
      ctx.stroke();
      // Foam lapping both banks
      ctx.strokeStyle = 'rgba(202, 216, 208, 0.18)';
      ctx.lineWidth = 1.4;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(cx + side * (RIVER_WIDTH * 0.5 - 6), y + offset - 26);
        ctx.lineTo(cx + side * (RIVER_WIDTH * 0.5 - 9), y + offset - 12);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawBarricade(ctx: CanvasRenderingContext2D, x: number, y: number, rotation: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);

    // Cast shadow falls SE in world space, not along the barricade
    this.castShadowRect(ctx, -27, -8, 54, 16, 11, rotation, 0.42);

    // Subtle barbed wire coil in front
    ctx.strokeStyle = 'rgba(176, 182, 180, 0.42)';
    ctx.lineWidth = 0.9;
    for (let wx = -22; wx <= 22; wx += 7) {
      ctx.beginPath();
      ctx.arc(wx, -8, 3.2, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Staggered sandbags
    ctx.fillStyle = '#8b7b5f';
    ctx.strokeStyle = '#383024';
    ctx.lineWidth = 1.0;
    ctx.fillRect(-26, -6, 13, 9);
    ctx.fillStyle = 'rgba(226, 208, 170, 0.5)';
    ctx.fillRect(-26, -6, 13, 2.2);
    ctx.fillRect(11, -5, 14, 2.2);
    ctx.fillRect(-13, 2, 12, 2);
    ctx.fillStyle = '#8b7b5f';
    ctx.strokeRect(-26, -6, 13, 9);
    ctx.fillRect(11, -5, 14, 9);
    ctx.strokeRect(11, -5, 14, 9);
    ctx.fillRect(-13, 2, 12, 8);
    ctx.strokeRect(-13, 2, 12, 8);

    // Olive & rusty steel oil drums
    ctx.fillStyle = '#475237';
    ctx.strokeStyle = '#181a14';
    ctx.beginPath();
    ctx.arc(-16, 2, 5.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#7c3627';
    ctx.beginPath();
    ctx.arc(19, 2, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Stacked rubber tires (dark ring + rim hole)
    for (const [tx, ty, tr] of [
      [-2, -1, 6.2],
      [6, 1, 5.6],
      [1, 3, 5.4],
    ]) {
      ctx.fillStyle = '#1f2120';
      ctx.strokeStyle = '#0d0e0d';
      ctx.beginPath();
      ctx.arc(tx, ty, tr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#383a36';
      ctx.beginPath();
      ctx.arc(tx, ty, tr * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawPropCar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    rotation: number,
    wreck: boolean,
    color: string
  ) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    // Long SE cast shadow in world space, whatever the parked heading
    this.castShadowRect(ctx, -14, -8, 28, 16, 9, rotation, 0.44);

    // Tires
    ctx.fillStyle = '#171717';
    ctx.fillRect(-11, -9, 6, 18);
    ctx.fillRect(5, -9, 6, 18);

    // Body with shaded south flank (same NW sun as the buildings)
    ctx.fillStyle = wreck ? '#45413c' : color;
    ctx.strokeStyle = '#171815';
    ctx.lineWidth = 1.1;
    ctx.fillRect(-14, -8, 28, 16);
    ctx.strokeRect(-14, -8, 28, 16);
    ctx.fillStyle = 'rgba(14, 13, 11, 0.34)';
    ctx.fillRect(-14, 4.5, 28, 3.5);
    ctx.fillStyle = 'rgba(255, 250, 235, 0.16)';
    ctx.fillRect(-14, -8, 28, 2);
    // Headlights / taillights
    ctx.fillStyle = wreck ? '#3a3630' : '#e8dfae';
    ctx.fillRect(12.6, -6.4, 1.8, 3.2);
    ctx.fillRect(12.6, 3.2, 1.8, 3.2);
    ctx.fillStyle = wreck ? '#33251f' : '#8c3226';
    ctx.fillRect(-14.4, -6.4, 1.6, 3.2);
    ctx.fillRect(-14.4, 3.2, 1.6, 3.2);

    // Windshield + Cabin roof
    ctx.fillStyle = wreck ? '#181818' : '#35404a';
    ctx.fillRect(-6, -6, 14, 12);
    ctx.fillStyle = wreck ? '#2c2926' : color;
    ctx.fillRect(-4, -5, 8, 10);

    if (wreck) {
      ctx.fillStyle = 'rgba(15, 14, 12, 0.6)';
      this.blobPath(ctx, 4, 0, 7.5, 6, Math.abs(Math.floor(x + y)), 0.42);
      ctx.fill();
      ctx.fillStyle = 'rgba(122, 72, 40, 0.65)';
      this.blobPath(ctx, -8, 3, 5, 3.4, Math.abs(Math.floor(x * 2 + y)), 0.42);
      ctx.fill();
      // Sprung-open door
      ctx.strokeStyle = '#2c2926';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-2, 8);
      ctx.lineTo(-7, 13.5);
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(190, 212, 220, 0.4)';
      ctx.fillRect(-5, -5.4, 5, 3);
    }
    ctx.restore();
  }

  private drawLampPole(ctx: CanvasRenderingContext2D, x: number, y: number, rotation: number, isNight: boolean) {
    ctx.save();
    ctx.translate(x, y);
    // Projected shadow falls SE in world space, whatever the arm direction:
    // a long raking pole shadow with the lamp head's blob at its end.
    ctx.strokeStyle = 'rgba(12, 11, 8, 0.2)';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(2, 3);
    ctx.lineTo(20, 27);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(12, 11, 8, 0.38)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(19, 26);
    ctx.stroke();
    ctx.fillStyle = 'rgba(12, 11, 8, 0.34)';
    ctx.beginPath();
    ctx.ellipse(21, 28, 5, 3.4, 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(rotation);

    // Concrete pole base + vertical post + street arm
    ctx.fillStyle = '#4f524e';
    ctx.beginPath();
    ctx.arc(0, 0, 2.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#6f736e';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -14);
    ctx.lineTo(8, -14);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(232, 216, 182, 0.55)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-0.8, 0);
    ctx.lineTo(-0.8, -14);
    ctx.stroke();

    ctx.fillStyle = isNight ? '#fde68a' : '#b7b9b0';
    ctx.fillRect(6, -15.5, 4, 2.8);
    ctx.restore();
  }

  private drawCrates(ctx: CanvasRenderingContext2D, x: number, y: number, rotation: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    this.castShadowRect(ctx, -11, -7, 23, 15, 8, rotation, 0.42);

    ctx.fillStyle = '#6b5336';
    ctx.strokeStyle = '#261d12';
    ctx.lineWidth = 1;
    ctx.fillRect(-11, -7, 11, 9);
    ctx.strokeRect(-11, -7, 11, 9);

    ctx.fillStyle = '#485437';
    ctx.fillRect(1, -6, 10, 9);
    ctx.strokeRect(1, -6, 10, 9);

    ctx.fillStyle = '#7d623f';
    ctx.fillRect(-6, -2, 10, 8);
    ctx.strokeRect(-6, -2, 10, 8);
    // Lit top edges + shaded SE faces sell the stack's height
    ctx.fillStyle = 'rgba(230, 212, 172, 0.45)';
    ctx.fillRect(-11, -7, 11, 1.8);
    ctx.fillRect(1, -6, 10, 1.8);
    ctx.fillRect(-6, -2, 10, 1.8);
    ctx.fillStyle = 'rgba(16, 13, 9, 0.34)';
    ctx.fillRect(-11, 0.4, 11, 1.6);
    ctx.fillRect(9.4, -6, 1.6, 9);
    ctx.fillRect(2.4, -2, 1.6, 8);
    ctx.restore();
  }

  private drawFence(ctx: CanvasRenderingContext2D, x: number, y: number, rotation: number, scale: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    // mapGen passes fence scale as an absolute length in world units.
    const len = scale > 3 ? scale : 36 * scale;
    // Fence shadow rakes SE in world space (offset rotated into local frame)
    const shCos = Math.cos(-rotation);
    const shSin = Math.sin(-rotation);
    const shX = 7 * SHADOW_DX * shCos - 7 * SHADOW_DY * shSin;
    const shY = 7 * SHADOW_DX * shSin + 7 * SHADOW_DY * shCos;
    ctx.strokeStyle = 'rgba(12, 11, 8, 0.32)';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-len * 0.5 + shX, shY);
    ctx.lineTo(len * 0.5 + shX, shY);
    ctx.stroke();

    ctx.strokeStyle = '#5c4630';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-len * 0.5, -1);
    ctx.lineTo(len * 0.5, -1);
    ctx.moveTo(-len * 0.5, 2);
    ctx.lineTo(len * 0.5, 2);
    ctx.stroke();

    ctx.fillStyle = '#3a2b1c';
    for (let fx = -len * 0.5; fx <= len * 0.5; fx += 9) {
      ctx.fillRect(fx - 1.2, -3.5, 2.4, 7);
    }
    ctx.restore();
  }

  private drawHarvester(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, time: number) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    this.castShadowRect(ctx, -16, -12, 37, 24, 11, angle, 0.42);

    // Wheels
    ctx.fillStyle = '#181816';
    ctx.fillRect(-12, -12, 8, 24);
    ctx.fillRect(2, -12, 8, 24);

    // Header reel
    ctx.fillStyle = '#9c591f';
    ctx.fillRect(14, -14, 7, 28);
    ctx.fillStyle = '#b98b2e';
    const reelShift = Math.sin(time * 12) * 3;
    ctx.fillRect(16, -12 + reelShift, 3, 24 - Math.abs(reelShift));

    // Body
    ctx.fillStyle = '#38572d';
    ctx.strokeStyle = '#141812';
    ctx.lineWidth = 1.2;
    ctx.fillRect(-16, -10, 30, 20);
    ctx.strokeRect(-16, -10, 30, 20);
    ctx.fillStyle = '#242d35';
    ctx.fillRect(2, -7, 9, 14);
    ctx.fillStyle = 'rgba(230, 214, 176, 0.4)';
    ctx.fillRect(-16, -10, 30, 2);
    ctx.fillStyle = 'rgba(14, 13, 10, 0.32)';
    ctx.fillRect(-16, 7.4, 30, 2.6);
    ctx.restore();
  }

  private drawSupplyTruck(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    cargo: number,
    maxCargo: number,
    hp: number,
    maxHp: number
  ) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    this.castShadowRect(ctx, -15, -9, 30, 18, 10, angle, 0.44);

    // Wheels
    ctx.fillStyle = '#181917';
    ctx.fillRect(-12, -10, 7, 20);
    ctx.fillRect(6, -10, 7, 20);

    // Cargo bed
    ctx.fillStyle = '#4e4a41';
    ctx.strokeStyle = '#161813';
    ctx.lineWidth = 1.1;
    ctx.fillRect(-15, -8, 20, 16);
    ctx.strokeRect(-15, -8, 20, 16);
    if (cargo > 2) {
      const fillRatio = Math.min(1, cargo / maxCargo);
      ctx.fillStyle = '#b68e34';
      ctx.fillRect(-13, -6, 16 * fillRatio, 12);
    }

    // Cab
    ctx.fillStyle = '#4c573f';
    ctx.fillRect(5, -7, 10, 14);
    ctx.strokeRect(5, -7, 10, 14);
    ctx.fillStyle = '#2a333c';
    ctx.fillRect(10, -5, 4, 10);
    // Cab shadow spilling SE across the cargo bed + lit NW edges
    ctx.fillStyle = 'rgba(14, 13, 10, 0.3)';
    ctx.fillRect(1, -4, 5, 12);
    ctx.fillStyle = 'rgba(230, 214, 176, 0.38)';
    ctx.fillRect(-15, -8, 20, 1.8);
    ctx.fillRect(5, -7, 10, 1.8);
    ctx.restore();

    if (hp < maxHp) {
      this.drawMiniBar(ctx, x, y - 16, 26, hp / maxHp, '#d4af45');
    }
  }

  // --- Round D: consistent high-camera perspective for urban buildings ---
  // Sun from the NW: the roof sits on the NW of the footprint, the south and
  // east facades show as shaded bands (east darker), shadow falls to the SE.
  // Footprint and garrison rules are untouched; only the painting changed.
  private urbanFacade(ub: UrbanBuilding): { facadeH: number; eastW: number } {
    return {
      facadeH: ub.kind === 'apartamento' ? 24 : ub.kind === 'casa' ? 14 : 16,
      eastW: ub.kind === 'apartamento' ? 13 : 10,
    };
  }

  /** Window/door openings in building-local coords, shared by the static
   *  painter and the dynamic garrison figures so they always line up. */
  private urbanOpenings(ub: UrbanBuilding): Array<{ x: number; y: number; side: 'south' | 'east' | 'door' }> {
    const hw = ub.width * 0.5;
    const hh = ub.height * 0.5;
    const { facadeH, eastW } = this.urbanFacade(ub);
    const out: Array<{ x: number; y: number; side: 'south' | 'east' | 'door' }> = [];
    const cols = Math.max(2, Math.floor((ub.width - eastW) / 20));
    for (let i = 0; i < cols; i++) {
      const x = -hw + ((i + 0.5) * (ub.width - eastW)) / cols;
      if (Math.abs(x) < 9) continue; // centre bay is the door
      out.push({ x, y: hh - facadeH * 0.42, side: 'south' });
    }
    const eastRows = Math.max(1, Math.floor((ub.height - facadeH) / 24));
    for (let i = 0; i < eastRows; i++) {
      const y = -hh + ((i + 0.5) * (ub.height - facadeH)) / eastRows;
      out.push({ x: hw - eastW * 0.5, y, side: 'east' });
    }
    out.push({ x: 0, y: hh - facadeH * 0.5, side: 'door' });
    return out;
  }

  /** Storeys as shadow height: apartamento towers throw the longest shade. */
  private urbanShadowHeight(ub: UrbanBuilding): number {
    switch (ub.kind) {
      case 'apartamento':
        return 48;
      case 'igreja':
        return 42;
      case 'mercado':
      case 'escola':
        return 34;
      case 'posto_saude':
        return 30;
      case 'praca':
        return 5;
      default:
        return 26;
    }
  }

  private getUrbanSprite(ub: UrbanBuilding, roofAlpha: number): HTMLCanvasElement {
    const key = `${ub.id}:${ub.damageState}:${roofAlpha}`;
    const cached = this.urbanSpriteCache.get(key);
    if (cached) return cached;
    if (this.urbanSpriteCache.size > 320) this.urbanSpriteCache.clear();
    const padL = 10;
    const padT = 20;
    const shadowH = this.urbanShadowHeight(ub);
    const c = document.createElement('canvas');
    c.width = Math.ceil(ub.width + padL + shadowH * SHADOW_DX + 16);
    c.height = Math.ceil(ub.height + padT + shadowH * SHADOW_DY + 16);
    const g = c.getContext('2d');
    if (g) {
      g.translate(padL + ub.width * 0.5, padT + ub.height * 0.5);
      this.paintUrbanBody(g, ub, roofAlpha);
    }
    this.urbanSpriteCache.set(key, c);
    return c;
  }

  private drawUrbanBuilding(ctx: CanvasRenderingContext2D, ub: UrbanBuilding, engine: RTSGameEngine) {
    const hw = ub.width * 0.5;
    const hh = ub.height * 0.5;
    const garrisonSquads = ub.garrisonSquadIds
      .map((id) => engine.squads.find((s) => s.id === id))
      .filter((s): s is Squad => !!s);
    const garrisonSquad = garrisonSquads[0];
    const occupiedVisible =
      !!garrisonSquad && (garrisonSquad.team === 'player' || engine.isVisibleTo('player', ub.x, ub.y));
    const selected = garrisonSquads.some((s) => s.selected && s.team === 'player');
    // Roof cutaway: occupied buildings show their interior, a selected
    // garrison cuts deeper. Unseen enemy occupation stays opaque.
    const roofAlpha = selected ? 0.22 : garrisonSquad?.team === 'player' ? 0.34 : occupiedVisible ? 0.55 : 1;

    const sprite = this.getUrbanSprite(ub, roofAlpha);
    ctx.drawImage(sprite, ub.x - hw - 10, ub.y - hh - 20);

    ctx.save();
    ctx.translate(ub.x, ub.y);

    if (selected) this.drawSelectionBrackets(ctx, ub.width + 10, ub.height + 10);

    // Door stands open while a squad files in or out through it.
    const transitioning = engine.squads.some(
      (s) =>
        (s.targetBuildingId === ub.id && s.garrisonTransition === 'entering') ||
        (s.garrisonId === ub.id && s.garrisonTransition === 'exiting')
    );
    if (transitioning && ub.kind !== 'praca' && ub.damageState !== 'ruina') {
      const { facadeH } = this.urbanFacade(ub);
      ctx.fillStyle = '#140f0a';
      ctx.fillRect(-4.5, hh - facadeH + 2, 9, facadeH - 2);
    }

    // Garrison figures in the openings, rifles following each soldier's aim,
    // muzzle flash on the recoil peak. Extra soldiers show as silhouettes
    // inside the cutaway roof.
    if (occupiedVisible && garrisonSquad && ub.damageState !== 'ruina') {
      const alive = garrisonSquad.soldiers.filter((s) => s.state === 'alive');
      const openings = this.urbanOpenings(ub);
      const uniform =
        garrisonSquad.faction === 'rebel' ? '#5e503d' : FACTIONS[garrisonSquad.faction].uniformColor;
      alive.forEach((sol, i) => {
        const helmet =
          sol.role === 'medico'
            ? '#dce0e2'
            : sol.role === 'engenheiro'
            ? '#cf9728'
            : garrisonSquad.faction === 'rebel'
            ? '#493c2c'
            : FACTIONS[garrisonSquad.faction].helmetColor;
        const op = openings[i];
        if (!op) {
          if (roofAlpha < 1) {
            ctx.fillStyle = 'rgba(20, 20, 16, 0.75)';
            ctx.beginPath();
            ctx.arc(sol.x - ub.x, sol.y - ub.y, 3.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = helmet;
            ctx.beginPath();
            ctx.arc(sol.x - ub.x, sol.y - ub.y - 0.6, 2.5, Math.PI, Math.PI * 2);
            ctx.fill();
          }
          return;
        }
        // Round H: torso + vest + helmet filling the opening, weapon by role
        // (same silhouettes as the field soldiers, cropped by the window)
        ctx.fillStyle = '#101208';
        ctx.beginPath();
        ctx.roundRect(op.x - 4.1, op.y - 1.1, 8.2, 6.6, 1.8);
        ctx.fill();
        ctx.fillStyle = sol.role === 'medico' ? '#c9cfc9' : uniform;
        ctx.beginPath();
        ctx.roundRect(op.x - 3.6, op.y - 0.7, 7.2, 6.0, 1.5);
        ctx.fill();
        ctx.fillStyle = 'rgba(20,24,16,0.75)';
        ctx.fillRect(op.x - 1.1, op.y - 0.2, 4.4, 4.6); // plate carrier
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        for (let pI = 0; pI < 3; pI++) ctx.fillRect(op.x - 0.7 + pI * 1.45, op.y + 1.6, 1.15, 2.3);
        if (garrisonSquad.faction === 'brasil' && sol.role !== 'medico') {
          ctx.fillStyle = '#2f6d34';
          ctx.fillRect(op.x - 3.5, op.y - 0.5, 2.5, 1.7);
          ctx.fillStyle = '#d4b038';
          ctx.fillRect(op.x - 3.0, op.y - 0.2, 1.5, 1.1);
        }
        ctx.fillStyle = sol.skinTone || '#8b6a4e';
        ctx.beginPath();
        ctx.arc(op.x + 0.3, op.y - 2.9, 2.55, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = helmet;
        ctx.strokeStyle = '#101208';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(op.x, op.y - 3.6, 3.45, Math.PI * 0.94, Math.PI * 2.06);
        ctx.lineTo(op.x + 3.3, op.y - 3.0);
        ctx.lineTo(op.x - 3.3, op.y - 3.0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(op.x - 3.35, op.y - 3.45, 6.7, 0.85);
        if (sol.role === 'medico') {
          ctx.fillStyle = '#b01e1e';
          ctx.fillRect(op.x - 0.55, op.y - 6.9, 1.1, 2.4);
          ctx.fillRect(op.x - 1.2, op.y - 6.25, 2.4, 1.1);
        } else if (sol.role === 'fpv') {
          ctx.fillStyle = '#22252a';
          ctx.fillRect(op.x + 0.7, op.y - 4.3, 2.7, 1.8); // goggles
        }
        // Weapon along the soldier's real aim (y squashed by the high camera),
        // painted with the same drawWeapon as the field so MG/sniper/AT read
        // from the window too; bipod rests on the sill.
        const aimX = Math.cos(sol.angle);
        const aimY = Math.sin(sol.angle) * 0.62;
        const theta = Math.atan2(aimY, aimX);
        const gunX = op.x + aimX * 1.2;
        const gunY = op.y + 1.1 + aimY * 1.2;
        ctx.save();
        ctx.translate(gunX, gunY);
        ctx.rotate(theta);
        if (aimX < 0) ctx.scale(1, -1);
        ctx.scale(0.92, 0.92);
        const gunLen = this.drawWeapon(ctx, sol, {
          bipod: sol.role === 'mg' || sol.role === 'sniper',
          magDrop: 0,
          detail: this.currentZoom >= 0.42,
          backblast: sol.recoilTimer > 0.09,
        }) * 0.92;
        ctx.restore();
        const tipX = gunX + Math.cos(theta) * gunLen;
        const tipY = gunY + Math.sin(theta) * gunLen;
        if (sol.recoilTimer > 0.085) {
          ctx.fillStyle = 'rgba(245,158,11,0.92)';
          ctx.beginPath();
          ctx.arc(tipX, tipY, 2.9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fef3c7';
          ctx.beginPath();
          ctx.arc(tipX, tipY, 1.35, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }

    // Damaged: lightweight rising smoke (no shadowBlur, no allocation)
    if (ub.damageState === 'danificado') {
      for (let i = 0; i < 3; i++) {
        const phase = (engine.time * 0.45 + ub.id * 0.31 + i * 0.33) % 1;
        const sx = -6 + Math.sin(engine.time * 1.4 + i * 2) * 5 + phase * 12;
        const sy = -8 - phase * 28;
        ctx.fillStyle = `rgba(54, 52, 48, ${(1 - phase) * 0.42})`;
        ctx.beginPath();
        ctx.arc(sx, sy, 5 + phase * 10, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Occupation badge at the NW corner: house glyph + alive count, team
    // colour, cream edge when the garrison is selected. Never covers the roof.
    if (occupiedVisible && garrisonSquad) {
      const aliveCount = garrisonSquads.reduce(
        (acc, s) => acc + s.soldiers.filter((sol) => sol.state === 'alive').length,
        0
      );
      const bx = -hw - 2;
      const by = -hh - 19;
      ctx.fillStyle =
        garrisonSquad.team === 'player' ? '#365e8c' : garrisonSquad.team === 'enemy' ? '#8f2d2d' : '#9c6e26';
      ctx.fillRect(bx, by, 32, 16);
      ctx.strokeStyle = selected ? '#f0d98c' : '#e5e0d0';
      ctx.lineWidth = selected ? 1.8 : 1.1;
      ctx.strokeRect(bx, by, 32, 16);
      ctx.strokeStyle = '#f5f2e8';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(bx + 4, by + 8);
      ctx.lineTo(bx + 9, by + 3.5);
      ctx.lineTo(bx + 14, by + 8);
      ctx.moveTo(bx + 6, by + 7);
      ctx.lineTo(bx + 6, by + 12.5);
      ctx.lineTo(bx + 12, by + 12.5);
      ctx.lineTo(bx + 12, by + 7);
      ctx.stroke();
      ctx.fillStyle = '#f5f2e8';
      ctx.font = 'bold 11px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${aliveCount}`, bx + 23, by + 8.5);
    }

    ctx.restore();
  }

  /** Static building body in local coords (origin = footprint centre). */
  private paintUrbanBody(ctx: CanvasRenderingContext2D, ub: UrbanBuilding, roofAlpha: number) {
    const hw = ub.width * 0.5;
    const hh = ub.height * 0.5;
    const damaged = ub.damageState === 'danificado';
    const h01 = (n: number) => this.hash01(ub.id * 101 + n);

    if (ub.kind === 'praca') {
      this.castShadowRect(ctx, -hw, -hh, ub.width, ub.height, 5, 0, 0.36);
      ctx.fillStyle = '#62635e';
      ctx.fillRect(-hw, -hh, ub.width, ub.height);
      ctx.strokeStyle = 'rgba(34, 35, 32, 0.5)';
      ctx.lineWidth = 1;
      for (let gx = -hw + 16; gx < hw; gx += 16) {
        ctx.beginPath();
        ctx.moveTo(gx, -hh);
        ctx.lineTo(gx, hh);
        ctx.stroke();
      }
      for (let gy = -hh + 16; gy < hh; gy += 16) {
        ctx.beginPath();
        ctx.moveTo(-hw, gy);
        ctx.lineTo(hw, gy);
        ctx.stroke();
      }
      // Grass quadrants with worn irregular edges, cross paths, fountain
      for (const [qx, qy] of [[-hw * 0.52, -hh * 0.52], [hw * 0.52, -hh * 0.52], [-hw * 0.52, hh * 0.52], [hw * 0.52, hh * 0.52]] as const) {
        ctx.fillStyle = '#435135';
        this.blobPath(ctx, qx, qy, hw * 0.36, hh * 0.36, ub.id * 7 + qx, 0.22);
        ctx.fill();
      }
      ctx.fillStyle = '#385866';
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#535652';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.fillStyle = 'rgba(190, 210, 210, 0.5)';
      ctx.beginPath();
      ctx.arc(-4, -4, 6, 0, Math.PI * 2);
      ctx.fill();
      // Benches + lamp posts with SE shadows
      ctx.fillStyle = '#5c4630';
      for (const [bx, by] of [[-26, 0], [26, 0], [0, -26], [0, 26]] as const) {
        ctx.fillRect(bx - 7, by - 2, 14, 4);
      }
      for (const [lx, ly] of [[-hw + 10, -hh + 10], [hw - 10, -hh + 10], [-hw + 10, hh - 10], [hw - 10, hh - 10]] as const) {
        ctx.strokeStyle = 'rgba(10, 10, 8, 0.4)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(lx + 11, ly + 13);
        ctx.stroke();
        ctx.fillStyle = '#4f524e';
        ctx.beginPath();
        ctx.arc(lx, ly, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = '#2c2d2a';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(-hw, -hh, ub.width, ub.height);
      return;
    }

    // Long extruded cast shadow to the SE, scaled by the building's height
    // (baked into the cached sprite, so it costs one blit per frame).
    this.castShadowRect(
      ctx,
      -hw,
      -hh,
      ub.width,
      ub.height,
      ub.damageState === 'ruina' ? 12 : this.urbanShadowHeight(ub),
      0,
      0.46
    );

    if (ub.damageState === 'ruina') {
      // Same footprint: slab, dark interior, S/E wall stubs with lit top edge
      ctx.fillStyle = '#55524c';
      ctx.fillRect(-hw, -hh, ub.width, ub.height);
      ctx.fillStyle = '#292622';
      ctx.fillRect(-hw + 5, -hh + 5, ub.width - 10, ub.height - 10);
      ctx.fillStyle = 'rgba(18, 16, 13, 0.65)';
      this.blobPath(ctx, -4, 2, hw * 0.55, hh * 0.5, ub.id * 13, 0.4);
      ctx.fill();
      const stub = (x: number, y: number, w: number, h: number) => {
        ctx.fillStyle = ub.wallColor;
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = 'rgba(30, 26, 20, 0.45)';
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = '#9a948a';
        ctx.fillRect(x, y, w, 2);
        ctx.strokeStyle = '#181714';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, w, h);
      };
      stub(-hw, hh - 6, ub.width * 0.42, 6);
      stub(6, hh - 6, ub.width * 0.36, 6);
      stub(hw - 6, -hh + 8, 6, ub.height * 0.4);
      stub(hw - 6, 8, 6, ub.height * 0.3);
      stub(-hw, -hh, ub.width * 0.5, 5);
      stub(-hw, -hh + 5, 5, ub.height * 0.42);
      // Rubble, charred beams, rebar, weeds reclaiming the slab
      for (let i = 0; i < 12; i++) {
        const rx = -hw + 8 + h01(i * 3) * (ub.width - 18);
        const ry = -hh + 8 + h01(i * 3 + 1) * (ub.height - 18);
        ctx.fillStyle = i % 3 === 0 ? '#7a746a' : i % 3 === 1 ? '#655f56' : '#4c463e';
        ctx.fillRect(rx, ry, 5 + h01(i * 3 + 2) * 9, 4 + h01(i + 40) * 6);
      }
      ctx.strokeStyle = '#3a2a1c';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-hw * 0.6, hh * 0.3);
      ctx.lineTo(hw * 0.25, -hh * 0.35);
      ctx.moveTo(-hw * 0.2, hh * 0.55);
      ctx.lineTo(hw * 0.55, -hh * 0.1);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(150, 90, 60, 0.8)';
      ctx.lineWidth = 1.1;
      for (let i = 0; i < 5; i++) {
        const rx = -hw + 10 + h01(80 + i) * (ub.width - 20);
        ctx.beginPath();
        ctx.moveTo(rx, hh - 6);
        ctx.lineTo(rx + (h01(90 + i) - 0.5) * 8, hh - 15 - h01(95 + i) * 7);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(110, 130, 70, 0.75)';
      for (let i = 0; i < 6; i++) {
        const wx = -hw + 8 + h01(120 + i) * (ub.width - 16);
        const wy = -hh + 8 + h01(130 + i) * (ub.height - 16);
        ctx.beginPath();
        ctx.moveTo(wx, wy);
        ctx.lineTo(wx - 2.4, wy - 5);
        ctx.moveTo(wx, wy);
        ctx.lineTo(wx + 2.2, wy - 4.4);
        ctx.stroke();
      }
      ctx.strokeStyle = '#181815';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(-hw, -hh, ub.width, ub.height);
      return;
    }

    const { facadeH, eastW } = this.urbanFacade(ub);
    const roofW = ub.width - eastW;
    const roofH = ub.height - facadeH;
    const southY = hh - facadeH;
    const eastX = hw - eastW;

    // Sidewalk apron
    ctx.fillStyle = '#5e5f5a';
    ctx.fillRect(-hw - 4, -hh - 4, ub.width + 8, ub.height + 8);
    ctx.strokeStyle = 'rgba(22, 22, 20, 0.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(-hw - 4, -hh - 4, ub.width + 8, ub.height + 8);

    // Walls: base colour everywhere, south in light shade, east darker
    ctx.fillStyle = ub.wallColor;
    ctx.fillRect(-hw, -hh, ub.width, ub.height);
    ctx.fillStyle = 'rgba(54, 48, 40, 0.2)';
    ctx.fillRect(-hw, -hh, ub.width, ub.height);
    ctx.fillStyle = 'rgba(24, 20, 16, 0.16)';
    ctx.fillRect(-hw, southY, ub.width, facadeH);
    ctx.fillStyle = 'rgba(18, 16, 13, 0.38)';
    ctx.fillRect(eastX, -hh, eastW, ub.height);
    // Damp grime at the foot of both facades + rain streaks + plaster patches
    ctx.fillStyle = 'rgba(32, 27, 22, 0.38)';
    ctx.fillRect(-hw, hh - 4, ub.width, 4);
    ctx.fillRect(hw - 3, -hh, 3, ub.height);
    ctx.fillStyle = 'rgba(40, 36, 30, 0.3)';
    for (let i = 0; i < 4; i++) {
      const sx = -hw + 6 + h01(10 + i) * (roofW - 14);
      ctx.fillRect(sx, southY + 1, 2.2, facadeH - 3);
    }
    if (h01(20) < 0.6) {
      ctx.fillStyle = 'rgba(150, 142, 128, 0.55)';
      ctx.fillRect(-hw + 5 + h01(21) * (roofW * 0.5), southY + 3, 9, facadeH - 7);
    }
    if (ub.kind === 'casa' && h01(22) < 0.45) {
      // Exposed brick where the render fell off
      const bx = hw - eastW - 16 - h01(23) * 14;
      ctx.fillStyle = '#7c4634';
      ctx.fillRect(bx, southY + 3, 11, facadeH - 6);
      ctx.strokeStyle = 'rgba(40, 24, 16, 0.6)';
      ctx.lineWidth = 0.7;
      for (let ly = southY + 6; ly < hh - 3; ly += 3) {
        ctx.beginPath();
        ctx.moveTo(bx, ly);
        ctx.lineTo(bx + 11, ly);
        ctx.stroke();
      }
    }

    // Interior floor + partitions, revealed by the cutaway roof
    if (roofAlpha < 1) {
      ctx.fillStyle = ub.kind === 'casa' ? '#6e5a42' : '#5d5a52';
      ctx.fillRect(-hw + 3, -hh + 3, roofW - 6, roofH - 6);
      ctx.strokeStyle = 'rgba(30, 26, 20, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-hw + roofW * 0.45, -hh + 3);
      ctx.lineTo(-hw + roofW * 0.45, -hh + roofH * 0.62);
      ctx.lineTo(-hw + 3, -hh + roofH * 0.62);
      ctx.moveTo(-hw + roofW * 0.45, -hh + roofH * 0.4);
      ctx.lineTo(eastX - 3, -hh + roofH * 0.4);
      ctx.stroke();
      ctx.fillStyle = 'rgba(44, 40, 34, 0.8)';
      ctx.fillRect(-hw + 7, -hh + 7, 15, 8); // bed / counter
      ctx.fillRect(eastX - 17, southY - 13, 11, 8); // table
      ctx.fillStyle = 'rgba(96, 84, 62, 0.9)';
      ctx.fillRect(-hw + roofW * 0.55, -hh + 8, 9, 6);
    }

    // --- South facade: door, windows, shutters/AC/balconies, signs ---
    const openings = this.urbanOpenings(ub);
    const winW = ub.kind === 'apartamento' ? 8 : 7;
    const winH = ub.kind === 'apartamento' ? 7 : 6;
    const paintWindow = (x: number, y: number, w: number, h: number, broken: boolean) => {
      ctx.fillStyle = '#cdc7b8';
      ctx.fillRect(x - w * 0.5 - 1, y - h * 0.5 - 1, w + 2, h + 2);
      ctx.fillStyle = broken ? '#100f0e' : '#2a3742';
      ctx.fillRect(x - w * 0.5, y - h * 0.5, w, h);
      if (!broken) {
        ctx.fillStyle = 'rgba(170, 196, 205, 0.35)';
        ctx.fillRect(x - w * 0.5 + 1, y - h * 0.5 + 1, w * 0.42, h * 0.4);
        ctx.strokeStyle = 'rgba(20, 22, 24, 0.7)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y - h * 0.5);
        ctx.lineTo(x, y + h * 0.5);
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#6a6a62';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(x - w * 0.5, y - h * 0.5);
        ctx.lineTo(x + w * 0.3, y + h * 0.2);
        ctx.lineTo(x + w * 0.5, y - h * 0.1);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(10, 10, 8, 0.35)';
      ctx.fillRect(x - w * 0.5 - 1, y + h * 0.5 + 1, w + 2, 1.6); // sill shadow
    };

    if (ub.kind === 'apartamento') {
      // Upper floor row (balconies on two bays) above the ground-floor row
      const cols = Math.max(2, Math.floor(roofW / 20));
      for (let i = 0; i < cols; i++) {
        const x = -hw + ((i + 0.5) * roofW) / cols;
        paintWindow(x, southY + 6, winW, winH, damaged && h01(30 + i) < 0.5);
        if (i % 2 === 0) {
          ctx.fillStyle = '#6c6e69';
          ctx.fillRect(x - 9, southY + 10, 18, 4);
          ctx.strokeStyle = '#252624';
          ctx.lineWidth = 1;
          ctx.strokeRect(x - 9, southY + 10, 18, 4);
          ctx.fillStyle = '#1f201d';
          for (let bx = x - 8; bx <= x + 8; bx += 3.2) ctx.fillRect(bx, southY + 7.5, 1.1, 3);
        } else if (h01(40 + i) < 0.7) {
          // Split AC unit under the window
          ctx.fillStyle = '#b9bcb6';
          ctx.fillRect(x - 4, southY + 10.5, 8, 4.5);
          ctx.strokeStyle = '#55584f';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(x - 4, southY + 10.5, 8, 4.5);
        }
      }
    }
    for (const op of openings) {
      if (op.side === 'south') {
        paintWindow(op.x, op.y, winW, winH, damaged && h01(50 + op.x) < 0.55);
        if (ub.kind === 'casa' && h01(60 + op.x) < 0.5) {
          ctx.fillStyle = 'rgba(70, 84, 66, 0.9)'; // wooden shutters
          ctx.fillRect(op.x - winW * 0.5 - 4, op.y - winH * 0.5 - 1, 3, winH + 2);
          ctx.fillRect(op.x + winW * 0.5 + 1, op.y - winH * 0.5 - 1, 3, winH + 2);
        }
      } else if (op.side === 'east') {
        paintWindow(op.x, op.y, 5, 7.5, damaged && h01(70 + op.y) < 0.55);
      }
    }
    // Sign bands / awnings for services
    if (ub.kind === 'mercado' || ub.kind === 'escola' || ub.kind === 'posto_saude') {
      ctx.fillStyle = ub.kind === 'mercado' ? '#7c2d2a' : ub.kind === 'escola' ? '#33526e' : '#d8d8d2';
      ctx.fillRect(-hw + 3, southY + 1, roofW - 6, 4.5);
      if (ub.kind === 'mercado') {
        ctx.fillStyle = 'rgba(232, 224, 200, 0.75)';
        for (let sx = -hw + 6; sx < eastX - 8; sx += 9) ctx.fillRect(sx, southY + 1, 4, 4.5);
      }
      if (ub.kind === 'posto_saude') {
        ctx.fillStyle = '#992222';
        ctx.fillRect(-1.6, southY + 1.4, 3.2, 3.8);
        ctx.fillRect(-2.8, southY + 2.6, 5.6, 1.4);
      }
    }
    if (ub.kind === 'igreja') {
      // Arched stained window over the door
      ctx.fillStyle = '#3d4a63';
      ctx.beginPath();
      ctx.arc(0, southY + 4.5, 4, Math.PI, 0);
      ctx.lineTo(4, southY + 10);
      ctx.lineTo(-4, southY + 10);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#cdc7b8';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Front door (centre bay, where the engine sends garrisons) + step
    const doorH = facadeH - 2;
    ctx.fillStyle = '#8a8478';
    ctx.fillRect(-6.5, hh - 2.5, 13, 2.5);
    ctx.fillStyle = '#3d281c';
    ctx.fillRect(-4.5, hh - doorH, 9, doorH);
    ctx.strokeStyle = '#1a1410';
    ctx.lineWidth = 1;
    ctx.strokeRect(-4.5, hh - doorH, 9, doorH);
    ctx.strokeStyle = 'rgba(20, 14, 10, 0.6)';
    ctx.beginPath();
    ctx.moveTo(0, hh - doorH);
    ctx.lineTo(0, hh);
    ctx.stroke();
    ctx.fillStyle = '#c9a84c';
    ctx.fillRect(2.4, hh - doorH * 0.52, 1.6, 1.6);
    if (ub.kind === 'casa' && h01(24) < 0.5) {
      // Varanda: porch slab over the door on two posts
      ctx.fillStyle = '#7e3b2b';
      ctx.fillRect(-12, southY + 1, 24, 5);
      ctx.fillStyle = 'rgba(20, 12, 8, 0.4)';
      ctx.fillRect(-12, southY + 5, 24, 1.6);
      ctx.fillStyle = '#4a3826';
      ctx.fillRect(-11, southY + 6, 2, facadeH - 6);
      ctx.fillRect(9, southY + 6, 2, facadeH - 6);
    }

    // --- Roof (NW of the footprint), semi-transparent in cutaway ---
    ctx.save();
    ctx.globalAlpha = roofAlpha;
    const rx = -hw;
    const ry = -hh;
    const eaveShadow = () => {
      ctx.fillStyle = 'rgba(12, 10, 8, 0.45)';
      ctx.fillRect(rx, southY - 2.5, roofW, 2.5);
      ctx.fillRect(eastX - 2.5, ry, 2.5, roofH);
    };
    const waterTankRound = (tx: number, ty: number, r: number) => {
      ctx.fillStyle = 'rgba(10, 10, 8, 0.35)';
      ctx.beginPath();
      ctx.ellipse(tx + 3, ty + 5, r, r * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1f4a63';
      ctx.fillRect(tx - r, ty, r * 2, r * 0.85);
      ctx.fillStyle = '#2c6284';
      ctx.beginPath();
      ctx.ellipse(tx, ty, r, r * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#183647';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = 'rgba(190, 215, 225, 0.35)';
      ctx.beginPath();
      ctx.ellipse(tx - r * 0.35, ty - r * 0.25, r * 0.4, r * 0.26, -0.4, 0, Math.PI * 2);
      ctx.fill();
    };
    const antenna = (ax: number, ay: number) => {
      ctx.strokeStyle = 'rgba(10, 10, 8, 0.35)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + 9, ay + 11);
      ctx.stroke();
      ctx.strokeStyle = '#9ca3af';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax, ay - 11);
      ctx.moveTo(ax - 4.5, ay - 9);
      ctx.lineTo(ax + 4.5, ay - 9);
      ctx.moveTo(ax - 3, ay - 6);
      ctx.lineTo(ax + 3, ay - 6);
      ctx.stroke();
    };

    if (ub.kind === 'casa' || ub.kind === 'igreja') {
      const ridgeY = ry + roofH * 0.46;
      ctx.fillStyle = ub.kind === 'igreja' ? '#8b4e38' : '#8b4330';
      ctx.fillRect(rx, ry, roofW, ridgeY - ry);
      ctx.fillStyle = ub.kind === 'igreja' ? '#6f3c2a' : '#6f3323';
      ctx.fillRect(rx, ridgeY, roofW, southY - ridgeY);
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, roofW, roofH);
      ctx.clip();
      ctx.strokeStyle = 'rgba(32, 14, 10, 0.34)';
      ctx.lineWidth = 1;
      for (let tx = rx + 5; tx < eastX; tx += 7) {
        ctx.beginPath();
        ctx.moveTo(tx, ry);
        ctx.lineTo(tx, southY);
        ctx.stroke();
      }
      // Weather stains running down the south slope
      ctx.fillStyle = 'rgba(40, 26, 18, 0.28)';
      for (let i = 0; i < 3; i++) {
        const sx = rx + 8 + h01(100 + i) * (roofW - 18);
        ctx.fillRect(sx, ridgeY + 2, 3.5, roofH * 0.4);
      }
      ctx.restore();
      ctx.strokeStyle = '#a3543d';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(rx, ridgeY);
      ctx.lineTo(eastX, ridgeY);
      ctx.stroke();
      if (ub.kind === 'casa') {
        waterTankRound(rx + roofW * (0.68 + h01(25) * 0.14), ry + roofH * 0.3, 6);
        antenna(rx + roofW * 0.22, ry + roofH * 0.34);
        if (h01(26) < 0.35) {
          // Rooftop solar panel
          const px = rx + roofW * 0.38;
          const py = ridgeY + 4;
          ctx.fillStyle = '#22384e';
          ctx.fillRect(px, py, 16, 10);
          ctx.strokeStyle = 'rgba(150, 180, 200, 0.55)';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(px, py, 16, 10);
          ctx.beginPath();
          ctx.moveTo(px + 8, py);
          ctx.lineTo(px + 8, py + 10);
          ctx.moveTo(px, py + 5);
          ctx.lineTo(px + 16, py + 5);
          ctx.stroke();
        }
      } else {
        // Church cross on the ridge
        ctx.fillStyle = '#d1ccc0';
        ctx.strokeStyle = 'rgba(30, 26, 20, 0.6)';
        ctx.lineWidth = 0.8;
        ctx.fillRect(-2.5, ridgeY - 13, 5, 17);
        ctx.strokeRect(-2.5, ridgeY - 13, 5, 17);
        ctx.fillRect(-7, ridgeY - 8, 14, 4);
        ctx.strokeRect(-7, ridgeY - 8, 14, 4);
      }
    } else {
      // Flat laje (apartamento / mercado / escola / posto) with parapet
      ctx.fillStyle = ub.kind === 'apartamento' ? '#5c5e5a' : ub.roofColor;
      ctx.fillRect(rx, ry, roofW, roofH);
      ctx.fillStyle = 'rgba(24, 22, 18, 0.22)';
      ctx.fillRect(rx, ry, roofW, roofH);
      if (ub.kind === 'mercado' || ub.kind === 'escola') {
        ctx.strokeStyle = 'rgba(18, 22, 26, 0.4)';
        ctx.lineWidth = 1;
        for (let ly = ry + 6; ly < southY; ly += 7) {
          ctx.beginPath();
          ctx.moveTo(rx, ly);
          ctx.lineTo(eastX, ly);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = '#3d3f3c';
      ctx.lineWidth = 2.4;
      ctx.strokeRect(rx + 2.5, ry + 2.5, roofW - 5, roofH - 5);
      ctx.fillStyle = 'rgba(28, 26, 23, 0.3)';
      this.blobPath(ctx, rx + roofW * 0.3, ry + roofH * 0.6, roofW * 0.22, roofH * 0.2, ub.id * 17, 0.4);
      ctx.fill();
      if (ub.kind === 'apartamento') {
        // Stair bulkhead, rectangular caixa d'agua, roof clothesline, AC boxes
        ctx.fillStyle = '#737570';
        ctx.fillRect(rx + roofW * 0.58, ry + 6, 15, 12);
        ctx.strokeStyle = '#3d3f3c';
        ctx.lineWidth = 1;
        ctx.strokeRect(rx + roofW * 0.58, ry + 6, 15, 12);
        ctx.fillStyle = '#295b78';
        ctx.fillRect(rx + 7, ry + 6, 15, 13);
        ctx.strokeStyle = '#18374a';
        ctx.strokeRect(rx + 7, ry + 6, 15, 13);
        ctx.fillStyle = 'rgba(190, 215, 225, 0.3)';
        ctx.fillRect(rx + 7, ry + 6, 15, 3.5);
        antenna(rx + roofW * 0.82, ry + roofH * 0.4);
        ctx.strokeStyle = 'rgba(220, 216, 200, 0.5)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rx + 8, southY - 8);
        ctx.quadraticCurveTo(rx + roofW * 0.3, southY - 5, rx + roofW * 0.52, southY - 8);
        ctx.stroke();
        ctx.fillStyle = 'rgba(196, 190, 172, 0.85)';
        ctx.fillRect(rx + 14, southY - 7.5, 7, 5.5);
        ctx.fillStyle = 'rgba(150, 90, 80, 0.85)';
        ctx.fillRect(rx + 26, southY - 6.5, 6, 5);
        ctx.fillStyle = '#b9bcb6';
        ctx.fillRect(eastX - 13, southY - 11, 9, 6);
        ctx.strokeStyle = '#55584f';
        ctx.strokeRect(eastX - 13, southY - 11, 9, 6);
      } else {
        waterTankRound(rx + roofW * 0.74, ry + roofH * 0.32, 5.5);
        antenna(rx + roofW * 0.2, ry + roofH * 0.36);
        if (ub.kind === 'posto_saude') {
          ctx.fillStyle = '#e3e3dc';
          ctx.fillRect(-13, ry + roofH * 0.32, 26, 15);
          ctx.fillStyle = '#992222';
          ctx.fillRect(-2.5, ry + roofH * 0.32 + 2, 5, 11);
          ctx.fillRect(-6.5, ry + roofH * 0.32 + 5, 13, 4);
        }
      }
    }

    if (damaged) {
      // Hole punched in the roof + scorch + facade cracks
      ctx.fillStyle = '#141210';
      this.blobPath(ctx, -6, -6, Math.min(17, roofW * 0.26), Math.min(12, roofH * 0.3), ub.id * 31, 0.42);
      ctx.fill();
      ctx.strokeStyle = 'rgba(120, 70, 44, 0.85)';
      ctx.lineWidth = 1.6;
      for (let i = 0; i < 5; i++) {
        const a = h01(140 + i) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(-6 + Math.cos(a) * 8, -6 + Math.sin(a) * 6);
        ctx.lineTo(-6 + Math.cos(a) * 16, -6 + Math.sin(a) * 11);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(22, 20, 18, 0.5)';
      this.blobPath(ctx, 10, 4, 13, 9, ub.id * 37, 0.4);
      ctx.fill();
    }
    eaveShadow();
    // Warm rim light along the NW roof edges facing the late sun
    ctx.strokeStyle = 'rgba(255, 205, 140, 0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rx, southY);
    ctx.lineTo(rx, ry);
    ctx.lineTo(eastX, ry);
    ctx.stroke();
    ctx.restore();
    // Facade light falloff: warm wash high on the south wall, grime below
    ctx.fillStyle = 'rgba(255, 196, 128, 0.13)';
    ctx.fillRect(-hw, southY, roofW, Math.min(7, facadeH * 0.4));
    ctx.fillStyle = 'rgba(255, 196, 128, 0.06)';
    ctx.fillRect(eastX, -hh, eastW, roofH * 0.5);

    if (damaged) {
      ctx.strokeStyle = '#141311';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-hw + 8, southY + 1);
      ctx.lineTo(-hw + 14, hh - 4);
      ctx.lineTo(-hw + 20, southY + 4);
      ctx.moveTo(eastX + 2, -hh + 10);
      ctx.lineTo(hw - 3, -hh + 20);
      ctx.stroke();
    }

    ctx.strokeStyle = '#181815';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(-hw, -hh, ub.width, ub.height);
  }

  private drawHescoWall(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const step = 12;
    ctx.fillStyle = '#8b7b5f';
    ctx.strokeStyle = '#473c2a';
    ctx.lineWidth = 1;
    for (let x = -w * 0.5; x <= w * 0.5 - step; x += step) {
      ctx.fillRect(x, -h * 0.5 - 5, step - 1, 7);
      ctx.strokeRect(x, -h * 0.5 - 5, step - 1, 7);
      ctx.fillRect(x, h * 0.5 - 2, step - 1, 7);
      ctx.strokeRect(x, h * 0.5 - 2, step - 1, 7);
    }
    for (let y = -h * 0.5; y <= h * 0.5 - step; y += step) {
      ctx.fillRect(-w * 0.5 - 5, y, 7, step - 1);
      ctx.strokeRect(-w * 0.5 - 5, y, 7, step - 1);
      ctx.fillRect(w * 0.5 - 2, y, 7, step - 1);
      ctx.strokeRect(w * 0.5 - 2, y, 7, step - 1);
    }
  }

  private drawMilitaryBuilding(ctx: CanvasRenderingContext2D, b: Building, time: number) {
    const teamColor = b.team === 'player' ? '#5e88b8' : '#a84743';
    const damaged = b.progress >= 100 && b.hp < b.maxHp * 0.65;

    ctx.save();
    ctx.translate(b.x, b.y);

    if (b.kind === 'trincheira') {
      const hw = b.width * 0.5;
      const hh = b.height * 0.5;

      // Berm shadow spilling SE, then the churned mud rim
      ctx.fillStyle = 'rgba(12, 11, 8, 0.3)';
      ctx.beginPath();
      ctx.roundRect(-hw - 4, -hh - 1, b.width + 20, b.height + 16, 10);
      ctx.fill();
      ctx.fillStyle = 'rgba(66, 50, 34, 0.78)';
      ctx.beginPath();
      ctx.roundRect(-hw - 10, -hh - 8, b.width + 20, b.height + 16, 10);
      ctx.fill();

      if (b.progress < 100) {
        const pct = Math.max(0, Math.min(100, b.progress));
        // Stage 1 (0-25%): staked pit outline & raw earth excavation
        ctx.fillStyle = '#2d2216';
        ctx.beginPath();
        ctx.roundRect(-hw, -hh, b.width, b.height, 6);
        ctx.fill();
        ctx.fillStyle = '#59422b';
        ctx.fillRect(-hw + 4, -hh - 3, b.width * 0.3, 4);
        ctx.fillStyle = '#6f5437';
        for (let px = -hw + 6; px <= hw - 6; px += 14) {
          ctx.fillRect(px, -hh - 2, 2.5, 6);
          ctx.fillRect(px, hh - 4, 2.5, 6);
        }
        // Stage 2+ (25-50%): longitudinal duckboard planks laid along the floor
        // (segmented lengthwise, never cross-ties that read as a railway)
        if (pct >= 25) {
          const laid = (b.width - 16) * Math.min(1, (pct - 25) / 50);
          ctx.fillStyle = '#583f26';
          for (let dx = -hw + 8; dx <= -hw + 8 + laid - 12; dx += 16) {
            ctx.fillRect(dx, -2, 13, 3);
            ctx.fillRect(dx + 5, 3, 13, 3);
          }
        }
        // Stage 3+ (50-75%): parapet earth & first sandbags
        if (pct >= 50) {
          ctx.fillStyle = '#8b7b5f';
          ctx.strokeStyle = '#3f3424';
          ctx.lineWidth = 0.8;
          const bags = Math.floor(((pct - 50) / 50) * Math.max(2, Math.floor(b.width / 11)));
          for (let i = 0; i < bags; i++) {
            const sx = -hw + 2 + i * 11;
            ctx.fillRect(sx, -hh - 2, 9, 4.5);
            ctx.strokeRect(sx, -hh - 2, 9, 4.5);
          }
        }
        // Stage 4 (75-99%): barbed wire posts
        if (pct >= 75) {
          ctx.strokeStyle = 'rgba(186, 194, 190, 0.35)';
          ctx.lineWidth = 0.8;
          for (let wx = -hw + 6; wx <= hw - 6; wx += 10) {
            ctx.beginPath();
            ctx.arc(wx, -hh - 5, 2.8, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        this.drawMiniBar(ctx, 0, hh + 7, b.width * 0.72, pct / 100, '#b97724');
      } else {
        // 2. Earth parapet berm
        ctx.fillStyle = '#5f4b34';
        ctx.beginPath();
        ctx.roundRect(-hw - 5, -hh - 5, b.width + 10, b.height + 10, 8);
        ctx.fill();

        // 3. Deep shadowed trench pit
        ctx.fillStyle = '#140f0a';
        ctx.beginPath();
        ctx.roundRect(-hw + 3, -hh + 3, b.width - 6, b.height - 4, 4);
        ctx.fill();

        // 4. Timber revetment wall & stakes
        const wallH = 9;
        ctx.fillStyle = '#4c3621';
        ctx.fillRect(-hw + 4, -hh + 3, b.width - 8, wallH);
        ctx.strokeStyle = '#6c4e31';
        ctx.lineWidth = 1;
        for (let py = -hh + 5; py < -hh + 3 + wallH; py += 3) {
          ctx.beginPath();
          ctx.moveTo(-hw + 4, py);
          ctx.lineTo(hw - 4, py);
          ctx.stroke();
        }
        ctx.fillStyle = '#281c10';
        for (let px = -hw + 8; px <= hw - 8; px += 12) {
          ctx.fillRect(px - 1.2, -hh + 2, 2.4, wallH + 2);
        }

        // 5. Recessed floor (offset toward camera = depth) & longitudinal
        // duckboard planks with sparse battens, broken into lengths
        ctx.fillStyle = '#211911';
        ctx.fillRect(-hw + 5, -hh + 3 + wallH, b.width - 10, b.height - 8 - wallH);
        ctx.fillStyle = '#5c4328';
        for (let dx = -hw + 7; dx <= hw - 20; dx += 17) {
          ctx.fillRect(dx, -hh + wallH + 5, 14, 3);
          ctx.fillRect(dx + 6, -hh + wallH + 10, 14, 3);
        }
        ctx.fillStyle = '#453218';
        for (let dx = -hw + 18; dx <= hw - 12; dx += 34) {
          ctx.fillRect(dx, -hh + wallH + 4, 3, Math.max(6, b.height - wallH - 11));
        }
        // Near-lip highlight sells the drop into the pit from a high camera
        ctx.strokeStyle = 'rgba(156, 128, 86, 0.6)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(-hw + 4, hh - 3);
        ctx.lineTo(hw - 4, hh - 3);
        ctx.stroke();

        // 5b. Rainwater flooding: pool rises over the duckboards, sky
        // reflection + ripples, mud slumping over the rim.
        const flood = b.flood ?? 0;
        if (flood > 0.03) {
          const waterH = (b.height - 10) * (0.25 + 0.65 * flood);
          ctx.fillStyle = `rgba(46, 68, 72, ${0.45 + 0.42 * flood})`;
          ctx.beginPath();
          ctx.roundRect(-hw + 5, hh - 4 - waterH, b.width - 10, waterH, 3);
          ctx.fill();
          ctx.fillStyle = `rgba(150, 178, 184, ${0.14 + 0.26 * flood})`;
          ctx.beginPath();
          ctx.ellipse(-hw * 0.25, hh - 5 - waterH * 0.72, hw * 0.55, Math.max(1.6, waterH * 0.2), 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = `rgba(216, 232, 234, ${0.14 + 0.3 * flood})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(-hw + 9, hh - 4 - waterH + 1.5);
          ctx.lineTo(hw - 14, hh - 4 - waterH + 1.5);
          ctx.stroke();
          for (let ri = 0; ri < 3; ri++) {
            const phase = (time * 1.6 + ri * 0.37 + b.id * 0.13) % 1;
            ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.35})`;
            ctx.beginPath();
            ctx.ellipse(-hw + 14 + ri * (b.width - 28) * 0.5, hh - 4 - waterH * 0.45, 1.5 + phase * 5, (1.5 + phase * 5) * 0.42, 0, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = `rgba(40, 30, 19, ${0.3 + 0.4 * flood})`;
          ctx.beginPath();
          ctx.ellipse(0, hh + 3, hw + 4, 4.5, 0, 0, Math.PI * 2);
          ctx.fill();
          if (flood >= 0.35) {
            const draining = (b.drainingWorkers ?? 0) > 0;
            const label = draining
              ? `DRENANDO ${Math.round(flood * 100)}% · ${b.drainingWorkers}`
              : `ALAGADA ${Math.round(flood * 100)}%`;
            ctx.font = 'bold 8px "JetBrains Mono", monospace';
            const tw = ctx.measureText(label).width + 12;
            ctx.fillStyle = draining ? 'rgba(38, 62, 58, 0.92)' : 'rgba(34, 54, 66, 0.92)';
            ctx.fillRect(-tw * 0.5, -hh - 24, tw, 13);
            ctx.fillStyle = '#dcebee';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, 0, -hh - 17.5);
          }
        }

        // 6. Sandbags along parapet
        ctx.fillStyle = '#8e7d60';
        ctx.strokeStyle = '#463a28';
        ctx.lineWidth = 0.9;
        for (let sx = -hw + 1; sx <= hw - 10; sx += 10) {
          ctx.fillRect(sx, -hh - 3, 9, 5);
          ctx.strokeRect(sx, -hh - 3, 9, 5);
          if (Math.abs(sx) > 10) {
            ctx.fillRect(sx, hh - 1, 9, 5);
            ctx.strokeRect(sx, hh - 1, 9, 5);
          }
        }
        ctx.fillRect(-hw - 2, -hh + 2, 5, 9);
        ctx.strokeRect(-hw - 2, -hh + 2, 5, 9);
        ctx.fillRect(hw - 3, -hh + 2, 5, 9);
        ctx.strokeRect(hw - 3, -hh + 2, 5, 9);

        // 7. Barbed wire coil in front
        ctx.strokeStyle = 'rgba(186, 194, 190, 0.36)';
        ctx.lineWidth = 0.8;
        for (let wx = -hw + 4; wx <= hw - 6; wx += 8) {
          ctx.beginPath();
          ctx.arc(wx, -hh - 6, 3.2, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      if (b.selected) {
        this.drawSelectionBrackets(ctx, b.width + 16, b.height + 16);
      }
      if (b.hp < b.maxHp || b.selected) {
        this.drawMiniBar(ctx, 0, hh + 12, b.width * 0.78, b.hp / b.maxHp, teamColor);
      }

      ctx.restore();
      return;
    }

    // Compacted mud/gravel pad
    ctx.fillStyle = '#4d4b42';
    ctx.fillRect(-b.width * 0.5 - 8, -b.height * 0.5 - 8, b.width + 16, b.height + 16);

    const doorDir = b.rallyX >= b.x ? 1 : -1;
    ctx.fillStyle = '#b48b36';
    ctx.fillRect(doorDir * (b.width * 0.5 + 3), -6, 5, 12);

    if (b.progress < 100) {
      const pct = Math.max(0, Math.min(100, b.progress));
      const hw = b.width * 0.5;
      const hh = b.height * 0.5;
      const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
      // Continuous height illusion for the high camera: the shell rises
      // (top face shifts north, south/east faces appear) instead of a flat slab.
      const wallH = 16 * clamp01((pct - 30) / 45);
      const fx = hw * 0.8; // foundation half-extents
      const fy = hh * 0.76;

      // Cleared dirt site with wheel ruts, survey stakes + string line
      ctx.fillStyle = '#534535';
      ctx.fillRect(-hw, -hh, b.width, b.height);
      ctx.strokeStyle = 'rgba(38, 30, 20, 0.5)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(-hw, hh - 7);
      ctx.lineTo(hw, hh - 11);
      ctx.moveTo(-hw, hh - 2);
      ctx.lineTo(hw, hh - 6);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(216, 200, 160, 0.75)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(-fx - 3, -fy - 3, fx * 2 + 6, fy * 2 + 6);
      ctx.setLineDash([]);
      ctx.fillStyle = '#8b683e';
      for (const [sx, sy] of [[-fx - 3, -fy - 3], [fx + 3, -fy - 3], [-fx - 3, fy + 3], [fx + 3, fy + 3]]) {
        ctx.fillRect(sx - 1, sy - 4, 2, 6);
      }

      // Material yard at the corners, consumed as the build advances
      const mat = 1 - pct / 140;
      if (mat > 0.25) {
        // Brick stack
        ctx.fillStyle = '#7c4330';
        ctx.fillRect(-hw + 4, hh - 12 * mat - 2, 13 * mat + 3, 9 * mat + 2);
        ctx.strokeStyle = 'rgba(40, 22, 16, 0.6)';
        ctx.lineWidth = 0.7;
        for (let ry = 0; ry < 3; ry++) {
          ctx.beginPath();
          ctx.moveTo(-hw + 4, hh - 2 - ry * 3.4 * mat);
          ctx.lineTo(-hw + 7 + 13 * mat, hh - 2 - ry * 3.4 * mat);
          ctx.stroke();
        }
        // Timber pile (parallel beams)
        ctx.fillStyle = '#6d5030';
        for (let i = 0; i < 3; i++) ctx.fillRect(hw - 19 * mat - 3, hh - 5 - i * 3.4, 17 * mat + 3, 2.6);
        // Sand pile + crates/barrels
        ctx.fillStyle = '#9a855e';
        ctx.beginPath();
        ctx.moveTo(hw - 16, -hh + 12);
        ctx.lineTo(hw - 8, -hh + 12 - 8 * mat);
        ctx.lineTo(hw - 1, -hh + 12);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#5c4c30';
        ctx.fillRect(-hw + 4, -hh + 4, 9, 7);
        ctx.fillStyle = '#7a3326';
        ctx.beginPath();
        ctx.arc(-hw + 17, -hh + 8, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Foundation slab with seams + rebar stubs (18%+)
      if (pct >= 18) {
        ctx.fillStyle = '#5c5e58';
        ctx.fillRect(-fx, -fy, fx * 2, fy * 2);
        ctx.strokeStyle = 'rgba(40, 42, 38, 0.65)';
        ctx.lineWidth = 0.9;
        for (let gx = -fx + 16; gx < fx; gx += 16) {
          ctx.beginPath(); ctx.moveTo(gx, -fy); ctx.lineTo(gx, fy); ctx.stroke();
        }
        for (let gy = -fy + 14; gy < fy; gy += 14) {
          ctx.beginPath(); ctx.moveTo(-fx, gy); ctx.lineTo(fx, gy); ctx.stroke();
        }
        ctx.strokeStyle = '#383a35';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(-fx, -fy, fx * 2, fy * 2);
        if (pct < 55) {
          ctx.strokeStyle = '#2d2f2b';
          ctx.lineWidth = 1.1;
          for (let rx = -fx + 6; rx <= fx - 6; rx += 13) {
            ctx.beginPath();
            ctx.moveTo(rx, -fy + 3); ctx.lineTo(rx + 1.5, -fy - 3);
            ctx.moveTo(rx, fy - 3); ctx.lineTo(rx + 1.5, fy + 3);
            ctx.stroke();
          }
        }
      }

      // Rising shell: south + east faces, dark interior, wall ring on top
      if (wallH > 1) {
        const topY = -fy - wallH;
        ctx.fillStyle = '#3d4434'; // south face (in shade)
        ctx.fillRect(-fx, fy - wallH, fx * 2, wallH);
        ctx.fillStyle = '#333a2c'; // east face
        ctx.beginPath();
        ctx.moveTo(fx, fy - wallH);
        ctx.lineTo(fx + 5, fy - wallH - 4);
        ctx.lineTo(fx + 5, fy - 4);
        ctx.lineTo(fx, fy);
        ctx.closePath();
        ctx.fill();
        // Door/window openings on the south face
        ctx.fillStyle = '#1d211a';
        ctx.fillRect(-5, fy - Math.min(wallH, 11), 9, Math.min(wallH, 11));
        if (wallH > 8) {
          ctx.fillRect(-fx + 8, fy - wallH + 3, 8, 5);
          ctx.fillRect(fx - 16, fy - wallH + 3, 8, 5);
        }
        // Interior + wall ring (top face)
        ctx.fillStyle = '#2b3027';
        ctx.fillRect(-fx, topY, fx * 2, fy * 2);
        ctx.strokeStyle = '#59654c';
        ctx.lineWidth = 4.5;
        ctx.strokeRect(-fx + 2, topY + 2, fx * 2 - 4, fy * 2 - 4);
        ctx.fillStyle = '#20241e'; // corner columns
        for (const [cx, cy] of [[-fx, topY], [fx - 4, topY], [-fx, topY + fy * 2 - 4], [fx - 4, topY + fy * 2 - 4]]) {
          ctx.fillRect(cx, cy, 4, 4);
        }

        // Roof trusses, then corrugated panels closing over them (68%+)
        if (pct >= 55) {
          ctx.strokeStyle = '#3b3c36';
          ctx.lineWidth = 1.7;
          for (let bx = -fx + 8; bx <= fx - 6; bx += 14) {
            ctx.beginPath(); ctx.moveTo(bx, topY + 2); ctx.lineTo(bx, topY + fy * 2 - 2); ctx.stroke();
          }
        }
        if (pct >= 68) {
          const coverW = fx * 2 * clamp01((pct - 68) / 32);
          ctx.fillStyle = '#49523d';
          ctx.fillRect(-fx, topY, coverW, fy * 2);
          ctx.strokeStyle = 'rgba(24, 28, 20, 0.5)';
          ctx.lineWidth = 1;
          for (let rx = -fx + 7; rx < -fx + coverW; rx += 8) {
            ctx.beginPath(); ctx.moveTo(rx, topY); ctx.lineTo(rx, topY + fy * 2); ctx.stroke();
          }
        }
      }

      // Scaffolding (andaime): poles, rails, diagonal brace, plank platform
      // on the south face, struck once the roof is nearly closed
      if (pct >= 35 && pct < 96) {
        const baseY = fy + 6;
        const platY = fy - wallH - 5;
        ctx.strokeStyle = '#8b683e';
        ctx.lineWidth = 1.5;
        const poleStep = Math.max(18, fx * 0.66);
        ctx.beginPath();
        for (let px = -fx - 4; px <= fx + 4; px += poleStep) {
          ctx.moveTo(px, baseY);
          ctx.lineTo(px, platY - 6);
        }
        ctx.moveTo(-fx - 6, platY); ctx.lineTo(fx + 6, platY);
        ctx.moveTo(-fx - 6, (baseY + platY) / 2); ctx.lineTo(fx + 6, (baseY + platY) / 2);
        ctx.moveTo(-fx - 4, baseY); ctx.lineTo(-fx - 4 + poleStep, platY); // brace
        ctx.moveTo(fx + 4, baseY); ctx.lineTo(fx + 4 - poleStep, platY);
        ctx.stroke();
        ctx.fillStyle = '#a07a48'; // platform planks
        ctx.fillRect(-fx - 6, platY - 2.5, fx * 2 + 12, 3);
        ctx.fillStyle = 'rgba(60, 44, 24, 0.7)';
        for (let px = -fx + 6; px < fx; px += 12) ctx.fillRect(px, platY - 2.5, 1.2, 3);
      }

      // HESCO/sandbag apron closing in at the end (80%+)
      if (pct >= 80) {
        const apron = (pct - 80) / 20;
        ctx.fillStyle = '#8b7b5f';
        ctx.strokeStyle = '#463a28';
        ctx.lineWidth = 0.8;
        const bags = Math.floor(apron * Math.max(2, Math.floor(b.width / 11)));
        for (let i = 0; i < bags; i++) {
          const sx = -hw + 2 + i * 11;
          ctx.fillRect(sx, -hh - 2, 9.5, 5); ctx.strokeRect(sx, -hh - 2, 9.5, 5);
          ctx.fillRect(sx, hh - 3, 9.5, 5); ctx.strokeRect(sx, hh - 3, 9.5, 5);
        }
      }

      this.drawMiniBar(ctx, 0, hh + 9, b.width * 0.76, pct / 100, b.underFirePaused ? '#b85042' : '#c28b30');
      if (b.underFirePaused) {
        ctx.fillStyle = 'rgba(112, 34, 28, 0.9)';
        ctx.fillRect(-38, -hh - 17, 76, 12);
        ctx.fillStyle = '#f2d9d4';
        ctx.font = 'bold 8px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('EM FOGO · PAUSADO', 0, -hh - 11);
      } else if (b.activeWorkers === 0) {
        ctx.fillStyle = 'rgba(24, 26, 21, 0.85)';
        ctx.fillRect(-36, -hh - 17, 72, 12);
        ctx.fillStyle = '#d4c394';
        ctx.font = 'bold 8px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('AGUARDANDO OBRA', 0, -hh - 11);
      }
    } else {
      this.castShadowRect(
        ctx,
        -b.width * 0.5,
        -b.height * 0.5,
        b.width,
        b.height,
        b.kind === 'posto_mg' || b.kind === 'bunker_aa' ? 20 : 32,
        0,
        0.46
      );

      if (b.kind === 'posto_mg') {
        // Concrete pillbox with dark firing slit (fresta), sandbag crown & MG barrel
        ctx.fillStyle = '#5e4c38';
        ctx.beginPath();
        ctx.arc(0, 0, 22, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#676963';
        ctx.strokeStyle = '#252622';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(-16, -15, 32, 30, 5);
        ctx.fill();
        ctx.stroke();

        // Beveled roof highlight
        ctx.fillStyle = '#757871';
        ctx.fillRect(-12, -11, 24, 18);

        // Deep black firing slit (fresta)
        ctx.fillStyle = '#121210';
        ctx.fillRect(-10, 6, 20, 4.5);

        // Heavy MG barrel protruding out
        ctx.fillStyle = '#1d1e1b';
        ctx.fillRect(0, -1.5, 22, 3);
        ctx.fillRect(8, -4, 4, 8);

        // Sandbag apron
        ctx.fillStyle = '#8b7b5f';
        ctx.strokeStyle = '#473c2a';
        ctx.lineWidth = 0.8;
        ctx.fillRect(-14, -18, 9, 4);
        ctx.strokeRect(-14, -18, 9, 4);
        ctx.fillRect(-3, -18, 9, 4);
        ctx.strokeRect(-3, -18, 9, 4);
        ctx.fillRect(8, -18, 9, 4);
        ctx.strokeRect(8, -18, 9, 4);
      } else if (b.kind === 'bunker_aa') {
        // Octagonal concrete AA bunker with firing slit & twin missile/gun rack
        ctx.fillStyle = '#5c4b37';
        ctx.beginPath();
        ctx.arc(0, 0, 23, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#626560';
        ctx.strokeStyle = '#222420';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#151614';
        ctx.beginPath();
        ctx.arc(0, 0, 10, 0, Math.PI * 2);
        ctx.fill();

        // Dark observation slit on bunker rim
        ctx.fillStyle = '#121210';
        ctx.fillRect(-9, 11, 18, 3.5);

        // Twin AA launcher rails
        ctx.strokeStyle = '#4e5c3e';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(-7, 5);
        ctx.lineTo(11, -8);
        ctx.moveTo(-3, 8);
        ctx.lineTo(14, -4);
        ctx.stroke();
      } else if (b.kind === 'heliponto') {
        ctx.fillStyle = '#363a3c';
        ctx.fillRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height);
        this.drawHescoWall(ctx, b.width, b.height);
        ctx.strokeStyle = '#b48f32';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(0, 0, b.width * 0.34, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#b48f32';
        ctx.font = 'bold 26px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('H', 0, 2);
      } else if (b.kind === 'pista') {
        ctx.fillStyle = '#292c2e';
        ctx.fillRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height);
        ctx.strokeStyle = '#aba89c';
        ctx.lineWidth = 2;
        ctx.setLineDash([12, 10]);
        ctx.beginPath();
        ctx.moveTo(-b.width * 0.44, 0);
        ctx.lineTo(b.width * 0.44, 0);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (b.kind === 'hq') {
        ctx.fillStyle = '#47433b';
        ctx.fillRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height);
        this.drawHescoWall(ctx, b.width, b.height);
        // Olive command tent + camo netting
        ctx.fillStyle = '#495439';
        ctx.strokeStyle = '#262b1d';
        ctx.lineWidth = 1.2;
        ctx.fillRect(-27, -18, 54, 36);
        ctx.strokeRect(-27, -18, 54, 36);
        ctx.fillStyle = 'rgba(92, 104, 70, 0.55)';
        ctx.fillRect(-22, -13, 44, 14);
        // Crates & fuel drums
        ctx.fillStyle = '#3d4d2c';
        ctx.fillRect(-40, 12, 11, 8);
        ctx.fillStyle = '#7a3326';
        ctx.beginPath();
        ctx.arc(36, -18, 4, 0, Math.PI * 2);
        ctx.fill();
        // Water tank
        ctx.fillStyle = '#295b78';
        ctx.beginPath();
        ctx.arc(30, 16, 5, 0, Math.PI * 2);
        ctx.fill();
        // Radio tower shadow & pole
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-34, -22);
        ctx.lineTo(-10, -4);
        ctx.stroke();
        ctx.fillStyle = teamColor;
        ctx.beginPath();
        ctx.arc(-34, -22, 4.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = '#3d4236';
        ctx.fillRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height);
        this.drawHescoWall(ctx, b.width, b.height);

        if (b.kind === 'quartel') {
          // Olive drab military barracks with corrugated roof, windows & comms antenna
          ctx.fillStyle = '#48523d';
          ctx.strokeStyle = '#21261b';
          ctx.lineWidth = 1.3;
          ctx.fillRect(-b.width * 0.36, -b.height * 0.34, b.width * 0.72, b.height * 0.68);
          ctx.strokeRect(-b.width * 0.36, -b.height * 0.34, b.width * 0.72, b.height * 0.68);
          ctx.strokeStyle = 'rgba(22, 26, 18, 0.45)';
          ctx.lineWidth = 1.2;
          for (let rx = -b.width * 0.28; rx <= b.width * 0.28; rx += 9) {
            ctx.beginPath();
            ctx.moveTo(rx, -b.height * 0.34);
            ctx.lineTo(rx, b.height * 0.34);
            ctx.stroke();
          }
          ctx.strokeStyle = '#5e6b4f';
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(-b.width * 0.36, 0);
          ctx.lineTo(b.width * 0.36, 0);
          ctx.stroke();
          // Door & windows
          ctx.fillStyle = '#252b20';
          ctx.fillRect(-10, b.height * 0.34 - 5, 8, 5);
          ctx.fillStyle = '#263038';
          ctx.fillRect(8, b.height * 0.34 - 5, 7, 4);
        } else if (b.kind === 'fabrica_municao') {
          ctx.fillStyle = '#514e48';
          ctx.fillRect(-b.width * 0.38, -b.height * 0.34, b.width * 0.76, b.height * 0.68);
          ctx.fillStyle = '#68645d';
          ctx.fillRect(-26, -14, 18, 28);
          ctx.fillRect(6, -14, 18, 28);
          ctx.fillStyle = '#9c6626';
          ctx.fillRect(b.width * 0.25, -8, 10, 16);
        } else if (b.kind === 'oficina') {
          ctx.fillStyle = '#485046';
          ctx.fillRect(-b.width * 0.38, -b.height * 0.34, b.width * 0.76, b.height * 0.68);
          ctx.fillStyle = '#5c665a';
          ctx.fillRect(-18, -8, 36, 16);
          ctx.fillStyle = '#7a3326';
          ctx.beginPath();
          ctx.arc(-b.width * 0.3, -b.height * 0.2, 4, 0, Math.PI * 2);
          ctx.fill();
        } else if (b.kind === 'estacao_medica') {
          ctx.fillStyle = '#c8c4ba';
          ctx.fillRect(-b.width * 0.36, -b.height * 0.36, b.width * 0.72, b.height * 0.72);
          ctx.fillStyle = '#992222';
          ctx.fillRect(-3, -10, 6, 20);
          ctx.fillRect(-10, -3, 20, 6);
        } else if (b.kind === 'galpao') {
          // Olive-drab logistics shed
          ctx.fillStyle = '#474f3e';
          ctx.strokeStyle = '#22261e';
          ctx.lineWidth = 1.2;
          ctx.fillRect(-b.width * 0.38, -b.height * 0.34, b.width * 0.76, b.height * 0.68);
          ctx.strokeRect(-b.width * 0.38, -b.height * 0.34, b.width * 0.76, b.height * 0.68);
          ctx.strokeStyle = '#2f3629';
          ctx.lineWidth = 1.4;
          for (let gx = -b.width * 0.3; gx <= b.width * 0.3; gx += 9) {
            ctx.beginPath();
            ctx.moveTo(gx, -b.height * 0.34);
            ctx.lineTo(gx, b.height * 0.34);
            ctx.stroke();
          }
          ctx.fillStyle = '#8b7b5f';
          ctx.fillRect(-18, b.height * 0.34 - 5, 10, 5);
        } else if (b.kind === 'fazenda') {
          ctx.fillStyle = '#73402d';
          ctx.fillRect(-b.width * 0.36, -b.height * 0.34, b.width * 0.72, b.height * 0.68);
          ctx.fillStyle = '#b48f32';
          ctx.fillRect(-14, -8, 12, 16);
        } else if (b.kind === 'base_avancada') {
          // Mini Base Avançada (FOB): olive tent, ammo/supply crates, radio whip & ammo gauge
          ctx.fillStyle = '#4f553c';
          ctx.strokeStyle = '#202418';
          ctx.lineWidth = 1.2;
          ctx.fillRect(-24, -15, 34, 26);
          ctx.strokeRect(-24, -15, 34, 26);
          ctx.fillStyle = 'rgba(110, 118, 82, 0.45)';
          ctx.fillRect(-20, -11, 26, 10);

          // Stacked supply & ammo boxes
          ctx.fillStyle = '#6f5a38';
          ctx.fillRect(14, -13, 12, 10);
          ctx.strokeRect(14, -13, 12, 10);
          ctx.fillStyle = '#485934';
          ctx.fillRect(14, 1, 13, 10);
          ctx.strokeRect(14, 1, 13, 10);

          // Radio antenna pole
          ctx.strokeStyle = '#a5aba2';
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(-22, -13);
          ctx.lineTo(-27, -28);
          ctx.stroke();

          if (b.fobSupply) {
            const ammoRatio = Math.max(0, Math.min(1, b.fobSupply.fobAmmo / b.fobSupply.maxFobAmmo));
            this.drawMiniBar(ctx, 0, -b.height * 0.5 - 9, b.width * 0.76, ammoRatio, b.fobSupply.supplyCut ? '#b85042' : '#c9a646');
            if (b.fobSupply.supplyCut) {
              ctx.fillStyle = 'rgba(116, 36, 30, 0.92)';
              ctx.fillRect(-35, -b.height * 0.5 - 23, 70, 12);
              ctx.fillStyle = '#f5deda';
              ctx.font = 'bold 8px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText('LINHA CORTADA', 0, -b.height * 0.5 - 17);
            }
          }
        }
      }

      if (damaged) {
        const phase = (time * 0.5 + b.id * 0.27) % 1;
        ctx.fillStyle = `rgba(48, 45, 42, ${(1 - phase) * 0.44})`;
        ctx.beginPath();
        ctx.arc(-4 + phase * 10, -4 - phase * 22, 6 + phase * 9, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (b.selected) {
      this.drawSelectionBrackets(ctx, b.width + 20, b.height + 20);
    }

    if (b.hp < b.maxHp || b.selected) {
      this.drawMiniBar(ctx, 0, b.height * 0.5 + 12, b.width * 0.8, b.hp / b.maxHp, teamColor);
    }

    if (b.productionQueue.length > 0 && b.team === 'player') {
      const q = b.productionQueue[0];
      const pct = 1 - q.remaining / q.total;
      this.drawMiniBar(ctx, 0, b.height * 0.5 + 18, b.width * 0.8, pct, '#c9a236');
    }

    ctx.restore();

    if (b.selected && b.team === 'player' && (b.kind === 'quartel' || b.kind === 'oficina')) {
      ctx.save();
      ctx.strokeStyle = 'rgba(204, 172, 74, 0.8)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.rallyX, b.rallyY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#c9a236';
      ctx.beginPath();
      ctx.arc(b.rallyX, b.rallyY, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // ---------------------------------------------------------------------------
  // Round H (David 15/12 21:02): bigger, painted soldiers & weapons.
  // The static "kit" (pack, torso, vest, camo, flag patch, head, helmet) is
  // painted once per country/role/variant into a 3x supersampled sprite and
  // blitted; legs, arms and the weapon stay vector per frame so walk/fire/
  // dig/reload poses animate. Silhouette first: helmet + pack + weapon type
  // must read at minimum zoom, detail is a bonus up close.
  // ---------------------------------------------------------------------------
  private soldierKitCache = new Map<string, HTMLCanvasElement>();
  private currentZoom = 0.72;

  /** Multiply a #rrggbb colour by `f` (deterministic per-soldier tone jitter). */
  private shade(hex: string, f: number): string {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.min(255, Math.round(((n >> 16) & 255) * f));
    const g = Math.min(255, Math.round(((n >> 8) & 255) * f));
    const b = Math.min(255, Math.round((n & 255) * f));
    return `rgb(${r},${g},${b})`;
  }

  private soldierPalette(sq: Squad, sol: Soldier) {
    const jit = 1 + sol.colorJitter * 0.9;
    const isRebel =
      sq.faction === 'rebel' ||
      sol.role === 'rebelde_ak' ||
      sol.role === 'rebelde_rpg' ||
      sol.role === 'rebelde_aa' ||
      sol.role === 'milicia';
    let pal = {
      jacket: '#4a6331', pants: '#42582c', helmet: '#33482a', vest: '#2e3d24',
      pack: '#3d4c2c', camo: ['#5a753c', '#394f27', '#6b7a3f'], digital: false,
      band: '#2f6d34',
    };
    if (!isRebel && sq.faction === 'eua') {
      // Multicam claro: tan base, green/brown blotches
      pal = {
        jacket: '#8a7f5f', pants: '#7d7358', helmet: '#6e6450', vest: '#5d5540',
        pack: '#6b604a', camo: ['#a2936f', '#6d6248', '#7a6a4a', '#5c5a42'],
        digital: false, band: '#8a7f5c',
      };
    } else if (!isRebel && sq.faction === 'russia') {
      // Verde escuro, camo quase tom-sobre-tom, faixa vermelha apagada
      pal = {
        jacket: '#33452c', pants: '#2c3a26', helmet: '#26331f', vest: '#222d1e',
        pack: '#2a3624', camo: ['#3d5434', '#28381f'], digital: false, band: '#5e2a24',
      };
    } else if (!isRebel && sq.faction === 'china') {
      // Digital: pixel squares em verde-azulado
      pal = {
        jacket: '#46684c', pants: '#3d5c42', helmet: '#2f4a34', vest: '#2c4230',
        pack: '#35543c', camo: ['#2c4630', '#5d8560', '#38543c'], digital: true,
        band: '#7c2d2a',
      };
    } else if (isRebel) {
      // Civil misturado: roupa de rua + colete/peça militar reaproveitada
      const tops = ['#465463', '#6b4336', '#756851', '#4d5742', '#5c4a5e'];
      const pants = ['#38414a', '#4a4236', '#3d3c36', '#42582c'];
      const idx = Math.floor(this.hash01(sol.id * 31 + 7) * tops.length) % tops.length;
      pal = {
        jacket: tops[idx],
        pants: pants[Math.floor(this.hash01(sol.id * 17 + 3) * pants.length) % pants.length],
        helmet: idx % 2 === 0 ? '#5c2c28' : '#4a4337', vest: '#3a3a30', pack: '#4a3d2e',
        camo: ['#4d5742'], digital: false, band: '#a87028',
      };
    }
    if (sol.role === 'medico') {
      pal = { ...pal, jacket: '#c9cfc9', helmet: '#e2e6e4', vest: '#aeb4b6', pack: '#e8ebea' };
    } else if (sol.role === 'sniper') {
      pal = { ...pal, jacket: '#2a3324', pants: '#262e20', helmet: '#232b1e', vest: '#1e261a', pack: '#222a1c', camo: ['#33402a', '#1f281b'] };
    } else if (sol.role === 'engenheiro') {
      pal = { ...pal, helmet: '#d99a26', pack: '#4a4332' };
    }
    return {
      isRebel,
      jacket: this.shade(pal.jacket, jit),
      pants: this.shade(pal.pants, jit),
      helmet: this.shade(pal.helmet, jit),
      vest: this.shade(pal.vest, jit),
      pack: this.shade(pal.pack, jit),
      camo: pal.camo,
      digital: pal.digital,
      band: pal.band,
    };
  }

  /** Painted kit sprite, soldier facing +x, origin at ground centre.
   *  Bounds x[-12.5,10] y[-28.5,1]; 3x supersampled for zoom sharpness. */
  private getSoldierKit(
    sq: Squad,
    sol: Soldier,
    pal: ReturnType<RTSRenderer['soldierPalette']>,
    slungMortar: boolean
  ): HTMLCanvasElement {
    const faceVar =
      (this.hash01(sol.id * 7 + 3) < 0.35 ? 1 : 0) + (this.hash01(sol.id * 11 + 5) < 0.25 ? 2 : 0);
    const key = [
      sq.faction, sol.role, sol.helmetVariant, sol.packVariant, sol.skinTone,
      Math.round(sol.colorJitter * 20), faceVar, pal.isRebel ? pal.jacket : 0,
      slungMortar ? 1 : 0,
    ].join(':');
    const hit = this.soldierKitCache.get(key);
    if (hit) return hit;
    if (this.soldierKitCache.size > 260) this.soldierKitCache.clear();

    const SS = 3;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(22.5 * SS);
    canvas.height = Math.ceil(29.5 * SS);
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.scale(SS, SS);
    ctx.translate(12.5, 28.5);
    const OUT = '#101208';
    const rr = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
    };

    // Whip antenna behind the pack (comandante / FPV operator, taller + crossbar)
    if (sol.role === 'comandante' || sol.role === 'fpv') {
      const topY = sol.role === 'fpv' ? -27.6 : -24.6;
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-5.4, -13.5);
      ctx.lineTo(-7.6, topY);
      ctx.stroke();
      ctx.strokeStyle = '#aeb4ba';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      if (sol.role === 'fpv') {
        ctx.beginPath();
        ctx.moveTo(-9.6, topY + 1.4);
        ctx.lineTo(-5.6, topY + 1.4);
        ctx.stroke();
        ctx.fillStyle = '#c23b2e';
        ctx.fillRect(-8.3, topY - 1.1, 1.5, 1.5);
      }
    }

    // Rifle slung diagonally on the back (medico / FPV: hands stay free)
    if (sol.role === 'medico' || sol.role === 'fpv') {
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-7.6, -17.2);
      ctx.lineTo(-1.6, -6.4);
      ctx.stroke();
      ctx.strokeStyle = '#2a2d28';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#1c1e1a';
      ctx.fillRect(-5.4, -11.6, 1.5, 2.6);
    }

    // Mortar tube + baseplate slung across the back (when not deployed)
    if (sol.role === 'morteiro' && slungMortar) {
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 3.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-7.8, -7.2);
      ctx.lineTo(-2.4, -18.6);
      ctx.stroke();
      ctx.strokeStyle = '#3e4a34';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.fillStyle = '#2c3626';
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.ellipse(-6.6, -9.4, 2.7, 2.7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // --- Backpack ------------------------------------------------------------
    const packH = sol.packVariant === 1 ? 8.6 : 7.8;
    const packY = -15.6;
    ctx.fillStyle = OUT;
    rr(-8.7, packY - 0.5, 5.6, packH + 1, 1.6);
    ctx.fill();
    ctx.fillStyle = sol.role === 'fpv' ? '#3c4145' : pal.pack;
    rr(-8.2, packY, 4.6, packH, 1.3);
    ctx.fill();
    // Pack shading (NW light): bright top-left, dark bottom
    ctx.fillStyle = 'rgba(255,240,200,0.14)';
    rr(-8.2, packY, 4.6, 2.2, 1.3);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(-8.2, packY + packH - 2.0, 4.6, 2.0);
    // Flap + straps + side pouch
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(-8.2, packY + 2.4, 4.6, 0.9);
    ctx.fillRect(-6.9, packY, 0.9, packH);
    ctx.fillRect(-4.9, packY, 0.9, packH);
    if (sol.packVariant === 2 && sol.role !== 'medico' && sol.role !== 'fpv') {
      // Bedroll on top
      ctx.fillStyle = OUT;
      rr(-8.6, packY - 2.4, 5.4, 2.6, 1.2);
      ctx.fill();
      ctx.fillStyle = '#565040';
      rr(-8.2, packY - 2.1, 4.6, 2.0, 1.0);
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(-6.4, packY - 2.1, 0.8, 2.0);
    }
    if (sol.role === 'medico') {
      ctx.fillStyle = '#b01e1e';
      ctx.fillRect(-6.55, packY + 1.6, 1.7, 5.2);
      ctx.fillRect(-7.85, packY + 3.35, 4.3, 1.7);
    } else if (sol.role === 'fpv') {
      // Hard drone case: lid seam + X brace + latches
      ctx.strokeStyle = '#191b1c';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(-8.2, packY, 4.6, packH);
      ctx.beginPath();
      ctx.moveTo(-8.2, packY);
      ctx.lineTo(-3.6, packY + packH);
      ctx.moveTo(-3.6, packY);
      ctx.lineTo(-8.2, packY + packH);
      ctx.stroke();
      ctx.fillStyle = '#c8ccd0';
      ctx.fillRect(-8.0, packY + 3.4, 0.9, 1.4);
      ctx.fillRect(-4.5, packY + 3.4, 0.9, 1.4);
    } else if (sol.role === 'engenheiro') {
      ctx.fillStyle = '#c46a1e';
      ctx.fillRect(-8.2, packY + 4.2, 4.6, 1.7);
      // Wrench + shovel handle poking out of the top
      ctx.strokeStyle = '#8f979c';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-5.6, packY + 0.4);
      ctx.lineTo(-7.2, packY - 3.2);
      ctx.stroke();
      ctx.strokeStyle = '#6b4c2d';
      ctx.beginPath();
      ctx.moveTo(-4.4, packY + 0.4);
      ctx.lineTo(-3.2, packY - 3.6);
      ctx.stroke();
      ctx.fillStyle = '#7d8386';
      ctx.beginPath();
      ctx.moveTo(-4.3, packY - 3.4);
      ctx.lineTo(-2.0, packY - 4.6);
      ctx.lineTo(-2.6, packY - 2.4);
      ctx.closePath();
      ctx.fill();
    }

    // --- Torso ---------------------------------------------------------------
    const torsoPath = () => {
      ctx.beginPath();
      ctx.moveTo(-3.5, -15.1);
      ctx.quadraticCurveTo(0, -16.1, 3.7, -15.1);
      ctx.lineTo(3.3, -8.0);
      ctx.quadraticCurveTo(0, -7.3, -3.1, -8.0);
      ctx.closePath();
    };
    ctx.fillStyle = OUT;
    ctx.save();
    ctx.translate(0, 0.55);
    ctx.scale(1.13, 1.05);
    torsoPath();
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = pal.jacket;
    torsoPath();
    ctx.fill();
    // Camo painted inside the torso silhouette
    ctx.save();
    torsoPath();
    ctx.clip();
    if (pal.digital) {
      for (let i = 0; i < 26; i++) {
        ctx.fillStyle = pal.camo[i % pal.camo.length];
        const px = -3.4 + this.hash01(i * 13 + 2) * 6.8;
        const py = -15.6 + this.hash01(i * 29 + 4) * 8.2;
        ctx.fillRect(px, py, 1.15, 1.15);
      }
    } else if (sol.role !== 'medico') {
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = pal.camo[i % pal.camo.length];
        const px = -3.2 + this.hash01(i * 13 + 2) * 6.6;
        const py = -15.4 + this.hash01(i * 29 + 4) * 7.8;
        ctx.beginPath();
        ctx.ellipse(px, py, 1.5 + this.hash01(i * 7) * 1.1, 0.95, this.hash01(i * 3) * 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // NW light: highlight shoulder, shade waist
    ctx.fillStyle = 'rgba(255,240,200,0.13)';
    ctx.fillRect(-3.6, -16.2, 7.4, 2.6);
    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.fillRect(-3.6, -9.6, 7.4, 2.4);
    ctx.restore();

    // Plate carrier / vest with MOLLE rows and mag pouches
    ctx.fillStyle = pal.vest;
    rr(-0.9, -14.7, 4.7, 5.6, 1.1);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 0.55;
    for (let rI = 0; rI < 3; rI++) {
      ctx.beginPath();
      ctx.moveTo(-0.6, -13.4 + rI * 1.5);
      ctx.lineTo(3.5, -13.4 + rI * 1.5);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    for (let pI = 0; pI < 3; pI++) ctx.fillRect(-0.35 + pI * 1.45, -11.9, 1.2, 2.5);
    ctx.fillStyle = 'rgba(255,240,200,0.10)';
    for (let pI = 0; pI < 3; pI++) ctx.fillRect(-0.35 + pI * 1.45, -11.9, 1.2, 0.7);
    if (sol.role === 'granadeiro') {
      // Bandolier of 40mm grenades across the chest
      for (let gI = 0; gI < 4; gI++) {
        const gx = -0.5 + gI * 1.15;
        const gy = -14.3 + gI * 1.05;
        ctx.fillStyle = '#1c1e18';
        ctx.beginPath();
        ctx.arc(gx, gy, 0.92, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#6b7a3a';
        ctx.beginPath();
        ctx.arc(gx, gy - 0.15, 0.66, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#b48c36';
        ctx.fillRect(gx - 0.3, gy - 1.05, 0.6, 0.5);
      }
    }
    if (sol.role === 'mg') {
      // Ammo box on the belt, brass belt heads on top
      ctx.fillStyle = OUT;
      rr(1.9, -9.9, 4.3, 3.6, 0.7);
      ctx.fill();
      ctx.fillStyle = '#4a5730';
      rr(2.3, -9.5, 3.5, 2.9, 0.6);
      ctx.fill();
      ctx.fillStyle = '#c9a13e';
      for (let bI = 0; bI < 4; bI++) ctx.fillRect(2.55 + bI * 0.85, -9.5, 0.55, 1.15);
    }
    // Belt + canteen + dump pouch
    ctx.fillStyle = 'rgba(12,12,9,0.85)';
    ctx.fillRect(-3.2, -8.7, 6.7, 1.05);
    ctx.fillStyle = '#3d4c2c';
    rr(-3.1, -8.5, 1.7, 2.2, 0.6);
    ctx.fill();

    // Shoulder patch: Brazil flag / faction patch / medic cross / rebel armband
    if (sq.faction === 'brasil' && !pal.isRebel && sol.role !== 'medico') {
      ctx.fillStyle = '#2f6d34';
      ctx.fillRect(-3.35, -15.0, 3.1, 2.1);
      ctx.fillStyle = '#d4b038';
      ctx.beginPath();
      ctx.moveTo(-1.8, -14.85);
      ctx.lineTo(-0.55, -13.95);
      ctx.lineTo(-1.8, -13.05);
      ctx.lineTo(-3.05, -13.95);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#264878';
      ctx.beginPath();
      ctx.arc(-1.8, -13.95, 0.52, 0, Math.PI * 2);
      ctx.fill();
    } else if (sol.role === 'medico') {
      ctx.fillStyle = '#e8ebea';
      ctx.fillRect(-3.35, -15.0, 3.0, 2.1);
      ctx.fillStyle = '#b01e1e';
      ctx.fillRect(-2.15, -14.85, 0.65, 1.8);
      ctx.fillRect(-2.75, -14.28, 1.85, 0.65);
    } else if (pal.isRebel) {
      ctx.fillStyle = '#a83a2a';
      ctx.fillRect(-3.5, -14.6, 3.3, 1.5);
    } else {
      ctx.fillStyle = pal.band;
      ctx.fillRect(-3.35, -15.0, 3.0, 2.1);
      ctx.fillStyle = 'rgba(255,240,200,0.55)';
      ctx.fillRect(-3.35, -14.15, 3.0, 0.45);
    }

    // --- Head ----------------------------------------------------------------
    ctx.fillStyle = sol.skinTone || '#8b6a4e';
    ctx.fillRect(-0.7, -16.4, 1.9, 1.8); // neck
    ctx.strokeStyle = OUT;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.arc(0.45, -17.9, 2.62, 0, Math.PI * 2);
    ctx.fillStyle = sol.skinTone || '#8b6a4e';
    ctx.fill();
    ctx.stroke();
    // Nose + jaw shading (profile toward +x)
    ctx.beginPath();
    ctx.moveTo(2.75, -18.1);
    ctx.lineTo(3.45, -17.55);
    ctx.lineTo(2.7, -17.25);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.beginPath();
    ctx.arc(0.2, -16.9, 2.0, 0.25, Math.PI - 0.4);
    ctx.fill();
    if (faceVar & 1) {
      // Beard
      ctx.fillStyle = 'rgba(38,28,20,0.9)';
      ctx.beginPath();
      ctx.arc(1.15, -16.85, 1.75, -0.5, Math.PI * 0.72);
      ctx.lineTo(0.4, -16.2);
      ctx.closePath();
      ctx.fill();
    }
    if (sol.role === 'fpv') {
      // FPV goggles over the eyes + strap
      ctx.fillStyle = '#22252a';
      rr(0.9, -19.15, 2.9, 1.9, 0.6);
      ctx.fill();
      ctx.fillStyle = '#3d4a55';
      ctx.fillRect(3.15, -18.85, 0.55, 1.3);
      ctx.fillStyle = '#15171a';
      ctx.fillRect(-2.2, -18.75, 3.2, 0.85);
    } else if (faceVar & 2) {
      ctx.fillStyle = '#14161a';
      ctx.fillRect(1.15, -18.75, 2.15, 0.95);
      ctx.fillRect(-0.6, -18.6, 1.8, 0.45);
    } else {
      ctx.fillStyle = '#1c1610';
      ctx.beginPath();
      ctx.arc(2.25, -18.25, 0.34, 0, Math.PI * 2);
      ctx.fill();
    }

    // --- Helmet / hat by role & variant ---------------------------------------
    if (sol.role === 'sniper') {
      // Ghillie hood: dome + hanging strips over the shoulders
      ctx.fillStyle = '#2a3622';
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.arc(0.15, -18.3, 3.35, Math.PI * 0.92, Math.PI * 2.08);
      ctx.lineTo(3.2, -16.9);
      ctx.lineTo(-3.2, -16.9);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#33402a';
      ctx.lineWidth = 1.15;
      ctx.lineCap = 'round';
      for (let sI = 0; sI < 7; sI++) {
        const sx = -3.1 + sI * 1.05;
        ctx.beginPath();
        ctx.moveTo(sx, -17.4 + this.hash01(sI * 7) * 0.8);
        ctx.lineTo(sx + (this.hash01(sI * 13) - 0.5) * 1.4, -13.6 - this.hash01(sI * 3) * 1.6);
        ctx.stroke();
      }
    } else if (pal.isRebel && sol.helmetVariant === 2) {
      // Bandana with knot tails at the back
      ctx.fillStyle = pal.helmet;
      ctx.beginPath();
      ctx.arc(0.3, -18.35, 2.8, Math.PI * 0.95, Math.PI * 2.05);
      ctx.lineTo(2.9, -17.9);
      ctx.lineTo(-2.5, -17.9);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-2.75, -18.55, 5.7, 1.15);
      ctx.beginPath();
      ctx.moveTo(-2.6, -17.9);
      ctx.lineTo(-4.1, -15.7);
      ctx.lineTo(-2.9, -15.4);
      ctx.lineTo(-2.0, -17.6);
      ctx.closePath();
      ctx.fill();
    } else if (pal.isRebel && sol.helmetVariant === 1) {
      // Civil cap, brim forward
      ctx.fillStyle = pal.helmet;
      ctx.beginPath();
      ctx.arc(0.3, -18.5, 2.75, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(1.6, -18.75, 2.6, 0.8);
    } else if (sol.role === 'comandante') {
      // Officer cap: flat dome, visor, gold band
      ctx.fillStyle = pal.helmet;
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(-2.7, -18.6);
      ctx.quadraticCurveTo(0, -21.9, 2.9, -18.6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#d4b038';
      ctx.fillRect(-2.7, -19.15, 5.6, 0.65);
      ctx.fillStyle = '#1c1e1a';
      ctx.beginPath();
      ctx.moveTo(1.7, -18.65);
      ctx.lineTo(4.3, -18.25);
      ctx.lineTo(1.9, -17.95);
      ctx.closePath();
      ctx.fill();
    } else {
      // Combat helmet / engineer hard-hat / medic white helmet
      ctx.fillStyle = pal.helmet;
      ctx.strokeStyle = OUT;
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      ctx.arc(0.15, -18.45, 3.18, Math.PI * 0.94, Math.PI * 2.06);
      ctx.lineTo(3.05, -17.85);
      ctx.lineTo(-2.95, -17.85);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // NW highlight on the shell + rim
      ctx.fillStyle = 'rgba(255,240,200,0.16)';
      ctx.beginPath();
      ctx.arc(-0.7, -19.6, 1.9, Math.PI * 1.05, Math.PI * 1.62);
      ctx.lineTo(-0.2, -18.9);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(-3.05, -18.25, 6.25, 0.85);
      if (sol.role === 'engenheiro') {
        ctx.fillStyle = '#b47d1e';
        ctx.fillRect(-3.5, -18.05, 7.4, 0.95); // hard-hat brim all round
        ctx.fillStyle = 'rgba(255,240,200,0.25)';
        ctx.fillRect(-0.55, -21.55, 1.1, 2.2); // centre ridge
      } else if (sol.role === 'medico') {
        ctx.fillStyle = '#b01e1e';
        ctx.fillRect(-0.35, -21.3, 1.05, 2.5);
        ctx.fillRect(-1.05, -20.6, 2.45, 1.05);
      } else {
        // Country band (Brasil: verde+amarelo) + NVG mount + variant details
        if (!pal.isRebel) {
          ctx.fillStyle = pal.band;
          ctx.fillRect(-2.95, -19.35, 6.0, 1.05);
          if (sq.faction === 'brasil') {
            ctx.fillStyle = '#d4b038';
            ctx.fillRect(-2.95, -18.75, 6.0, 0.45);
          }
        }
        ctx.fillStyle = '#1c1e1a';
        ctx.fillRect(2.35, -20.15, 1.15, 1.5); // NVG mount at the front
        if (sol.helmetVariant === 1) {
          // Scrim strips hanging off the shell
          ctx.strokeStyle = 'rgba(40,46,32,0.9)';
          ctx.lineWidth = 1.0;
          ctx.lineCap = 'round';
          for (let sI = 0; sI < 5; sI++) {
            const sx = -2.6 + sI * 1.35;
            ctx.beginPath();
            ctx.moveTo(sx, -19.6);
            ctx.lineTo(sx + (this.hash01(sI * 19) - 0.5), -17.5);
            ctx.stroke();
          }
        } else if (sol.helmetVariant === 2) {
          // Goggles pushed up on the helmet
          ctx.fillStyle = '#22252a';
          rr(1.15, -20.7, 2.3, 1.35, 0.5);
          ctx.fill();
          ctx.fillStyle = '#46545e';
          ctx.fillRect(2.7, -20.45, 0.6, 0.9);
        }
      }
      // Chin strap
      ctx.strokeStyle = 'rgba(16,16,12,0.8)';
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(-1.9, -17.9);
      ctx.quadraticCurveTo(0.4, -16.1, 2.15, -17.5);
      ctx.stroke();
    }

    this.soldierKitCache.set(key, canvas);
    return canvas;
  }

  /** Two-segment arm: sleeve, elbow pad, glove hand. */
  private drawArm(
    ctx: CanvasRenderingContext2D,
    sx: number, sy: number, ex: number, ey: number, hx: number, hy: number,
    sleeve: string
  ) {
    ctx.strokeStyle = '#101208';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.lineTo(hx, hy);
    ctx.stroke();
    ctx.strokeStyle = sleeve;
    ctx.lineWidth = 2.45;
    ctx.stroke();
    ctx.fillStyle = 'rgba(20,22,16,0.85)';
    ctx.beginPath();
    ctx.arc(ex, ey, 1.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2c2a24';
    ctx.beginPath();
    ctx.arc(hx, hy, 1.15, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Weapon painted along +x from the grip origin; caller rotates/flips.
   *  Returns muzzle length so the caller can place flash/casing. */
  private drawWeapon(
    ctx: CanvasRenderingContext2D,
    sol: Soldier,
    opts: { bipod: boolean; magDrop: number; detail: boolean; backblast: boolean }
  ): number {
    const OUT = '#0e100c';
    const body = '#262a24';
    const dark = '#171a15';
    const isRebelGun = sol.role === 'rebelde_ak' || sol.role === 'milicia';
    ctx.lineJoin = 'round';

    if (sol.role === 'rocket' || sol.role === 'manpads' || sol.role === 'rebelde_rpg' || sol.role === 'rebelde_aa') {
      const manpads = sol.role === 'manpads' || sol.role === 'rebelde_aa';
      // Tube on the shoulder, bell at the back
      ctx.fillStyle = OUT;
      ctx.beginPath();
      ctx.roundRect(-6.4, -2.15, 14.2, 4.3, 1.6);
      ctx.fill();
      ctx.fillStyle = manpads ? '#3c4a34' : '#4e6329';
      ctx.beginPath();
      ctx.roundRect(-6.0, -1.75, 13.4, 3.5, 1.4);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,240,200,0.16)';
      ctx.fillRect(-6.0, -1.75, 13.4, 1.1);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      for (const rx of [-3.4, 0.6, 4.4]) ctx.fillRect(rx, -1.75, 0.85, 3.5);
      ctx.fillStyle = '#262920';
      ctx.beginPath();
      ctx.moveTo(-6.2, -2.5);
      ctx.lineTo(-8.9, -3.1);
      ctx.lineTo(-8.9, 3.1);
      ctx.lineTo(-6.2, 2.5);
      ctx.closePath();
      ctx.fill();
      if (manpads) {
        // Gripstock + sight box (no warhead cone: missile lives in the tube)
        ctx.fillStyle = dark;
        ctx.fillRect(-0.6, 1.6, 3.4, 2.6);
        ctx.fillRect(2.2, -4.3, 3.2, 2.6);
        ctx.fillStyle = '#46545e';
        ctx.fillRect(4.9, -3.9, 0.7, 1.8);
        ctx.fillStyle = '#c23b2e';
        ctx.fillRect(-6.0, -1.75, 1.1, 3.5);
      } else {
        // RPG/AT warhead cone at the muzzle
        ctx.fillStyle = '#5c6636';
        ctx.strokeStyle = OUT;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(11.6, 0);
        ctx.lineTo(7.2, -2.35);
        ctx.lineTo(7.2, 2.35);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#39431f';
        ctx.fillRect(6.6, -1.5, 1.1, 3.0);
        ctx.fillStyle = dark;
        ctx.fillRect(0.4, -3.6, 1.7, 1.9); // optical sight
      }
      if (opts.backblast) {
        ctx.fillStyle = 'rgba(232,196,120,0.8)';
        ctx.beginPath();
        ctx.moveTo(-8.9, -1.6);
        ctx.lineTo(-19, -4.6);
        ctx.lineTo(-16.5, 0);
        ctx.lineTo(-19, 4.6);
        ctx.lineTo(-8.9, 1.6);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(200,190,170,0.45)';
        ctx.beginPath();
        ctx.arc(-19.5, 0, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      return manpads ? 7.6 : 11.6;
    }

    if (sol.role === 'mg') {
      // Long receiver, heavy barrel, carry handle, bipod, belt feed
      ctx.fillStyle = OUT;
      ctx.beginPath();
      ctx.roundRect(-4.6, -1.75, 9.6, 3.5, 0.9);
      ctx.fill();
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.roundRect(-4.2, -1.4, 8.9, 2.8, 0.8);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.fillRect(4.6, -0.95, 6.6, 1.9); // barrel jacket
      ctx.fillRect(11.0, -1.25, 1.5, 2.5); // muzzle booster
      ctx.strokeStyle = dark;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(-1.6, -1.5);
      ctx.quadraticCurveTo(1.2, -3.9, 4.0, -1.5); // carry handle
      ctx.stroke();
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.moveTo(-4.4, -1.2);
      ctx.lineTo(-7.2, -0.5);
      ctx.lineTo(-7.2, 1.9);
      ctx.lineTo(-4.4, 1.5);
      ctx.closePath();
      ctx.fill(); // stock
      ctx.fillRect(-2.2, 1.3, 1.5, 2.7); // pistol grip
      ctx.fillStyle = '#39402e';
      ctx.fillRect(0.4, -0.4, 3.4, 1.9); // feed cover
      if (opts.bipod) {
        ctx.strokeStyle = dark;
        ctx.lineWidth = 1.25;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(8.6, 0.9);
        ctx.lineTo(6.6, 6.4);
        ctx.moveTo(8.6, 0.9);
        ctx.lineTo(11.2, 6.4);
        ctx.stroke();
      }
      return 12.5;
    }

    if (sol.role === 'sniper') {
      // Very long barrel + suppressor, big scope, bipod, cheek stock
      ctx.fillStyle = dark;
      ctx.fillRect(3.2, -0.62, 9.6, 1.25);
      ctx.beginPath();
      ctx.roundRect(11.6, -1.05, 3.0, 2.1, 0.8);
      ctx.fill();
      ctx.fillStyle = OUT;
      ctx.beginPath();
      ctx.roundRect(-3.4, -1.25, 7.0, 2.5, 0.8);
      ctx.fill();
      ctx.fillStyle = '#20261e';
      ctx.beginPath();
      ctx.roundRect(-3.0, -0.95, 6.3, 1.9, 0.7);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.beginPath();
      ctx.moveTo(-3.2, -1.1);
      ctx.lineTo(-6.6, -0.4);
      ctx.lineTo(-6.6, 1.9);
      ctx.lineTo(-3.2, 1.2);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-1.4, 0.9, 1.35, 2.5);
      // Scope: tube, bells, turret, lens glint
      ctx.fillStyle = '#14161a';
      ctx.beginPath();
      ctx.roundRect(-1.9, -3.15, 5.6, 1.5, 0.7);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(3.75, -2.4, 0.85, 1.15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5d7d8c';
      ctx.beginPath();
      ctx.ellipse(4.25, -2.4, 0.42, 0.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.fillRect(0.55, -4.05, 1.15, 1.0);
      ctx.fillRect(-0.6, -1.7, 0.8, 0.9);
      ctx.fillRect(2.2, -1.7, 0.8, 0.9);
      if (opts.bipod) {
        ctx.strokeStyle = dark;
        ctx.lineWidth = 1.15;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(6.4, 0.6);
        ctx.lineTo(4.8, 5.6);
        ctx.moveTo(6.4, 0.6);
        ctx.lineTo(8.8, 5.6);
        ctx.stroke();
      }
      return 14.6;
    }

    // Rifle family (fuzileiro / granadeiro / engenheiro / comandante / rebel AK)
    const wood = isRebelGun ? '#7a5230' : null;
    ctx.fillStyle = OUT;
    ctx.beginPath();
    ctx.roundRect(-3.6, -1.35, 7.6, 2.7, 0.8);
    ctx.fill();
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.roundRect(-3.25, -1.05, 6.9, 2.1, 0.7);
    ctx.fill();
    // Stock
    ctx.fillStyle = wood ?? dark;
    ctx.beginPath();
    ctx.moveTo(-3.4, -1.15);
    ctx.lineTo(-6.3, -0.55);
    ctx.lineTo(-6.3, 1.75);
    ctx.lineTo(-3.4, 1.15);
    ctx.closePath();
    ctx.fill();
    // Handguard + barrel + muzzle
    ctx.fillStyle = wood ?? '#31362c';
    ctx.beginPath();
    ctx.roundRect(3.4, -1.0, 4.1, 2.0, 0.7);
    ctx.fill();
    if (opts.detail) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      for (let vI = 0; vI < 3; vI++) ctx.fillRect(4.1 + vI * 1.15, -0.55, 0.55, 1.1);
    }
    ctx.fillStyle = dark;
    ctx.fillRect(7.4, -0.55, 2.5, 1.1);
    ctx.fillRect(9.7, -0.85, 1.15, 1.7);
    if (sol.role === 'granadeiro') {
      // Fat underbarrel 40mm tube
      ctx.fillStyle = '#1e211b';
      ctx.beginPath();
      ctx.roundRect(2.9, 0.95, 5.2, 2.15, 0.95);
      ctx.fill();
      ctx.fillStyle = '#39402e';
      ctx.fillRect(7.3, 1.25, 0.8, 1.55);
    }
    // Curved magazine (AK curves harder), drops out while reloading
    const magCurve = isRebelGun ? 1.5 : 0.85;
    ctx.fillStyle = isRebelGun ? '#3a332a' : '#1e211b';
    ctx.strokeStyle = OUT;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(0.55, 0.95 + opts.magDrop);
    ctx.quadraticCurveTo(0.75 + magCurve * 0.4, 2.9 + opts.magDrop, 1.15 + magCurve, 4.15 + opts.magDrop);
    ctx.lineTo(2.45 + magCurve, 3.75 + opts.magDrop);
    ctx.quadraticCurveTo(2.15 + magCurve * 0.35, 2.2 + opts.magDrop, 2.15, 0.95 + opts.magDrop);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Pistol grip + trigger guard
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.moveTo(-1.75, 0.9);
    ctx.lineTo(-0.55, 0.9);
    ctx.lineTo(-1.05, 3.05);
    ctx.lineTo(-2.15, 2.85);
    ctx.closePath();
    ctx.fill();
    if (!isRebelGun) {
      // Red-dot sight + foregrip
      ctx.fillStyle = '#14161a';
      ctx.fillRect(0.7, -2.75, 1.9, 1.65);
      ctx.fillStyle = '#7d2a22';
      ctx.beginPath();
      ctx.arc(2.05, -1.95, 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = dark;
      ctx.fillRect(4.9, 0.95, 1.05, 2.1);
    } else {
      ctx.fillStyle = dark;
      ctx.fillRect(6.9, -2.15, 0.7, 1.3); // AK front sight post
    }
    return 10.85;
  }

  private drawSquad(ctx: CanvasRenderingContext2D, sq: Squad, time: number) {
    const teamBandColor =
      sq.team === 'player' ? '#3d6999' : sq.team === 'enemy' ? '#9e3834' : '#a87028';
    const detail = this.currentZoom >= 0.42;
    const ordered = [...sq.soldiers].sort((a, b) => a.y - b.y);

    for (const sol of ordered) {
      if (sol.state === 'dead') continue;
      const pal = this.soldierPalette(sq, sol);
      const scale = sol.heightScale * 1.72;
      const widthScale = 0.94 + this.hash01(sol.id * 13 + 1) * 0.12;
      const isSurrendered = sq.surrendered || sol.action === 'surrendered';
      const isRunning = sol.action === 'running';
      const isWalking = sol.action === 'walking' || sol.action === 'entering' || sol.action === 'exiting';
      const isMoving = isRunning || isWalking || sol.action === 'carrying';
      const isDigging = sol.action === 'digging';
      const isBuilding = sol.action === 'building';
      const isCarrying = sol.action === 'carrying';
      const isDragging = sol.action === 'dragging';
      const isTreating = isDragging && sol.role === 'medico';
      const isReloading = sol.action === 'reloading' || sol.reloadTimer > 0;
      const isFiring = sol.action === 'firing' || sol.recoilTimer > 0;
      const aimX = Math.cos(sol.angle);
      const aimY = Math.sin(sol.angle);
      const facing = aimX >= -0.05 ? 1 : -1;

      // --- Incapacitated: prone body, dropped weapon, pulsing cross badge ---
      if (sol.state === 'downed') {
        ctx.save();
        ctx.translate(sol.x, sol.y);
        ctx.scale(scale, scale);
        ctx.fillStyle = 'rgba(10, 11, 8, 0.4)';
        ctx.beginPath();
        ctx.ellipse(2.2, 2.4, 8.6, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(94, 22, 20, 0.55)';
        ctx.beginPath();
        ctx.ellipse(0.5, 1.2, 5.6, 2.5, 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.rotate(Math.atan2(aimY * 0.62, aimX));
        // Legs trailing, one bent
        ctx.strokeStyle = '#101208';
        ctx.lineWidth = 3.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-2.5, 0.4);
        ctx.lineTo(-8.6, 1.4);
        ctx.moveTo(-2.5, -0.7);
        ctx.lineTo(-6.2, -2.6);
        ctx.lineTo(-9.2, -1.8);
        ctx.stroke();
        ctx.strokeStyle = pal.pants;
        ctx.lineWidth = 2.8;
        ctx.stroke();
        ctx.fillStyle = '#181815';
        ctx.fillRect(-10.3, 0.5, 2.6, 1.8);
        ctx.fillRect(-10.6, -2.7, 2.6, 1.8);
        // Torso + pack + helmet, arm flung out
        ctx.fillStyle = pal.pack;
        ctx.beginPath();
        ctx.roundRect(-3.4, -3.1, 6.4, 3.4, 1.4);
        ctx.fill();
        ctx.fillStyle = pal.jacket;
        ctx.beginPath();
        ctx.roundRect(-3.2, -1.2, 6.8, 3.9, 1.7);
        ctx.fill();
        ctx.fillStyle = pal.vest;
        ctx.fillRect(0.4, -1.0, 3.0, 3.4);
        ctx.strokeStyle = pal.jacket;
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        ctx.moveTo(2.8, 1.8);
        ctx.lineTo(6.4, 4.2);
        ctx.stroke();
        ctx.fillStyle = sol.skinTone || '#8b6a4e';
        ctx.beginPath();
        ctx.arc(4.9, 0.3, 2.35, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = pal.helmet;
        ctx.beginPath();
        ctx.arc(4.55, -0.35, 2.75, Math.PI * 0.9, Math.PI * 2.05);
        ctx.lineTo(6.9, 0.5);
        ctx.lineTo(2.2, 0.5);
        ctx.closePath();
        ctx.fill();
        // Dropped rifle beside the body
        ctx.save();
        ctx.translate(1.5, 5.6);
        ctx.rotate(0.35);
        ctx.scale(0.92, 0.92);
        this.drawWeapon(ctx, sol.role === 'medico' || sol.role === 'fpv' ? { ...sol, role: 'fuzileiro' } : sol, {
          bipod: false, magDrop: 0, detail: false, backblast: false,
        });
        ctx.restore();
        ctx.restore();
        // Cross badge floats above so the medic target reads at any zoom
        const pulse = 0.82 + 0.18 * Math.sin(time * 5 + sol.id);
        ctx.save();
        ctx.translate(sol.x, sol.y - 20);
        ctx.fillStyle = `rgba(127, 35, 35, ${pulse})`;
        ctx.strokeStyle = '#181412';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, 5.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#f0ead8';
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.moveTo(-3, 0);
        ctx.lineTo(3, 0);
        ctx.moveTo(0, -3);
        ctx.lineTo(0, 3);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      ctx.save();
      ctx.translate(sol.x, sol.y);

      // Standing in floodwater (Round G): pool around the boots + ripple.
      // Drawn under the bigger body; a second ripple after the boots sells
      // the waterline over the boot tops.
      if (sol.trenchFlood > 0.3) {
        ctx.fillStyle = `rgba(52, 76, 80, ${0.3 + 0.4 * sol.trenchFlood})`;
        ctx.beginPath();
        ctx.ellipse(0, 3.4, 11.5, 4.6, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Selection: dark under-ring + cream ring + corner ticks, sized to the
      // bigger silhouette so it never hides under the boots.
      if (sq.selected) {
        const pulse = 0.78 + 0.22 * Math.sin(time * 4 + sq.id * 1.7);
        ctx.strokeStyle = 'rgba(16, 15, 10, 0.85)';
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.ellipse(0, 2.2, 13.8, 8.2, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(240, 217, 140, ${pulse})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.ellipse(0, 2.2, 13.8, 8.2, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            ctx.moveTo(sx * 17.2, 2.2 + sy * 6.4);
            ctx.lineTo(sx * 17.2, 2.2 + sy * 10.6);
            ctx.lineTo(sx * 13.0, 2.2 + sy * 10.6);
          }
        }
        ctx.stroke();
      }

      // Cast shadow to the SE, elongated by the taller figure
      ctx.fillStyle = 'rgba(10, 11, 8, 0.4)';
      ctx.beginPath();
      ctx.moveTo(-3.4, 0.6);
      ctx.lineTo(3.4, 0.6);
      ctx.lineTo(17.5 * scale * 0.72, 10.5 * scale * 0.72);
      ctx.lineTo(11.5 * scale * 0.72, 12.6 * scale * 0.72);
      ctx.closePath();
      ctx.fill();

      if (sq.garrisonTransition === 'entering' && sq.garrisonTransitionTimer < 0.28) {
        ctx.globalAlpha = Math.max(0.25, sq.garrisonTransitionTimer / 0.28);
      }

      ctx.scale(scale, scale);

      // --- Pose --------------------------------------------------------------
      const digBend = isDigging ? 0.5 + 0.5 * Math.cos(sol.workAnimPhase) : 0;
      const suppressionCrouch =
        !isRunning && sol.suppressed > 0.3 ? Math.min(2.7, (sol.suppressed - 0.3) * 3.8) : 0;
      const kneeling =
        isSurrendered ||
        isTreating ||
        (sol.inCover && !isMoving && !isDigging && !isBuilding && !isDragging);
      const crouchShift = isSurrendered
        ? 3.6
        : isTreating
        ? 3.3
        : kneeling
        ? 2.7
        : isDragging
        ? 1.7
        : isDigging
        ? 0.9 + digBend * 2.1
        : isBuilding
        ? 1.1
        : suppressionCrouch;
      const bob = isMoving
        ? Math.abs(Math.cos(sol.walkPhase)) * (isRunning ? 1.05 : 0.7)
        : Math.sin(time * 2.1 + sol.id * 1.37) * 0.16; // idle breathing
      const lean =
        (isRunning ? 0.17 : isWalking ? 0.08 : 0) * facing +
        (isDragging && !isTreating ? -0.15 * facing : 0) +
        (isDigging ? facing * (0.22 + digBend * 0.38) : 0) +
        (isBuilding ? facing * 0.16 : 0) +
        (suppressionCrouch > 0.4 ? facing * 0.13 : 0) +
        (isSurrendered ? -0.05 * facing : 0);
      const hipY = -8.4 + crouchShift - bob;
      const shoulderX = 0.9 * facing;
      const shoulderY = -13.9;

      // --- Legs (two segments, kneepads, boots with toes) ---------------------
      const strideAmp = isRunning ? 4.7 : isWalking || isCarrying ? 3.5 : isDragging ? 2.2 : 0;
      const ph = sol.walkPhase;
      type Leg = { hipX: number; kneeX: number; kneeY: number; footX: number; footY: number; far: boolean };
      let legs: Leg[];
      if (isSurrendered) {
        // Both knees on the ground, feet trailing behind
        legs = [
          { hipX: -1.2, kneeX: -2.0, kneeY: -0.7, footX: -5.4 * facing, footY: -0.5, far: true },
          { hipX: 1.2, kneeX: 2.1, kneeY: -0.7, footX: -4.2 * facing, footY: -0.4, far: false },
        ];
      } else if (kneeling) {
        // One knee down (in cover / treating), front foot planted
        legs = [
          { hipX: -1.1 * facing, kneeX: -1.9 * facing, kneeY: -0.7, footX: -5.2 * facing, footY: -0.5, far: true },
          { hipX: 1.2 * facing, kneeX: 4.0 * facing, kneeY: -4.4, footX: 3.7 * facing, footY: -0.2, far: false },
        ];
      } else if (strideAmp > 0) {
        const mk = (phase: number, far: boolean): Leg => {
          const swing = Math.sin(ph + phase);
          const lift = Math.max(0, Math.cos(ph + phase)) * (isRunning ? 2.3 : 1.4);
          const footX = swing * strideAmp * facing + (far ? -0.7 : 0.7);
          return {
            hipX: (far ? -1.1 : 1.2) * facing,
            kneeX: (footX + (far ? -1.1 : 1.2) * facing) * 0.5 + facing * (1.5 + lift * 0.55),
            kneeY: (hipY - lift) * 0.52,
            footX,
            footY: -0.25 - lift,
            far,
          };
        };
        legs = [mk(Math.PI, true), mk(0, false)];
      } else {
        // Standing / crouched stance, knees bent by suppression or work
        const bend = crouchShift * 0.85 + (isDigging ? digBend * 1.2 : 0);
        legs = [
          { hipX: -1.2, kneeX: -2.7 + facing * bend * 0.5, kneeY: hipY * 0.55, footX: -2.9, footY: -0.25, far: true },
          { hipX: 1.2, kneeX: 2.8 + facing * bend * 0.6, kneeY: hipY * 0.55, footX: 3.0, footY: -0.2, far: false },
        ];
      }
      for (const leg of legs) {
        ctx.strokeStyle = '#101208';
        ctx.lineWidth = 4.15;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(leg.hipX, hipY);
        ctx.lineTo(leg.kneeX, leg.kneeY);
        ctx.lineTo(leg.footX, leg.footY - 0.7);
        ctx.stroke();
        ctx.strokeStyle = pal.pants;
        ctx.lineWidth = 3.05;
        ctx.stroke();
        if (leg.far) {
          ctx.strokeStyle = 'rgba(0,0,0,0.3)';
          ctx.stroke();
        }
        // Kneepad
        ctx.fillStyle = '#23281e';
        ctx.beginPath();
        ctx.ellipse(leg.kneeX + facing * 0.55, leg.kneeY, 1.35, 1.6, 0, 0, Math.PI * 2);
        ctx.fill();
        // Boot: toe toward facing, thick sole
        ctx.fillStyle = '#171713';
        ctx.beginPath();
        ctx.moveTo(leg.footX - 1.55, leg.footY - 1.75);
        ctx.lineTo(leg.footX + 0.9, leg.footY - 1.75);
        ctx.lineTo(leg.footX + 2.15 * facing, leg.footY - 0.55);
        ctx.lineTo(leg.footX + 2.15 * facing, leg.footY);
        ctx.lineTo(leg.footX - 1.55, leg.footY);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(255,240,200,0.14)';
        ctx.fillRect(leg.footX - 1.55, leg.footY - 1.75, 2.45, 0.55);
      }

      // Flood ripple over the boot tops (Round G waterline)
      if (sol.trenchFlood > 0.3) {
        const phase = (time * 1.8 + sol.id * 0.37) % 1;
        ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.45})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.ellipse(0, 1.9, 3.4 + phase * 5.4, (3.4 + phase * 5.4) * 0.4, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // --- Upper body: painted kit sprite + arms + weapon ----------------------
      const mortarDeployed =
        sol.role === 'morteiro' && !isMoving && !isSurrendered && !isDigging && !isBuilding;
      const kit = this.getSoldierKit(sq, sol, pal, !mortarDeployed);

      ctx.save();
      ctx.translate(0, crouchShift - bob);
      ctx.translate(0, -8.4);
      ctx.rotate(lean);
      ctx.translate(0, 8.4);
      // Sprite blit (flipped when facing left), width varies per soldier
      ctx.save();
      ctx.scale(facing * widthScale, 1);
      ctx.drawImage(kit, -12.5, -28.5, 22.5, 29.5);
      ctx.restore();

      const sleeve = pal.jacket;
      const farSleeve = pal.jacket;
      const recoil = isFiring ? Math.min(1, sol.recoilTimer / 0.18) : 0;

      if (isSurrendered) {
        // Kneeling, both arms up holding the weapon overhead
        const handsY = -23.6;
        this.drawArm(ctx, -1.6, -14.2, -3.6, -19.2, -3.1, handsY, farSleeve);
        this.drawArm(ctx, 1.9, -14.2, 3.9, -19.2, 3.1, handsY, sleeve);
        ctx.save();
        ctx.translate(0, handsY - 0.7);
        ctx.scale(0.94, 0.94);
        this.drawWeapon(ctx, sol.role === 'medico' || sol.role === 'fpv' || sol.role === 'morteiro'
          ? { ...sol, role: 'fuzileiro' }
          : sol, { bipod: false, magDrop: 0, detail, backblast: false });
        ctx.restore();
        if (sol.id === ordered[0]?.id) {
          const wave = Math.sin(time * 7 + sq.id) * 1.7;
          ctx.strokeStyle = '#b9b6ac';
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.moveTo(3.4, -13.5);
          ctx.lineTo(4.4, -27.5);
          ctx.stroke();
          ctx.fillStyle = '#f3f2ed';
          ctx.strokeStyle = '#6c6b64';
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(4.4, -27.5);
          ctx.lineTo(12.6, -26.4 + wave);
          ctx.lineTo(12.0, -21.6 + wave * 0.7);
          ctx.lineTo(4.4, -22.8);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      } else if (isDigging) {
        // Shovel cycle toward the trench: bite -> lift -> toss, dirt arc
        const cycle = (((sol.workAnimPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2);
        const handX = 1.8 * facing;
        const handY = -11.4;
        const reach = 5.6 + digBend * 5.4;
        const tipX = handX + aimX * reach;
        const tipY = handY + aimY * reach * 0.62 + digBend * 7.6 - (1 - digBend) * 3.8;
        ctx.fillStyle = 'rgba(94, 72, 46, 0.92)';
        ctx.beginPath();
        ctx.ellipse(-aimX * 9.5, 2.4 - aimY * 3, 5.2 + digBend * 0.9, 2.5, 0, 0, Math.PI * 2);
        ctx.fill();
        this.drawArm(ctx, -1.3 * facing, -13.6, handX + aimX * 1.2, handY + aimY * 1.2 + digBend * 1.6,
          handX + aimX * 2.7, handY + aimY * 1.7 + digBend * 2.2, farSleeve);
        this.drawArm(ctx, 1.7 * facing, -13.4, handX + aimX * 3.2, handY + aimY * 2.2 + digBend * 2.6,
          handX + aimX * 4.7, handY + aimY * 3.0 + digBend * 3.8, sleeve);
        ctx.strokeStyle = '#6b4c2d';
        ctx.lineWidth = 1.75;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(handX - aimX * 2.4, handY - 2.8 - (1 - digBend) * 1.8);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
        ctx.save();
        ctx.translate(tipX, tipY);
        ctx.rotate(Math.atan2(aimY * 0.62 + digBend * 0.95, aimX || 0.001));
        ctx.fillStyle = '#82898c';
        ctx.strokeStyle = '#2c2e2c';
        ctx.lineWidth = 0.65;
        ctx.beginPath();
        ctx.moveTo(0, -2.2);
        ctx.lineTo(4.3, -0.8);
        ctx.lineTo(4.3, 1.3);
        ctx.lineTo(0, 2.2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        if (cycle > 0.08 && cycle < 0.5) {
          ctx.fillStyle = '#6e5436';
          for (let i = 0; i < 6; i++) {
            const t = (cycle - 0.08) / 0.42 - i * 0.085;
            if (t < 0 || t > 1) continue;
            const jx = Math.sin(sol.id * 12.9 + i * 47.3) * 2.7;
            const cx = tipX - aimX * 16.5 * t + jx * t;
            const cy = tipY - 12 * t + 16.5 * t * t - aimY * 4 * t;
            const r = 1.7 - t * 0.8 - i * 0.13;
            if (r > 0.4) ctx.fillRect(cx - r * 0.5, cy - r * 0.5, r, r);
          }
        }
        if (digBend > 0.82) {
          ctx.fillStyle = `rgba(140, 116, 84, ${(digBend - 0.82) * 1.7})`;
          ctx.beginPath();
          ctx.ellipse(tipX + aimX * 2.2, tipY + 1.7, 4.1, 1.9, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (isBuilding) {
        // Hammer swing, other hand steadies a plank
        const swing = Math.sin(sol.workAnimPhase);
        const hx = (5.6 + swing * 1.6) * facing;
        const hy = -13.2 - Math.max(0, swing) * 4.6 + Math.max(0, -swing) * 2.6;
        ctx.fillStyle = '#8a683e';
        ctx.strokeStyle = '#241a0f';
        ctx.lineWidth = 0.7;
        ctx.fillRect(6.3 * facing - 0.85, -12.6, 1.7, 12.4);
        ctx.strokeRect(6.3 * facing - 0.85, -12.6, 1.7, 12.4);
        this.drawArm(ctx, -1.2 * facing, -13.6, 2.4 * facing, -11.4, 6.1 * facing, -9.8, farSleeve);
        this.drawArm(ctx, 1.8 * facing, -13.6, 3.6 * facing, -12.4, hx, hy, sleeve);
        ctx.strokeStyle = '#69492a';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(hx - facing * 1.7, hy + 1.7);
        ctx.lineTo(hx + facing * 0.6, hy - 1.5);
        ctx.stroke();
        ctx.fillStyle = '#7d8386';
        ctx.fillRect(hx - 0.4 + facing * 0.2, hy - 2.9, 3.9 * facing, 2.0);
        if (swing < -0.86) {
          ctx.fillStyle = 'rgba(220,200,160,0.75)';
          ctx.beginPath();
          ctx.arc(6.3 * facing, -11.2, 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (isCarrying) {
        // Supply crate across the chest, arms under it
        this.drawArm(ctx, -1.4 * facing, -13.4, 0.6 * facing, -10.2, 3.4 * facing, -9.4, farSleeve);
        ctx.fillStyle = '#755633';
        ctx.strokeStyle = '#241a0f';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.roundRect(-1.4, -13.6, 6.6, 4.5, 0.7);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = 'rgba(36,26,15,0.65)';
        ctx.beginPath();
        ctx.moveTo(-1.4, -11.35);
        ctx.lineTo(5.2, -11.35);
        ctx.moveTo(1.9, -13.6);
        ctx.lineTo(1.9, -9.1);
        ctx.stroke();
        ctx.fillStyle = '#d8c9a0';
        ctx.fillRect(0.4, -12.9, 2.9, 1.15);
        this.drawArm(ctx, 1.9 * facing, -13.2, 3.4 * facing, -10.6, 4.9 * facing, -9.6, sleeve);
      } else if (isTreating) {
        // Medic kneeling over the patient: open aid kit, hands working
        const kitX = 6.4 * facing;
        ctx.fillStyle = '#e8ebea';
        ctx.strokeStyle = '#3a3d3a';
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.roundRect(kitX - 2.6, -2.1 - crouchShift + bob, 5.2, 2.6, 0.6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#b01e1e';
        ctx.fillRect(kitX - 0.45, -1.85 - crouchShift + bob, 0.9, 2.1);
        ctx.fillRect(kitX - 1.05, -1.25 - crouchShift + bob, 2.1, 0.9);
        const work = Math.sin(time * 6.5 + sol.id * 2.1) * 1.15;
        this.drawArm(ctx, -1.2 * facing, -13.6, 2.2 * facing, -10.4,
          (5.6 + work * 0.4) * facing, -6.4 + work * 0.35, farSleeve);
        this.drawArm(ctx, 1.9 * facing, -13.4, 3.6 * facing, -10.8,
          (6.3 - work * 0.4) * facing, -5.9 - work * 0.35, sleeve);
      } else if (isDragging) {
        // Hauling a comrade backward: lean back, both arms gripping forward,
        // strap running from the hands toward the patient
        const gripX = shoulderX + aimX * 7.4;
        const gripY = shoulderY + 3.4 + aimY * 4.4;
        ctx.strokeStyle = 'rgba(30,28,20,0.9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(gripX, gripY);
        ctx.lineTo(gripX + aimX * 7.5, gripY + aimY * 4.6 + 2.6);
        ctx.stroke();
        this.drawArm(ctx, -1.3 * facing, -13.7, shoulderX + aimX * 3.4, shoulderY + 2.2, gripX - 0.8, gripY + 0.7, farSleeve);
        this.drawArm(ctx, 1.9 * facing, -13.5, shoulderX + aimX * 3.9, shoulderY + 1.7, gripX + 0.8, gripY - 0.5, sleeve);
      } else if (sol.role === 'fpv') {
        // Controller in both hands, thumbs on sticks, goggles on (in kit)
        const cxp = 4.3 * facing;
        const cyp = -11.3 + (isMoving ? Math.sin(ph * 2) * 0.35 : 0);
        this.drawArm(ctx, -1.3 * facing, -13.6, 0.9 * facing, -10.6, cxp - 1.5 * facing, cyp + 0.5, farSleeve);
        this.drawArm(ctx, 1.9 * facing, -13.5, 3.1 * facing, -10.9, cxp + 1.4 * facing, cyp + 0.5, sleeve);
        ctx.fillStyle = '#22252a';
        ctx.strokeStyle = '#0e100c';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.roundRect(cxp - 2.5, cyp - 1.35, 5.0, 2.7, 0.9);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#57c7d4';
        ctx.fillRect(cxp - 1.15, cyp - 0.95, 2.3, 1.5);
        ctx.fillStyle = '#c8ccd0';
        ctx.beginPath();
        ctx.arc(cxp - 1.85, cyp + 0.75, 0.5, 0, Math.PI * 2);
        ctx.arc(cxp + 1.85, cyp + 0.75, 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#aeb4ba';
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(cxp - 1.9, cyp - 1.3);
        ctx.lineTo(cxp - 2.7, cyp - 4.0);
        ctx.moveTo(cxp + 1.9, cyp - 1.3);
        ctx.lineTo(cxp + 2.7, cyp - 4.0);
        ctx.stroke();
      } else if (sol.role === 'medico') {
        // Aid bag in the far hand, near arm swings / reaches
        const swing = isMoving ? Math.sin(ph) * 2.1 : Math.sin(time * 2.1 + sol.id) * 0.4;
        const bagX = -3.4 * facing + swing * 0.5;
        const bagY = -8.6 + Math.abs(swing) * 0.22;
        this.drawArm(ctx, -1.4 * facing, -13.7, -2.9 * facing + swing * 0.3, -11.2, bagX, bagY - 1.4, farSleeve);
        ctx.fillStyle = '#e8ebea';
        ctx.strokeStyle = '#3a3d3a';
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.roundRect(bagX - 2.3, bagY - 1.5, 4.6, 3.7, 0.8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#b01e1e';
        ctx.fillRect(bagX - 0.45, bagY - 1.05, 0.9, 2.8);
        ctx.fillRect(bagX - 1.4, bagY - 0.1, 2.8, 0.9);
        this.drawArm(ctx, 1.9 * facing, -13.5, 3.0 * facing - swing * 0.5, -11.0,
          3.5 * facing - swing, -8.7, sleeve);
      } else if (mortarDeployed) {
        // Deployed mortar in front: baseplate, angled tube, bipod, shell
        const baseX = 6.1 * facing;
        const baseY = 0.4 - crouchShift + bob;
        const muzzleX = baseX + facing * 3.1 + aimX * 1.2;
        const muzzleY = baseY - 9.3;
        ctx.fillStyle = '#2c3626';
        ctx.strokeStyle = '#101208';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.ellipse(baseX, baseY, 3.3, 1.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#1c211a';
        ctx.lineWidth = 1.3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(baseX + facing * 1.7, baseY - 4.6);
        ctx.lineTo(baseX + facing * 4.6, baseY - 0.2);
        ctx.moveTo(baseX + facing * 1.7, baseY - 4.6);
        ctx.lineTo(baseX - facing * 0.6, baseY - 0.2);
        ctx.stroke();
        ctx.strokeStyle = '#101208';
        ctx.lineWidth = 3.6;
        ctx.beginPath();
        ctx.moveTo(baseX, baseY - 0.6);
        ctx.lineTo(muzzleX, muzzleY);
        ctx.stroke();
        ctx.strokeStyle = '#3e4a34';
        ctx.lineWidth = 2.45;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,0.4)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.moveTo(baseX + (muzzleX - baseX) * 0.45, baseY - 0.6 + (muzzleY - baseY + 0.6) * 0.45);
        ctx.lineTo(baseX + (muzzleX - baseX) * 0.58, baseY - 0.6 + (muzzleY - baseY + 0.6) * 0.58);
        ctx.stroke();
        // Shell: held over the muzzle while reloading, gone on the shot
        if (isReloading) {
          const drop = ((sol.reloadTimer % 0.8) / 0.8);
          const shellY = muzzleY - 3.4 + drop * 3.0;
          ctx.fillStyle = '#4a5730';
          ctx.strokeStyle = '#101208';
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(muzzleX, shellY - 2.3);
          ctx.quadraticCurveTo(muzzleX + 1.05, shellY - 0.8, muzzleX + 0.85, shellY + 0.9);
          ctx.lineTo(muzzleX - 0.85, shellY + 0.9);
          ctx.quadraticCurveTo(muzzleX - 1.05, shellY - 0.8, muzzleX, shellY - 2.3);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#2c3626';
          ctx.fillRect(muzzleX - 1.05, shellY + 0.9, 2.1, 0.8);
          this.drawArm(ctx, 1.9 * facing, -13.5, 4.2 * facing, -12.6, muzzleX - facing * 1.3, shellY - 0.6, sleeve);
        } else {
          this.drawArm(ctx, 1.9 * facing, -13.5, 4.0 * facing, -11.6,
            baseX + facing * 1.4, baseY - 5.6, sleeve);
        }
        this.drawArm(ctx, -1.3 * facing, -13.7, 1.4 * facing, -10.8, 3.9 * facing, -8.9, farSleeve);
        if (sol.recoilTimer > 0.09) {
          ctx.fillStyle = 'rgba(245,158,11,0.9)';
          ctx.beginPath();
          ctx.arc(muzzleX, muzzleY - 0.8, 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(200,190,170,0.5)';
          ctx.beginPath();
          ctx.arc(muzzleX + facing * 1.6, muzzleY - 3.4, 3.1, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (
        sol.role === 'comandante' && !isMoving && !isFiring && !isReloading && sol.suppressed < 0.35
      ) {
        // Binoculars up, scanning (radio antenna + cap are in the kit)
        this.drawArm(ctx, -1.3 * facing, -13.7, -0.4 * facing, -11.4, 1.7 * facing, -16.9, farSleeve);
        this.drawArm(ctx, 1.9 * facing, -13.5, 3.3 * facing, -11.8, 3.2 * facing, -16.7, sleeve);
        ctx.fillStyle = '#1c1f1c';
        ctx.strokeStyle = '#0e100c';
        ctx.lineWidth = 0.65;
        ctx.beginPath();
        ctx.roundRect(1.35 * facing - 0.95, -18.35, 1.9, 2.7, 0.6);
        ctx.roundRect(3.15 * facing - 0.95, -18.35, 1.9, 2.7, 0.6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#46545e';
        ctx.fillRect(2.95 * facing - 0.55, -18.15, 1.1, 0.85);
      } else {
        // --- Shouldered / carried weapon -------------------------------------
        const carrying = isMoving && !isFiring;
        const theta =
          Math.atan2(aimY * 0.62, aimX) + (carrying ? facing * 0.58 : isReloading ? -facing * 0.42 : 0);
        const dirX = Math.cos(theta);
        const dirY = Math.sin(theta);
        const gunX = shoulderX + dirX * 1.1 - aimX * recoil * 1.15;
        const gunY = shoulderY + (carrying ? 2.3 : 0.55) + dirY * 1.1 - aimY * recoil * 0.7;
        const bipod =
          (sol.role === 'mg' || sol.role === 'sniper') && (kneeling || sol.inCover) && !isMoving;
        const magDrop = isReloading ? Math.abs(Math.sin(time * 7.5 + sol.id)) * 2.6 : 0;

        // MG ammo belt: brass-linked curve from the hip box to the receiver
        if (sol.role === 'mg' && detail) {
          const boxX = 4.1 * facing;
          const boxY = -8.4;
          const feedX = gunX + dirX * 2.2;
          const feedY = gunY + dirY * 2.2 + 0.8;
          ctx.strokeStyle = '#2c2416';
          ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.moveTo(boxX, boxY);
          ctx.quadraticCurveTo((boxX + feedX) / 2, Math.max(boxY, feedY) + 2.6, feedX, feedY);
          ctx.stroke();
          ctx.strokeStyle = '#c9a13e';
          ctx.lineWidth = 1.15;
          ctx.setLineDash([1.05, 0.95]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Far arm to the grip, weapon, near arm to the handguard
        const gripX = gunX + dirX * -0.9;
        const gripY = gunY + dirY * -0.9 + 2.1;
        const foreX = gunX + dirX * 5.1;
        const foreY = gunY + dirY * 5.1 + 1.15;
        this.drawArm(ctx, -1.25 * facing, -13.7,
          (shoulderX + gripX) / 2 - facing * 0.6, (shoulderY + gripY) / 2 + 2.3,
          gripX, gripY, farSleeve);
        ctx.save();
        ctx.translate(gunX, gunY);
        ctx.rotate(theta);
        if (dirX < 0) ctx.scale(1, -1); // magazine stays down aiming left
        const gunLen = this.drawWeapon(ctx, sol, {
          bipod,
          magDrop,
          detail,
          backblast: sol.recoilTimer > 0.09,
        });
        ctx.restore();
        if (isReloading) {
          // Hand feeding the magazine, spare mag in the fingers
          const feed = Math.sin(time * 13 + sol.id * 2) * 1.15;
          const magX = gunX + dirX * 1.6;
          const magY = gunY + dirY * 1.6 + 4.3 + feed;
          ctx.fillStyle = '#1e211b';
          ctx.fillRect(magX - 0.75, magY - 0.4, 1.5, 2.7);
          this.drawArm(ctx, 1.9 * facing, -13.5, 2.7 * facing, -10.7, magX, magY + 0.6, sleeve);
        } else if (carrying && isRunning) {
          // Free arm pumps while running with the weapon low-ready
          const pump = Math.sin(ph) * 2.4;
          this.drawArm(ctx, 1.9 * facing, -13.5, 3.2 * facing + pump * 0.4, -11.2,
            3.8 * facing + pump, -9.2 - Math.abs(pump) * 0.35, sleeve);
        } else {
          this.drawArm(ctx, 1.9 * facing, -13.5,
            (shoulderX + foreX) / 2 + facing * 0.7, (shoulderY + foreY) / 2 + 2.5,
            foreX, foreY, sleeve);
        }

        // Muzzle flash star + ejected casing on the recoil peak
        const tipX = gunX + dirX * gunLen;
        const tipY = gunY + dirY * gunLen;
        if (sol.recoilTimer > 0.085) {
          const fs = 2.5 + recoil * 2.3;
          const perpX = -dirY;
          const perpY = dirX;
          ctx.fillStyle = 'rgba(245,158,11,0.92)';
          ctx.beginPath();
          ctx.moveTo(tipX + dirX * fs * 1.75, tipY + dirY * fs * 1.75);
          ctx.lineTo(tipX + perpX * fs * 0.42, tipY + perpY * fs * 0.42);
          ctx.lineTo(tipX + dirX * fs * 0.35 + perpX * fs * 1.05, tipY + dirY * fs * 0.35 + perpY * fs * 1.05);
          ctx.lineTo(tipX - dirX * fs * 0.3, tipY - dirY * fs * 0.3);
          ctx.lineTo(tipX + dirX * fs * 0.35 - perpX * fs * 1.05, tipY + dirY * fs * 0.35 - perpY * fs * 1.05);
          ctx.lineTo(tipX - perpX * fs * 0.42, tipY - perpY * fs * 0.42);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#fef3c7';
          ctx.beginPath();
          ctx.arc(tipX, tipY, 1.25 + recoil * 0.8, 0, Math.PI * 2);
          ctx.fill();
        }
        if (detail && sol.recoilTimer > 0.015 && sol.recoilTimer < 0.155 &&
            sol.role !== 'rocket' && sol.role !== 'manpads' &&
            sol.role !== 'rebelde_rpg' && sol.role !== 'rebelde_aa') {
          const t = (0.155 - sol.recoilTimer) / 0.14;
          const side = dirX >= 0 ? 1 : -1;
          const cxp = gunX + dirX * 1.4 + side * t * 3.4;
          const cyp = gunY + dirY * 1.4 - 1.6 - t * 3.2 + t * t * 5.2;
          ctx.fillStyle = '#c9a13e';
          ctx.save();
          ctx.translate(cxp, cyp);
          ctx.rotate(t * 9 + sol.id);
          ctx.fillRect(-0.85, -0.32, 1.7, 0.64);
          ctx.restore();
        }
      }

      // Team armband dot on the near shoulder: friend/foe at a glance
      ctx.fillStyle = teamBandColor;
      ctx.beginPath();
      ctx.arc(2.55 * facing, -14.35, 1.02, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(10,10,8,0.7)';
      ctx.lineWidth = 0.55;
      ctx.stroke();

      ctx.restore(); // upper body
      ctx.restore(); // soldier

      if (sol.hp < sol.maxHp && !isSurrendered) {
        this.drawMiniBar(ctx, sol.x, sol.y - 39, 14, sol.hp / sol.maxHp, sq.team === 'player' ? '#5e88b8' : '#a84743');
      }
      if (sol.suppressed > 0.55 && !isSurrendered) {
        // Pinned marker: amber chevrons pressing down over the helmet
        ctx.save();
        ctx.translate(sol.x, sol.y - 45);
        ctx.strokeStyle = 'rgba(217, 164, 65, 0.95)';
        ctx.lineWidth = 1.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-4.8, -2.6);
        ctx.lineTo(0, 1.6);
        ctx.lineTo(4.8, -2.6);
        ctx.moveTo(-4.8, 1.6);
        ctx.lineTo(0, 5.8);
        ctx.lineTo(4.8, 1.6);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Tactical squad badge (or prisoner marker), lifted clear of the taller
    // figures; HP bar + morale bar stacked so both read without the ficha.
    const aliveCount = sq.soldiers.filter((s) => s.state === 'alive').length;
    const badgeColor = sq.surrendered
      ? '#d6d4cc'
      : sq.team === 'player'
      ? '#4b729c'
      : sq.team === 'enemy'
      ? '#9c413d'
      : '#9c834c';
    const avgHpRatio =
      aliveCount > 0
        ? sq.soldiers.filter((s) => s.state === 'alive').reduce((acc, s) => acc + s.hp / s.maxHp, 0) / aliveCount
        : 0;

    ctx.save();
    ctx.translate(sq.x, sq.y - 50);
    if (sq.surrendered) {
      const label = sq.prisonerOwner ? `ESCOLTA (${aliveCount})` : `PRISIONEIRO (${aliveCount})`;
      ctx.font = 'bold 9.5px "JetBrains Mono", monospace';
      const w = Math.max(72, ctx.measureText(label).width + 10);
      ctx.fillStyle = 'rgba(20, 22, 18, 0.92)';
      ctx.fillRect(-w * 0.5, -9, w, 17);
      ctx.strokeStyle = sq.prisonerOwner === 'player' ? '#7aa4cf' : '#dcdad2';
      ctx.lineWidth = 1.1;
      ctx.strokeRect(-w * 0.5, -9, w, 17);
      ctx.fillStyle = '#f3f2ed';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, -0.5);
    } else {
      ctx.fillStyle = 'rgba(20, 22, 18, 0.90)';
      ctx.fillRect(-16, -10, 32, 21);
      ctx.strokeStyle = sq.selected ? '#ebe5d0' : 'rgba(215, 208, 184, 0.35)';
      ctx.lineWidth = sq.selected ? 1.5 : 1.0;
      ctx.strokeRect(-16, -10, 32, 21);

      ctx.strokeStyle = '#d6d1c2';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-12, -6);
      ctx.lineTo(-3, 3);
      ctx.moveTo(-3, -6);
      ctx.lineTo(-12, 3);
      ctx.stroke();

      ctx.fillStyle = '#ebe6d6';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${aliveCount}`, 7, -2);

      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(-13, 4.2, 26, 2.2);
      ctx.fillStyle = badgeColor;
      ctx.fillRect(-13, 4.2, 26 * Math.max(0, Math.min(1, avgHpRatio)), 2.2);
      // Morale: amber, flashes toward red as the squad nears breaking
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(-13, 7.6, 26, 2.2);
      ctx.fillStyle = sq.moral < 30 ? '#c2543e' : sq.moral < 55 ? '#d9a441' : '#9aa860';
      ctx.fillRect(-13, 7.6, 26 * Math.max(0, Math.min(1, sq.moral / 100)), 2.2);
    }

    if (sq.speechText) {
      ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
      const tw = ctx.measureText(sq.speechText).width + 10;
      ctx.fillStyle = 'rgba(20, 22, 18, 0.92)';
      ctx.fillRect(-tw * 0.5, -27, tw, 14);
      ctx.fillStyle = sq.surrendered ? '#f3f2ed' : sq.isRetreating ? '#d68f8b' : '#dec472';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sq.speechText, 0, -20);
    }
    ctx.restore();
  }

  private drawVehicle(ctx: CanvasRenderingContext2D, v: Vehicle, time: number) {
    const id = v.spec.id;
    const isPickup = id === 'rebel_technical';
    const isTracked = v.spec.wheels === 0;
    const stripeColor =
      v.team === 'player' ? '#4a729c' : v.team === 'enemy' ? '#9c3e3a' : '#a87028';

    ctx.save();
    ctx.translate(v.x, v.y);

    if (v.selected) {
      this.drawSelectionBrackets(ctx, 50, 42);
    }

    if (v.inWater) {
      ctx.strokeStyle = 'rgba(166, 194, 198, 0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.rotate(v.angle);

    // Cast shadow extruded SE in world space (it used to rotate with the
    // hull, so a northbound tank threw its shadow west).
    this.castShadowRect(ctx, -23, -14, 46, 28, 12, v.angle, 0.46);

    // Lightweight moving dust trail behind wheels/treads (zero GC)
    if (v.isMoving && !v.inWater) {
      for (let i = 0; i < 3; i++) {
        const phase = (time * 2.2 + v.id * 0.37 + i * 0.33) % 1;
        const dx = -20 - phase * 18;
        const dy = (i - 1) * 7 + Math.sin(time * 8 + i) * 1.5;
        ctx.fillStyle = `rgba(128, 108, 80, ${(1 - phase) * 0.32})`;
        ctx.beginPath();
        ctx.arc(dx, dy, 3.2 + phase * 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Tracks or Marked Wheels (4x4, 6x6, 8x8)
    if (isTracked) {
      ctx.fillStyle = '#191a17';
      ctx.strokeStyle = '#0e0f0d';
      ctx.lineWidth = 1;
      ctx.fillRect(-23, -14.5, 46, 5.5);
      ctx.strokeRect(-23, -14.5, 46, 5.5);
      ctx.fillRect(-23, 9, 46, 5.5);
      ctx.strokeRect(-23, 9, 46, 5.5);
      // Track tread notches
      ctx.fillStyle = '#31332e';
      for (let tx = -20; tx <= 20; tx += 5) {
        ctx.fillRect(tx, -14.5, 2, 5.5);
        ctx.fillRect(tx, 9, 2, 5.5);
      }
    } else {
      const pairs = v.spec.wheels / 2;
      for (let i = 0; i < pairs; i++) {
        const wx = -15 + (i / Math.max(1, pairs - 1)) * 30;
        ctx.fillStyle = '#171816';
        ctx.strokeStyle = '#0c0d0b';
        ctx.lineWidth = 0.9;
        ctx.fillRect(wx - 4.2, -14, 8.6, 3.8);
        ctx.strokeRect(wx - 4.2, -14, 8.6, 3.8);
        ctx.fillRect(wx - 4.2, 10.2, 8.6, 3.8);
        ctx.strokeRect(wx - 4.2, 10.2, 8.6, 3.8);
      }
    }

    if (isPickup) {
      // Rebel Pickup Technical with cab + open cargo bed + mounted heavy MG
      ctx.fillStyle = '#5a5042';
      ctx.strokeStyle = '#161512';
      ctx.lineWidth = 1.2;
      // Bed
      ctx.fillRect(-20, -10, 22, 20);
      ctx.strokeRect(-20, -10, 22, 20);
      ctx.fillStyle = '#3c352c';
      ctx.fillRect(-18, -8, 18, 16);
      // Hood & Cab
      ctx.fillStyle = '#685b4a';
      ctx.fillRect(2, -9.5, 17, 19);
      ctx.strokeRect(2, -9.5, 17, 19);
      ctx.fillStyle = '#283138';
      ctx.fillRect(6, -7.5, 5, 15); // windshield
      // Faction stripe on hood
      ctx.fillStyle = stripeColor;
      ctx.fillRect(13, -8, 3, 16);
    } else {
      // Sloped Armored Hull (tapered glacis nose + beveled upper deck)
      ctx.fillStyle = v.spec.hullColor;
      ctx.strokeStyle = '#141612';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-21, -11);
      ctx.lineTo(15, -11);
      ctx.lineTo(22, -7.5);
      ctx.lineTo(22, 7.5);
      ctx.lineTo(15, 11);
      ctx.lineTo(-21, 11);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Sloped armor highlight plate
      ctx.fillStyle = v.spec.accentColor;
      ctx.beginPath();
      ctx.moveTo(-17, -8);
      ctx.lineTo(12, -8);
      ctx.lineTo(18, -5);
      ctx.lineTo(18, 5);
      ctx.lineTo(12, 8);
      ctx.lineTo(-17, 8);
      ctx.closePath();
      ctx.fill();

      // Engine deck louvers at rear
      ctx.fillStyle = 'rgba(14, 15, 12, 0.42)';
      ctx.fillRect(-19, -7, 8, 14);
      ctx.strokeStyle = 'rgba(20, 22, 18, 0.55)';
      ctx.lineWidth = 0.9;
      for (let ly = -5; ly <= 5; ly += 3.3) {
        ctx.beginPath();
        ctx.moveTo(-18, ly);
        ctx.lineTo(-12, ly);
        ctx.stroke();
      }

      // Faction recognition stripe across hull nose/rear
      ctx.fillStyle = stripeColor;
      ctx.fillRect(-11, -10.5, 3.2, 21);
    }

    // Whip Radio Antenna
    ctx.strokeStyle = 'rgba(180, 184, 178, 0.55)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-16, -8);
    ctx.lineTo(-25, -15);
    ctx.stroke();

    // Turret rotated independently; its shadow rakes SE across the hull deck
    ctx.rotate(v.turretAngle - v.angle);
    this.castShadowBlob(ctx, 0, 0, 10, 7.5, 7, v.id * 13 + 5, 0.4, v.turretAngle);

    if (isPickup) {
      // Mounted DShK/M2 heavy machine gun in pickup bed
      ctx.fillStyle = '#242522';
      ctx.beginPath();
      ctx.arc(-8, 0, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#151614';
      ctx.fillRect(-7, -1.3, 17, 2.6);
      ctx.fillStyle = '#6f5c30';
      ctx.fillRect(-9, 2.5, 4, 3);
    } else if (v.spec.turretStyle === 'tank' || v.spec.turretStyle === 'artillery') {
      // Angled MBT / Artillery turret
      ctx.fillStyle = v.spec.hullColor;
      ctx.strokeStyle = '#141612';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-9.5, -7);
      ctx.lineTo(4, -8);
      ctx.lineTo(10, -4.5);
      ctx.lineTo(10, 4.5);
      ctx.lineTo(4, 8);
      ctx.lineTo(-9.5, 7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Commander cupola hatch
      ctx.fillStyle = 'rgba(20, 22, 18, 0.45)';
      ctx.beginPath();
      ctx.arc(-3, -3, 2.8, 0, Math.PI * 2);
      ctx.fill();

      // Main gun + bore evacuator
      const barrelLen = id === 'centauro2' || v.spec.turretStyle === 'tank' ? 24 : 25;
      ctx.fillStyle = '#1c1d1a';
      ctx.fillRect(7, -1.7, barrelLen, 3.4);
      ctx.fillStyle = '#2b2d28';
      ctx.fillRect(16, -2.5, 5.5, 5.0);
    } else {
      // IFV / APC / 8x8 / 6x6 / 4x4 turret
      const r = v.spec.turretStyle === 'autocannon' ? 6.6 : 5.2;
      ctx.fillStyle = v.spec.hullColor;
      ctx.strokeStyle = '#141612';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#1c1d1a';
      const barrelLen = v.spec.turretStyle === 'autocannon' ? 16 : 12;
      ctx.fillRect(3, -1.4, barrelLen, 2.8);
    }

    ctx.restore();

    if (v.passengerSquadIds.length > 0) {
      ctx.fillStyle = '#365e8c';
      ctx.fillRect(v.x + 10, v.y - 20, 15, 13);
      ctx.strokeStyle = '#e5e0d0';
      ctx.lineWidth = 1;
      ctx.strokeRect(v.x + 10, v.y - 20, 15, 13);
      ctx.fillStyle = '#f5f2e8';
      ctx.font = 'bold 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('10', v.x + 17.5, v.y - 13.5);
    }

    if (v.hp < v.spec.maxHp || v.selected) {
      const color = v.team === 'player' ? '#5e88b8' : v.team === 'enemy' ? '#a84743' : '#b88b32';
      this.drawMiniBar(ctx, v.x, v.y - 24, 34, v.hp / v.spec.maxHp, color);
    }
  }

  /** Volumetric tree/palm painted once per variant (2x supersampled):
   *  long SE canopy shadow, trunk with branches/root flare, canopy in
   *  dark under-mass / mid tone / warm-lit NW crown with leaf speckle.
   *  Anchor (52, 58) in a 128-unit box; per frame it is a single blit. */
  private getTreeSprite(
    kind: 'tree' | 'palm',
    variant: number,
    color: string,
    rotBucket: number
  ): HTMLCanvasElement {
    const key = kind === 'palm' ? `palm:${variant}:${rotBucket}` : `tree:${variant}:${color}`;
    const cached = this.treeSpriteCache.get(key);
    if (cached) return cached;
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const g = c.getContext('2d');
    if (g) {
      g.scale(2, 2);
      g.translate(52, 58);
      const seed = 21000 + variant * 733 + (kind === 'palm' ? rotBucket * 91 : 0);
      const h01 = (n: number) => this.hash01(seed + n);
      if (kind === 'palm') {
        // Frond shadow thrown long to the SE + trunk shadow line
        this.castShadowBlob(g, -6, -12, 17, 11, 30, seed, 0.42);
        g.strokeStyle = 'rgba(12, 11, 8, 0.36)';
        g.lineWidth = 3.4;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(3, 12);
        g.lineTo(3 + 30 * SHADOW_DX, 12 + 30 * SHADOW_DY);
        g.stroke();
        // Curved ringed trunk rising NW, lit on its west face
        g.strokeStyle = '#4c3018';
        g.lineWidth = 4.6;
        g.beginPath();
        g.moveTo(3, 13);
        g.quadraticCurveTo(1, 0, -6, -13);
        g.stroke();
        g.strokeStyle = '#7a5636';
        g.lineWidth = 1.8;
        g.beginPath();
        g.moveTo(1.4, 12);
        g.quadraticCurveTo(-0.6, 0, -7.4, -12.4);
        g.stroke();
        g.strokeStyle = 'rgba(30, 19, 10, 0.65)';
        g.lineWidth = 1.1;
        for (let k = 0; k < 5; k++) {
          const t = k / 5;
          const tx = 3 - 9 * t * t - 1 * t;
          const ty = 11 - 23 * t;
          g.beginPath();
          g.moveTo(tx - 2.2, ty);
          g.lineTo(tx + 2.2, ty - 1.4);
          g.stroke();
        }
        // Root flare
        g.fillStyle = '#3e2812';
        this.blobPath(g, 3, 13, 6, 3.4, seed + 3, 0.4);
        g.fill();
        // Fronds: shaded under-layer first, then lit blades with ribs
        g.save();
        g.translate(-6, -13);
        g.rotate((rotBucket / 6) * Math.PI * 2);
        const frond = (i: number, lift: number, fill: string, rib: string) => {
          g.save();
          g.rotate((i / 9) * Math.PI * 2 + h01(i * 7) * 0.24);
          const droop = 5 + h01(i * 11) * 5 - lift;
          const len = 20 + h01(i * 13) * 5;
          g.fillStyle = fill;
          g.beginPath();
          g.moveTo(0, 0);
          g.quadraticCurveTo(len * 0.55, -4.6 - lift, len, droop);
          g.quadraticCurveTo(len * 0.55, 1.6 - lift, 0, 2.4);
          g.closePath();
          g.fill();
          g.strokeStyle = rib;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(0, 0.6);
          g.quadraticCurveTo(len * 0.55, -2.4 - lift, len - 1, droop - 0.6);
          g.stroke();
          // Leaflet ticks along the blade
          g.lineWidth = 0.8;
          g.beginPath();
          for (let k = 1; k <= 4; k++) {
            const t = k / 5;
            const fx = len * t;
            const fy = -3.4 * Math.sin(t * Math.PI) + droop * t * t - lift * t;
            g.moveTo(fx, fy);
            g.lineTo(fx + 2.6, fy + 3.4);
          }
          g.stroke();
          g.restore();
        };
        for (let i = 0; i < 9; i++) frond(i, -2.4, '#24381c', 'rgba(20, 30, 16, 0.7)');
        for (let i = 0; i < 9; i++) {
          frond(i, 1.6, i % 2 === 0 ? '#3f5c2b' : '#35502a', 'rgba(150, 172, 104, 0.55)');
        }
        // Coconuts + warm crown catch-light
        g.fillStyle = '#6b4a26';
        for (const [cx, cy] of [[-2.4, 1.8], [2.2, 2.4], [0, 3.6]] as const) {
          g.beginPath();
          g.arc(cx, cy, 2.3, 0, Math.PI * 2);
          g.fill();
        }
        g.fillStyle = 'rgba(255, 205, 140, 0.35)';
        this.blobPath(g, -5, -5, 7, 4.6, seed + 21, 0.42);
        g.fill();
        g.restore();
      } else {
        // Canopy shadow extruded long to the SE, trunk shadow inside it
        this.castShadowBlob(g, -2, -7, 16.5, 12.5, 26, seed, 0.46);
        g.strokeStyle = 'rgba(12, 11, 8, 0.34)';
        g.lineWidth = 3.6;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(2, 11);
        g.lineTo(2 + 24 * SHADOW_DX, 11 + 24 * SHADOW_DY);
        g.stroke();
        // Trunk: tapered, west face lit, branches reaching into the canopy
        g.fillStyle = '#4a3420';
        g.beginPath();
        g.moveTo(-0.6, 12);
        g.lineTo(0.4, -3);
        g.lineTo(3.2, -3);
        g.lineTo(4.6, 12);
        g.closePath();
        g.fill();
        g.fillStyle = '#77552f';
        g.fillRect(-0.6, -2, 1.7, 14);
        g.strokeStyle = '#3d2a18';
        g.lineWidth = 2.2;
        g.beginPath();
        for (const [bx, by] of [[-10, -12], [8, -13], [-13, -3], [11, -4], [0, -17]] as const) {
          g.moveTo(1.8, -2);
          g.quadraticCurveTo(bx * 0.45, by * 0.55, bx, by);
        }
        g.stroke();
        // Root flare + fallen-leaf litter ring in shade
        g.fillStyle = 'rgba(52, 42, 26, 0.55)';
        this.blobPath(g, 2, 12.5, 9.5, 4.6, seed + 5, 0.42);
        g.fill();
        g.fillStyle = '#33220f';
        this.blobPath(g, 2, 11.5, 5.4, 3.2, seed + 7, 0.4);
        g.fill();
        // Canopy lobes: dark SE under-mass, mid tone, lit NW crown
        const lobes: Array<[number, number, number, number]> = [
          [5, -1, 13, 10],
          [-8, -4, 12, 9.5],
          [7, -11, 11.5, 9],
          [-6, -14, 12, 9.5],
          [0, -8, 14.5, 11],
        ];
        const jitter = (i: number) => (h01(i * 17) - 0.5) * 5;
        g.fillStyle = '#1e2e17';
        lobes.forEach(([lx, ly, rx, ry], i) => {
          this.blobPath(g, lx + 3.4 + jitter(i), ly + 4.2, rx, ry, seed + i * 31, 0.38);
          g.fill();
        });
        g.fillStyle = color;
        lobes.forEach(([lx, ly, rx, ry], i) => {
          this.blobPath(g, lx + jitter(i + 9), ly + jitter(i + 13) * 0.6, rx, ry, seed + 100 + i * 31, 0.38);
          g.fill();
        });
        g.fillStyle = 'rgba(112, 140, 76, 0.75)';
        lobes.forEach(([lx, ly, rx, ry], i) => {
          this.blobPath(g, lx - 4.4 + jitter(i + 21), ly - 4.6, rx * 0.62, ry * 0.6, seed + 200 + i * 31, 0.42);
          g.fill();
        });
        // Leaf speckle: NW flecks warm-lit, SE flecks near-black
        for (let i = 0; i < 42; i++) {
          const a = h01(300 + i * 3) * Math.PI * 2;
          const rr = Math.sqrt(h01(301 + i * 3));
          const lx = -1 + Math.cos(a) * rr * 15.5;
          const ly = -8 + Math.sin(a) * rr * 11.5;
          const lit = lx + ly < -9;
          g.fillStyle = lit
            ? 'rgba(196, 206, 128, 0.55)'
            : lx + ly > 2
            ? 'rgba(16, 24, 12, 0.6)'
            : 'rgba(84, 112, 58, 0.55)';
          g.beginPath();
          g.ellipse(lx, ly, 1.9, 1.25, a, 0, Math.PI * 2);
          g.fill();
        }
        // Warm rim light on the NW crown edge
        g.strokeStyle = 'rgba(255, 205, 140, 0.42)';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(-2, -8, 15.6, Math.PI * 0.92, Math.PI * 1.62);
        g.stroke();
      }
    }
    this.treeSpriteCache.set(key, c);
    return c;
  }

  private drawTree(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    kind: 'tree' | 'palm',
    scale: number,
    color: string,
    rot: number
  ) {
    const seed = Math.abs(Math.floor(x * 0.61 + y * 1.37));
    const variant = kind === 'palm' ? seed % 2 : seed % 4;
    const rotBucket =
      kind === 'palm'
        ? Math.floor((((rot % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * 6) % 6
        : 0;
    const sprite = this.getTreeSprite(kind, variant, color, rotBucket);
    const size = 128 * scale;
    ctx.drawImage(sprite, x - 52 * scale, y - 58 * scale, size, size);
  }

  private drawProjectile(ctx: CanvasRenderingContext2D, pr: Projectile, time: number, rainIntensity = 0) {
    ctx.save();
    if (pr.kind === 'fpv') {
      // Modern FPV Strike Quadcopter Drone + subtle ground shadow + targeting reticle near impact
      const angle = Math.atan2(pr.vy, pr.vx);
      const distToTarget = Math.hypot(pr.targetX - pr.x, pr.targetY - pr.y);

      // Ground shadow offset below flight path
      ctx.fillStyle = 'rgba(10, 10, 8, 0.34)';
      ctx.beginPath();
      ctx.ellipse(pr.x + 8, pr.y + 10, 4.5, 2.8, angle, 0, Math.PI * 2);
      ctx.fill();

      // Subtle optical terminal dive crosshair near target
      if (distToTarget < 110) {
        ctx.strokeStyle = pr.team === 'player' ? 'rgba(218, 192, 108, 0.55)' : 'rgba(196, 86, 80, 0.55)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(pr.targetX, pr.targetY, 12, 0, Math.PI * 2);
        ctx.moveTo(pr.targetX - 16, pr.targetY);
        ctx.lineTo(pr.targetX - 7, pr.targetY);
        ctx.moveTo(pr.targetX + 7, pr.targetY);
        ctx.lineTo(pr.targetX + 16, pr.targetY);
        ctx.moveTo(pr.targetX, pr.targetY - 16);
        ctx.lineTo(pr.targetX, pr.targetY - 7);
        ctx.moveTo(pr.targetX, pr.targetY + 7);
        ctx.lineTo(pr.targetX, pr.targetY + 16);
        ctx.stroke();
      }

      ctx.translate(pr.x, pr.y);
      ctx.rotate(angle);

      // X-frame arms
      ctx.strokeStyle = '#181a16';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-5, -5);
      ctx.lineTo(5, 5);
      ctx.moveTo(-5, 5);
      ctx.lineTo(5, -5);
      ctx.stroke();

      // Central warhead / camera body
      ctx.fillStyle = '#3b4232';
      ctx.fillRect(-3.5, -2, 7.5, 4);
      ctx.fillStyle = pr.team === 'player' ? '#4b729c' : pr.team === 'enemy' ? '#9c413d' : '#a87028';
      ctx.fillRect(1.5, -1.8, 2.8, 3.6);

      // 4 spinning rotor blurs
      const rotorPulse = 2.6 + Math.sin(time * 48) * 0.6;
      ctx.strokeStyle = 'rgba(212, 214, 208, 0.65)';
      ctx.lineWidth = 1.0;
      for (const [rx, ry] of [
        [-5, -5],
        [5, -5],
        [-5, 5],
        [5, 5],
      ]) {
        ctx.beginPath();
        ctx.arc(rx, ry, rotorPulse, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    if (pr.kind === 'tracer_mg' || pr.kind === 'bullet' || pr.kind === 'sniper') {
      const tailX = pr.x - pr.vx * (pr.kind === 'sniper' ? 0.036 : 0.026);
      const tailY = pr.y - pr.vy * (pr.kind === 'sniper' ? 0.036 : 0.026);
      // Tracer glow blooms in rain/mist — brighter against the grey.
      if (rainIntensity > 0.08) {
        ctx.strokeStyle = `rgba(255, 186, 92, ${0.14 + 0.24 * rainIntensity})`;
        ctx.lineWidth = 4.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(pr.x, pr.y);
        ctx.lineTo(tailX, tailY);
        ctx.stroke();
      }
      ctx.strokeStyle = pr.team === 'player' ? '#d97706' : '#c2410c';
      ctx.lineWidth = pr.kind === 'sniper' ? 2.4 : 1.7;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();

      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = pr.kind === 'sniper' ? 1.3 : 1.0;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo((pr.x + tailX) * 0.5, (pr.y + tailY) * 0.5);
      ctx.stroke();
    } else if (pr.kind === 'rocket' || pr.kind === 'aa_missile') {
      const tailX = pr.x - pr.vx * 0.045;
      const tailY = pr.y - pr.vy * 0.045;
      ctx.strokeStyle = 'rgba(176, 174, 168, 0.45)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(pr.x - pr.vx * 0.07, pr.y - pr.vy * 0.07);
      ctx.stroke();

      ctx.strokeStyle = pr.kind === 'aa_missile' ? '#e5c158' : '#ea580c';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#d97706';
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, pr.kind === 'mortar' ? 4.4 : 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFpvDrone(ctx: CanvasRenderingContext2D, drone: FpvDrone, time: number) {
    ctx.save();
    const angle = Math.atan2(drone.vy, drone.vx);

    // Low-altitude projected ground shadow
    ctx.fillStyle = 'rgba(10, 10, 8, 0.36)';
    ctx.beginPath();
    ctx.ellipse(drone.x + 8, drone.y + 10, 4.8, 3.0, angle, 0, Math.PI * 2);
    ctx.fill();

    // Short terminal camera phase reticle (when diving into target)
    if (drone.terminal) {
      ctx.strokeStyle = 'rgba(222, 196, 114, 0.72)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(drone.targetX, drone.targetY, 13, 0, Math.PI * 2);
      ctx.moveTo(drone.targetX - 17, drone.targetY);
      ctx.lineTo(drone.targetX - 8, drone.targetY);
      ctx.moveTo(drone.targetX + 8, drone.targetY);
      ctx.lineTo(drone.targetX + 17, drone.targetY);
      ctx.moveTo(drone.targetX, drone.targetY - 17);
      ctx.lineTo(drone.targetX, drone.targetY - 8);
      ctx.moveTo(drone.targetX, drone.targetY + 8);
      ctx.lineTo(drone.targetX, drone.targetY + 17);
      ctx.stroke();

      ctx.fillStyle = 'rgba(20, 22, 18, 0.8)';
      ctx.fillRect(drone.x - 19, drone.y - 20, 38, 10);
      ctx.fillStyle = '#e7dec0';
      ctx.font = 'bold 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('CAM FPV', drone.x, drone.y - 15);
    } else if (drone.lostLock) {
      ctx.fillStyle = 'rgba(92, 34, 30, 0.85)';
      ctx.fillRect(drone.x - 24, drone.y - 20, 48, 10);
      ctx.fillStyle = '#f3d7d4';
      ctx.font = 'bold 7.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('SEM SINAL', drone.x, drone.y - 15);
    }

    ctx.translate(drone.x, drone.y);
    ctx.rotate(angle);

    // X-frame arms
    ctx.strokeStyle = '#141612';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-5.5, -5.5);
    ctx.lineTo(5.5, 5.5);
    ctx.moveTo(-5.5, 5.5);
    ctx.lineTo(5.5, -5.5);
    ctx.stroke();

    // Faction-colored body & warhead band
    ctx.fillStyle = drone.color;
    ctx.strokeStyle = '#121410';
    ctx.lineWidth = 0.9;
    ctx.fillRect(-4, -2.3, 8, 4.6);
    ctx.strokeRect(-4, -2.3, 8, 4.6);
    ctx.fillStyle = drone.accentColor;
    ctx.fillRect(1.2, -2.0, 2.8, 4.0);

    // 4 spinning rotor blurs
    const rotorPulse = 2.8 + Math.sin(time * 54 + drone.id) * 0.65;
    ctx.strokeStyle = 'rgba(220, 222, 214, 0.72)';
    ctx.lineWidth = 1.0;
    for (const [rx, ry] of [
      [-5.5, -5.5],
      [5.5, -5.5],
      [-5.5, 5.5],
      [5.5, 5.5],
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, rotorPulse, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawAircraft(ctx: CanvasRenderingContext2D, air: RTSGameEngine['aircraft'][number], time: number) {
    ctx.save();
    ctx.translate(air.x + 55, air.y + 65);
    ctx.rotate(air.angle);
    ctx.fillStyle = 'rgba(10, 10, 8, 0.34)';
    ctx.beginPath();
    ctx.moveTo(18, 0);
    ctx.lineTo(-14, -18);
    ctx.lineTo(-10, 0);
    ctx.lineTo(-14, 18);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(air.x, air.y);
    ctx.rotate(air.angle);

    ctx.fillStyle = air.spec.color;
    ctx.strokeStyle = '#161814';
    ctx.lineWidth = 1.2;
    if (air.spec.kind === 'heli_attack' || air.spec.kind === 'heli_transport') {
      ctx.fillRect(-16, -6, 32, 12);
      ctx.strokeRect(-16, -6, 32, 12);
      ctx.fillRect(-26, -2, 12, 4);
      ctx.save();
      ctx.rotate(time * 22);
      ctx.strokeStyle = 'rgba(218, 222, 214, 0.65)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(-24, 0);
      ctx.lineTo(24, 0);
      ctx.moveTo(0, -24);
      ctx.lineTo(0, 24);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.moveTo(22, 0);
      ctx.lineTo(-10, -22);
      ctx.lineTo(-14, -6);
      ctx.lineTo(-22, -9);
      ctx.lineTo(-22, 9);
      ctx.lineTo(-14, 6);
      ctx.lineTo(-10, 22);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = air.team === 'player' ? '#5e88b8' : '#a84743';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    ctx.restore();

    if (air.hp < air.maxHp) {
      this.drawMiniBar(ctx, air.x, air.y - 24, 34, air.hp / air.maxHp, '#b8a056');
    }
  }

  private drawFogOfWar(ctx: CanvasRenderingContext2D, engine: RTSGameEngine) {
    const fog = engine.fogPlayer;
    const total = FOG_COLS * FOG_ROWS;
    const bufA = this.fogBufA;
    const bufB = this.fogBufB;

    for (let i = 0; i < total; i++) {
      const state = fog[i];
      bufA[i] = state === 2 ? 0 : state === 1 ? 102 : 210;
    }

    // Fast 2-pass separable box blur (radius = 1) for soft painted fog edges with zero GC
    for (let y = 0; y < FOG_ROWS; y++) {
      const rowOff = y * FOG_COLS;
      for (let x = 0; x < FOG_COLS; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < FOG_COLS - 1 ? x + 1 : FOG_COLS - 1;
        bufB[rowOff + x] = (bufA[rowOff + xm] + bufA[rowOff + x] + bufA[rowOff + xp]) / 3;
      }
    }

    for (let y = 0; y < FOG_ROWS; y++) {
      const ym = (y > 0 ? y - 1 : 0) * FOG_COLS;
      const yc = y * FOG_COLS;
      const yp = (y < FOG_ROWS - 1 ? y + 1 : FOG_ROWS - 1) * FOG_COLS;
      for (let x = 0; x < FOG_COLS; x++) {
        bufA[yc + x] = (bufB[ym + x] + bufB[yc + x] + bufB[yp + x]) / 3;
      }
    }

    const data = this.fogImageData.data;
    for (let i = 0; i < total; i++) {
      const off = i * 4;
      data[off] = 13;
      data[off + 1] = 15;
      data[off + 2] = 12;
      data[off + 3] = bufA[i];
    }
    this.fogCtx.putImageData(this.fogImageData, 0, 0);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.fogCanvas, 0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    ctx.restore();
  }

  private drawCivilian(ctx: CanvasRenderingContext2D, c: Civilian, time: number) {
    // Round H: civilians at soldier scale, painted like them — hair/hat,
    // skin tone, shirt shading and a bag, all deterministic per civilian.
    const fleeing = c.activity === 'fleeing';
    const working = c.activity === 'working';
    const stride = working
      ? Math.sin(time * 5 + c.id) * 0.8
      : Math.sin(c.animPhase) * (fleeing ? 3.6 : 2.4);
    const bob = working
      ? Math.sin(time * 6 + c.id) * 0.5
      : Math.abs(Math.cos(c.animPhase)) * (fleeing ? 1.0 : 0.55);
    const skins = ['#8b6a4e', '#6e4f36', '#a87f5c', '#5c4030', '#c09a76'];
    const skin = skins[Math.floor(this.hash01(c.id * 23 + 2) * skins.length) % skins.length];
    const pantsCols = ['#38414a', '#4a4236', '#3d3c36', '#54453a'];
    const pants = pantsCols[Math.floor(this.hash01(c.id * 29 + 4) * pantsCols.length) % pantsCols.length];
    const hatKind = Math.floor(this.hash01(c.id * 37 + 6) * 3); // 0 hair, 1 cap, 2 straw hat

    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.scale(1.58, 1.58);

    // Cast shadow SE, same sun as the soldiers
    ctx.fillStyle = 'rgba(10, 11, 8, 0.38)';
    ctx.beginPath();
    ctx.moveTo(-2.6, 0.4);
    ctx.lineTo(2.6, 0.4);
    ctx.lineTo(11.5, 7.6);
    ctx.lineTo(7.6, 9.2);
    ctx.closePath();
    ctx.fill();

    // Two-segment legs with shoes
    const hipY = -7.6 - bob * 0.4 + (working ? 1.1 : 0);
    const legs = [
      { hipX: -1.1, footX: -1.3 - stride, lift: Math.max(0, -Math.cos(c.animPhase)) * (fleeing ? 1.9 : 1.1), far: true },
      { hipX: 1.1, footX: 1.3 + stride, lift: Math.max(0, Math.cos(c.animPhase)) * (fleeing ? 1.9 : 1.1), far: false },
    ];
    for (const leg of legs) {
      const footY = -0.25 - (working ? 0 : leg.lift);
      const kneeX = (leg.hipX + leg.footX) / 2 + 1.15;
      const kneeY = (hipY + footY) / 2;
      ctx.strokeStyle = '#101208';
      ctx.lineWidth = 3.7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(leg.hipX, hipY);
      ctx.lineTo(kneeX, kneeY);
      ctx.lineTo(leg.footX, footY - 0.6);
      ctx.stroke();
      ctx.strokeStyle = pants;
      ctx.lineWidth = 2.7;
      ctx.stroke();
      if (leg.far) {
        ctx.strokeStyle = 'rgba(0,0,0,0.28)';
        ctx.stroke();
      }
      ctx.fillStyle = '#24211c';
      ctx.fillRect(leg.footX - 1.35, footY - 1.35, 3.3, 1.45);
    }

    // Torso: shirt with NW highlight, waist shade, collar
    const lean = fleeing ? 0.16 : working ? 0.34 + Math.sin(time * 6 + c.id) * 0.07 : 0.05;
    ctx.save();
    ctx.translate(0, -bob * 0.5 + (working ? 1.1 : 0));
    ctx.translate(0, -7.6);
    ctx.rotate(lean);
    ctx.translate(0, 7.6);
    ctx.fillStyle = '#101208';
    ctx.beginPath();
    ctx.roundRect(-3.55, -14.35, 7.1, 7.3, 2.0);
    ctx.fill();
    ctx.fillStyle = c.shirtColor;
    ctx.beginPath();
    ctx.roundRect(-3.05, -13.9, 6.1, 6.5, 1.7);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,240,200,0.15)';
    ctx.fillRect(-3.05, -13.9, 6.1, 2.1);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(-3.05, -9.3, 6.1, 1.9);
    // Shoulder bag strap + bag (patrolling/working)
    if (!fleeing) {
      ctx.strokeStyle = 'rgba(30,24,16,0.85)';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(-2.5, -13.7);
      ctx.lineTo(2.7, -8.6);
      ctx.stroke();
      ctx.fillStyle = '#6b5636';
      ctx.strokeStyle = '#241a0f';
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.roundRect(1.7, -9.6, 3.3, 3.1, 0.7);
      ctx.fill();
      ctx.stroke();
    }

    // Arms: up when fleeing, pumping when walking, crate when working
    if (fleeing) {
      const wave = Math.sin(time * 11 + c.id * 3) * 1.1;
      this.drawArm(ctx, -1.7, -13.2, -4.1, -16.4, -4.9, -20.1 + wave, c.shirtColor);
      this.drawArm(ctx, 1.9, -13.2, 4.3, -16.2, 5.1, -19.7 - wave, c.shirtColor);
    } else if (working) {
      const workShift = Math.sin(time * 6 + c.id) * 1.25;
      this.drawArm(ctx, -1.7, -13.0, 0.8, -10.6, 3.3, -9.3 + workShift * 0.5, c.shirtColor);
      ctx.fillStyle = '#7c5d39';
      ctx.strokeStyle = '#241a0f';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.roundRect(2.5, -11.3 + workShift, 4.6, 3.7, 0.6);
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(36,26,15,0.6)';
      ctx.beginPath();
      ctx.moveTo(2.5, -9.45 + workShift);
      ctx.lineTo(7.1, -9.45 + workShift);
      ctx.stroke();
      this.drawArm(ctx, 1.9, -13.0, 3.5, -11.2, 5.6, -9.0 + workShift * 0.5, c.shirtColor);
    } else {
      const swing = Math.sin(c.animPhase) * 2.3;
      this.drawArm(ctx, -1.7, -13.2, -2.9 + swing * 0.4, -10.7, -3.2 + swing, -8.3, c.shirtColor);
      this.drawArm(ctx, 1.9, -13.2, 3.1 - swing * 0.4, -10.7, 3.5 - swing, -8.3, c.shirtColor);
    }

    // Head: skin, nose, hair or hat
    ctx.fillStyle = skin;
    ctx.fillRect(-0.65, -15.5, 1.7, 1.7);
    ctx.strokeStyle = '#101208';
    ctx.lineWidth = 0.65;
    ctx.beginPath();
    ctx.arc(0.35, -16.9, 2.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(2.55, -17.1);
    ctx.lineTo(3.2, -16.6);
    ctx.lineTo(2.5, -16.3);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#1c1610';
    ctx.beginPath();
    ctx.arc(2.05, -17.3, 0.32, 0, Math.PI * 2);
    ctx.fill();
    if (hatKind === 0) {
      ctx.fillStyle = this.hash01(c.id * 41) < 0.5 ? '#2a2018' : '#171310';
      ctx.beginPath();
      ctx.arc(0.15, -17.35, 2.55, Math.PI * 0.92, Math.PI * 2.02);
      ctx.lineTo(2.45, -16.9);
      ctx.quadraticCurveTo(0.4, -18.15, -2.35, -16.9);
      ctx.closePath();
      ctx.fill();
    } else if (hatKind === 1) {
      ctx.fillStyle = '#5c4a36';
      ctx.beginPath();
      ctx.arc(0.25, -17.5, 2.6, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(1.5, -17.85, 2.7, 0.8);
    } else {
      // Straw hat: wide brim + dome
      ctx.fillStyle = '#c2a55e';
      ctx.strokeStyle = '#6b5636';
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.ellipse(0.3, -17.95, 3.9, 1.05, -0.06, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0.25, -18.0, 2.15, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#8a6d3a';
      ctx.fillRect(-1.9, -18.35, 4.3, 0.65);
    }
    ctx.restore();
    ctx.restore();
  }

  private drawTrenchSegments(
    ctx: CanvasRenderingContext2D,
    engine: RTSGameEngine,
    inView: (x: number, y: number, pad?: number) => boolean
  ) {
    for (const seg of engine.trenchSegments) {
      const mx = (seg.x1 + seg.x2) * 0.5;
      const my = (seg.y1 + seg.y2) * 0.5;
      if (!inView(mx, my, seg.length * 0.6 + 60)) continue;

      if (seg.team !== 'player') {
        const col = Math.max(0, Math.min(FOG_COLS - 1, Math.floor(mx / FOG_CELL)));
        const row = Math.max(0, Math.min(FOG_ROWS - 1, Math.floor(my / FOG_CELL)));
        if (engine.fogPlayer[row * FOG_COLS + col] === 0) continue;
      }

      this.drawSingleTrenchSegment(ctx, seg, engine);
    }
  }

  // Deterministic 0..1 hash so trench irregularity is stable between frames
  private trenchHash(n: number): number {
    const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }

  /**
   * One trench strip in local coords (length along +x, fire side = -y).
   * Depth is faked for the high camera: far (fire-side) timber wall band,
   * floor offset toward the viewer, bright near lip, spoil parapet and
   * sandbags only on the fire side. Stages by progress: staked trace ->
   * shallow scrape -> deep pit with revetment -> boards + sandbags + wire.
   * Duckboards run lengthwise in broken lengths, never cross-ties.
   */
  private drawTrenchStrip(ctx: CanvasRenderingContext2D, length: number, pct: number, seed: number) {
    const hl = length * 0.5;
    const d = Math.max(0, Math.min(1, pct / 100));
    const hash = (i: number) => this.trenchHash(seed * 91.7 + i);

    // Churned-earth apron, widening as digging progresses
    ctx.fillStyle = `rgba(62, 48, 32, ${0.34 + d * 0.42})`;
    ctx.beginPath();
    const apron = 11 + d * 5;
    for (let x = -hl - 6; x <= hl + 6; x += 18) {
      const y = -apron + (hash(x) - 0.5) * 3;
      if (x === -hl - 6) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    for (let x = hl + 6; x >= -hl - 6; x -= 18) ctx.lineTo(x, apron + (hash(x + 500) - 0.5) * 3);
    ctx.closePath();
    ctx.fill();

    // Spoil mounds: big parapet on the fire side, smaller heap behind
    for (let x = -hl + 4, i = 0; x <= hl - 2; x += 12, i++) {
      const r = (4.6 + hash(i) * 3.4) * (0.3 + d * 0.85);
      ctx.fillStyle = i % 2 ? '#5f4b34' : '#6d573c';
      ctx.beginPath();
      ctx.ellipse(x, -10.5 - d * 1.5, r, r * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(150, 122, 84, 0.35)';
      ctx.beginPath();
      ctx.ellipse(x - r * 0.25, -11.5 - d * 1.5, r * 0.55, r * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
      const rr = r * 0.62;
      ctx.fillStyle = i % 2 ? '#665136' : '#59452e';
      ctx.beginPath();
      ctx.ellipse(x + 6, 10.5, rr, rr * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    if (pct < 10) {
      // Stage: staked trace only — scraped centre line, string, pegs
      ctx.strokeStyle = 'rgba(122, 101, 71, 0.9)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-hl, 0);
      ctx.lineTo(hl, 0);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(216, 200, 160, 0.8)';
      ctx.lineWidth = 0.9;
      ctx.setLineDash([5, 4]);
      for (const sy of [-7.5, 7.5]) {
        ctx.beginPath(); ctx.moveTo(-hl, sy); ctx.lineTo(hl, sy); ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = '#8b683e';
      for (let x = -hl + 4; x <= hl - 2; x += 27) {
        ctx.fillRect(x - 1, -10, 2, 6);
        ctx.fillRect(x - 1, 4.5, 2, 6);
      }
      return;
    }

    // Pit: width/depth grow with progress, edges jittered (hand-dug)
    const pitHalf = 2.4 + 4.4 * Math.min(1, (pct - 5) / 70);
    const pitPath = (inset: number) => {
      ctx.beginPath();
      for (let x = -hl + inset; x <= hl - inset; x += 16) {
        const y = -pitHalf + (hash(x + 900) - 0.5) * 1.6;
        if (x === -hl + inset) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (let x = hl - inset; x >= -hl + inset; x -= 16) {
        ctx.lineTo(x, pitHalf + (hash(x + 1400) - 0.5) * 1.6);
      }
      ctx.closePath();
    };
    ctx.fillStyle = pct < 45 ? '#332619' : pct < 75 ? '#20160e' : '#140f0a';
    pitPath(1);
    ctx.fill();
    // Earth steps/traverses closing both ends
    ctx.fillStyle = '#4a3826';
    for (const sx of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(sx * (hl - 1), -pitHalf);
      ctx.lineTo(sx * (hl - 11), 0);
      ctx.lineTo(sx * (hl - 1), pitHalf);
      ctx.closePath();
      ctx.fill();
    }

    // Far wall: timber revetment band installed along a growing fraction
    if (pct > 38) {
      const frac = Math.min(1, (pct - 38) / 52);
      const wallH = 1.4 + 3.1 * Math.min(1, (pct - 38) / 45);
      const x0 = -hl + 3;
      const x1 = x0 + (length - 6) * frac;
      ctx.fillStyle = '#4c3621';
      ctx.fillRect(x0, -pitHalf, x1 - x0, wallH);
      ctx.strokeStyle = 'rgba(140, 104, 64, 0.55)';
      ctx.lineWidth = 0.8;
      for (let i = 1; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(x0, -pitHalf + (wallH * i) / 3);
        ctx.lineTo(x1, -pitHalf + (wallH * i) / 3);
        ctx.stroke();
      }
      ctx.fillStyle = '#2c1f12'; // revetment stakes, irregular spacing
      for (let x = x0 + 5, i = 0; x <= x1 - 3; x += 19 + hash(i + 60) * 9, i++) {
        ctx.fillRect(x - 1.1, -pitHalf - 0.6, 2.2, wallH + 1.4);
      }
    } else {
      // Shallow scrape: shadowed far lip only
      ctx.fillStyle = 'rgba(16, 11, 7, 0.65)';
      ctx.fillRect(-hl + 2, -pitHalf, length - 4, 1.6);
    }

    // Floor + longitudinal duckboards in broken lengths (55%+)
    if (pct > 55) {
      const frac = Math.min(1, (pct - 55) / 45);
      const laid = (length - 14) * frac;
      ctx.fillStyle = '#5c4328';
      for (let x = -hl + 7, i = 0; x <= -hl + 7 + laid - 16; x += 19, i++) {
        ctx.fillRect(x, -1.6, 16, 2.4);
        ctx.fillRect(x + 7, 2.2, 16, 2.4);
      }
      ctx.fillStyle = '#453218'; // sparse battens under the planks
      for (let x = -hl + 16; x <= -hl + 7 + laid - 4; x += 41) ctx.fillRect(x, -2.4, 2.6, 7.6);
    }

    // Bright near lip + dark far edge = the drop, readable from above
    ctx.strokeStyle = 'rgba(160, 130, 88, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-hl + 2, pitHalf + 0.8);
    ctx.lineTo(hl - 2, pitHalf + 0.8);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(10, 7, 4, 0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-hl + 2, -pitHalf - 0.7);
    ctx.lineTo(hl - 2, -pitHalf - 0.7);
    ctx.stroke();

    // Sandbags on the fire side only, laid along a growing fraction,
    // second staggered row near completion
    if (pct > 62) {
      const frac = Math.min(1, (pct - 62) / 38);
      const rows = pct > 86 ? 2 : 1;
      for (let row = 0; row < rows; row++) {
        const by = -pitHalf - 5.4 - row * 3.6;
        for (let x = -hl + 1 + row * 5, i = 0; x <= -hl + 1 + (length - 10) * frac; x += 10, i++) {
          ctx.save();
          ctx.translate(x + 4.5, by + (hash(i + row * 40) - 0.5) * 1.2);
          ctx.rotate((hash(i + 80 + row * 40) - 0.5) * 0.14);
          ctx.fillStyle = (i + row) % 2 ? '#8e7d60' : '#7d6c52';
          ctx.strokeStyle = '#463a28';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.roundRect(-4.7, -2.4, 9.4, 4.8, 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // Barbed wire in front of the parapet once finished
    if (pct >= 100) {
      ctx.strokeStyle = 'rgba(186, 194, 190, 0.34)';
      ctx.lineWidth = 0.8;
      for (let x = -hl + 5; x <= hl - 4; x += 9) {
        ctx.beginPath();
        ctx.arc(x, -17.5, 2.9, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  private getTrenchSprite(seg: TrenchSegment): HTMLCanvasElement {
    const bucket = seg.progress >= 100 ? 100 : Math.floor(seg.progress / 5) * 5;
    const hit = this.trenchSpriteCache.get(seg.id);
    if (hit && hit.bucket === bucket) return hit.canvas;
    if (this.trenchSpriteCache.size > 80) this.trenchSpriteCache.clear();
    const w = Math.ceil(seg.length + 48);
    const h = 64;
    const canvas = document.createElement('canvas');
    canvas.width = w * 2; // 2x for zoom sharpness
    canvas.height = h * 2;
    const c = canvas.getContext('2d');
    if (c) {
      c.scale(2, 2);
      c.translate(w * 0.5, h * 0.5);
      this.drawTrenchStrip(c, seg.length, bucket === 100 ? 100 : bucket + 2.5, seg.id);
    }
    this.trenchSpriteCache.set(seg.id, { bucket, canvas });
    return canvas;
  }

  private drawSingleTrenchSegment(ctx: CanvasRenderingContext2D, seg: TrenchSegment, engine: RTSGameEngine) {
    // Continuous connection trenches linking to snapped posto_mg / bunker_aa
    for (const bid of seg.connectedBuildingIds) {
      const b = engine.buildings.find((x) => x.id === bid);
      if (!b) continue;
      const d1 = Math.hypot(b.x - seg.x1, b.y - seg.y1);
      const d2 = Math.hypot(b.x - seg.x2, b.y - seg.y2);
      const ex = d1 <= d2 ? seg.x1 : seg.x2;
      const ey = d1 <= d2 ? seg.y1 : seg.y2;

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(72, 56, 38, 0.85)';
      ctx.lineWidth = 17;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = seg.progress >= 100 ? '#18120c' : '#3a2d1f';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      if (seg.flood > 0.05) {
        ctx.strokeStyle = `rgba(74, 102, 108, ${0.25 + 0.55 * seg.flood})`;
        ctx.lineWidth = 2 + 4 * seg.flood;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      // Lit near lip so the stub reads as a dug channel, not a road
      ctx.strokeStyle = 'rgba(160, 130, 88, 0.5)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ex, ey + 5);
      ctx.lineTo(b.x, b.y + 5);
      ctx.stroke();
      ctx.restore();
    }

    const mx = (seg.x1 + seg.x2) * 0.5;
    const my = (seg.y1 + seg.y2) * 0.5;
    const angle = Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1);
    const sprite = this.getTrenchSprite(seg);
    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(angle);
    ctx.drawImage(sprite, -(seg.length + 48) * 0.5, -32, seg.length + 48, 64);
    if (seg.flood > 0.03) this.drawTrenchFlood(ctx, seg, engine);
    ctx.restore();

    if (seg.progress < 100) {
      const pct = Math.max(0, Math.min(100, seg.progress));
      this.drawMiniBar(ctx, mx, my + 16, Math.min(90, seg.length * 0.65), pct / 100, seg.underFirePaused ? '#b85042' : '#c28b30');
      ctx.fillStyle = 'rgba(22, 26, 20, 0.9)';
      ctx.fillRect(mx - 52, my - 30, 104, 13);
      ctx.fillStyle = '#e8dfc8';
      ctx.font = 'bold 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        seg.activeWorkers > 0 ? `CAVANDO ${Math.floor(pct)}% · ${seg.activeWorkers}` : `AGUARDANDO CAVADORES ${Math.floor(pct)}%`,
        mx,
        my - 23.5
      );
      if (seg.underFirePaused) {
        ctx.fillStyle = 'rgba(112, 34, 28, 0.9)';
        ctx.fillRect(mx - 36, my - 24, 72, 11);
        ctx.fillStyle = '#f2d9d4';
        ctx.font = 'bold 7.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('EM FOGO · PAUSADO', mx, my - 18.5);
      }
      return;
    }

    if (seg.flood >= 0.35) {
      const draining = seg.drainingWorkers > 0;
      const label = draining
        ? `DRENANDO ${Math.round(seg.flood * 100)}% · ${seg.drainingWorkers}`
        : `ALAGADA ${Math.round(seg.flood * 100)}%`;
      ctx.font = 'bold 8px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = draining ? 'rgba(38, 62, 58, 0.92)' : 'rgba(34, 54, 66, 0.92)';
      ctx.fillRect(mx - tw * 0.5, my - 30, tw, 13);
      ctx.strokeStyle = draining ? 'rgba(126, 178, 160, 0.7)' : 'rgba(127, 166, 184, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(mx - tw * 0.5, my - 30, tw, 13);
      ctx.fillStyle = '#dcebee';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my - 23.5);
    }
    if (seg.hp < seg.maxHp) {
      this.drawMiniBar(ctx, mx, my + 16, Math.min(84, seg.length * 0.6), seg.hp / seg.maxHp, seg.team === 'player' ? '#5e88b8' : '#a84743');
    }
  }

  /**
   * Flood overlay in trench-local coords (length along +x), drawn over the
   * cached dry sprite so the cache never needs flood buckets: mud-darkened
   * apron and slumped edges, standing water pooling in the low stretches
   * first, sky reflection streaks and rain ripples on the surface.
   */
  private drawTrenchFlood(ctx: CanvasRenderingContext2D, seg: TrenchSegment, engine: RTSGameEngine) {
    const f = seg.flood;
    const hl = seg.length * 0.5;
    const hash = (i: number) => this.trenchHash(seg.id * 57.3 + i);

    // Saturated mud apron + splatter along both lips
    ctx.fillStyle = `rgba(38, 28, 18, ${0.16 + 0.3 * f})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, hl + 8, 13 + 4 * f, 0, 0, Math.PI * 2);
    ctx.fill();
    for (let x = -hl + 3, i = 0; x <= hl - 3; x += 11, i++) {
      const side = i % 2 === 0 ? 1 : -1;
      ctx.fillStyle = `rgba(44, 33, 21, ${0.35 + 0.4 * f})`;
      ctx.beginPath();
      ctx.ellipse(x + (hash(i) - 0.5) * 5, side * (9.5 + hash(i + 40) * 4), 3.5 + hash(i + 80) * 4, 1.8 + hash(i + 120) * 1.6, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Water pools: low spots fill first (hash gate), merging as f rises.
    // Pool half-width grows toward the pit walls (pitHalf ~6.8 finished).
    const poolHalf = 1.1 + 4.9 * f;
    for (let x = -hl + 9, i = 0; x <= hl - 9; x += 17, i++) {
      if (hash(i + 200) > 0.25 + 0.85 * f) continue;
      const rx = 10 + hash(i + 240) * 9 + 6 * f;
      const ry = poolHalf * (0.72 + hash(i + 280) * 0.34);
      const cy = (hash(i + 320) - 0.5) * 1.6;
      ctx.fillStyle = `rgba(46, 68, 72, ${0.5 + 0.38 * f})`;
      ctx.beginPath();
      ctx.ellipse(x, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      // Sky reflection, offset toward the NW light
      ctx.fillStyle = `rgba(150, 178, 184, ${0.16 + 0.26 * f})`;
      ctx.beginPath();
      ctx.ellipse(x - rx * 0.18, cy - ry * 0.32, rx * 0.62, ry * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(216, 232, 234, ${0.14 + 0.3 * f})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - rx * 0.55, cy - ry * 0.45);
      ctx.lineTo(x + rx * 0.25, cy - ry * 0.45);
      ctx.stroke();
      // Rain ripples while it is actually raining
      if (engine.rainIntensity > 0.12) {
        const phase = (engine.time * 1.6 + hash(i + 360) * 3) % 1;
        ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.4 * engine.rainIntensity})`;
        ctx.beginPath();
        ctx.ellipse(x + (hash(i + 400) - 0.5) * rx, cy, 1.5 + phase * 5.5, (1.5 + phase * 5.5) * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Submerged duckboards darken under deep water
    if (f > 0.55) {
      ctx.fillStyle = `rgba(30, 44, 48, ${(f - 0.55) * 0.55})`;
      ctx.fillRect(-hl + 6, -3.4, seg.length - 12, 6.8);
    }
  }

  private drawTrenchPreview(ctx: CanvasRenderingContext2D, preview: TrenchDrawPreview, engine: RTSGameEngine) {
    ctx.save();
    ctx.strokeStyle = preview.valid ? '#b8c494' : '#c7645c';
    ctx.lineWidth = 14;
    ctx.globalAlpha = 0.28;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(preview.x1, preview.y1);
    ctx.lineTo(preview.x2, preview.y2);
    ctx.stroke();

    ctx.globalAlpha = 0.92;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.moveTo(preview.x1, preview.y1);
    ctx.lineTo(preview.x2, preview.y2);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const bid of preview.snappedBuildingIds) {
      const b = engine.buildings.find((x) => x.id === bid);
      if (!b) continue;
      ctx.strokeStyle = '#d4b158';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(b.x, b.y, Math.max(b.width, b.height) * 0.65, 0, Math.PI * 2);
      ctx.stroke();
    }

    const mx = (preview.x1 + preview.x2) * 0.5;
    const my = (preview.y1 + preview.y2) * 0.5;
    const label = preview.valid
      ? `Trincheira · ${preview.cost} Sup${preview.snappedBuildingIds.length ? ' (Conectada)' : ''}`
      : preview.reason || 'Traçado inválido';
    ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
    const tw = ctx.measureText(label).width + 16;
    ctx.fillStyle = preview.valid ? 'rgba(22, 28, 20, 0.92)' : 'rgba(98, 28, 24, 0.94)';
    ctx.fillRect(mx - tw * 0.5, my - 26, tw, 20);
    ctx.strokeStyle = preview.valid ? '#a2b57e' : '#d48d86';
    ctx.lineWidth = 1;
    ctx.strokeRect(mx - tw * 0.5, my - 26, tw, 20);
    ctx.fillStyle = '#f3f1e8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my - 16);
    ctx.restore();
  }

  private drawPlacementGhost(ctx: CanvasRenderingContext2D, placement: PlacementState, engine: RTSGameEngine) {
    const spec = BUILDING_SPECS[placement.kind];
    const cityZone = engine.cityZones.player;
    if (spec.cityOnly || placement.kind === 'base_avancada') {
      ctx.save();
      ctx.strokeStyle =
        placement.kind === 'base_avancada' ? 'rgba(204, 152, 74, 0.45)' : 'rgba(164, 192, 128, 0.40)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.arc(
        cityZone.x,
        cityZone.y,
        placement.kind === 'base_avancada' ? cityZone.radius - 40 : cityZone.radius,
        0,
        Math.PI * 2
      );
      ctx.stroke();
      ctx.restore();
    } else {
      const hq = engine.buildings.find((b) => b.team === 'player' && b.kind === 'hq');
      if (hq && spec.buildRadiusFromHQ && !spec.allowsFrontlinePlacement) {
        ctx.save();
        ctx.strokeStyle = 'rgba(204, 172, 84, 0.35)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([10, 8]);
        ctx.beginPath();
        ctx.arc(hq.x, hq.y, spec.buildRadiusFromHQ, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.save();
    ctx.translate(placement.x, placement.y);
    // Desaturated khaki-olive for valid placement, muted terracotta for invalid (zero neon)
    ctx.fillStyle = placement.valid ? 'rgba(156, 172, 118, 0.26)' : 'rgba(156, 62, 54, 0.28)';
    ctx.strokeStyle = placement.valid ? '#b8c494' : '#c7645c';
    ctx.lineWidth = 2.0;
    ctx.fillRect(-spec.width * 0.5, -spec.height * 0.5, spec.width, spec.height);
    ctx.strokeRect(-spec.width * 0.5, -spec.height * 0.5, spec.width, spec.height);

    ctx.fillStyle = '#cfb158';
    ctx.fillRect(spec.width * 0.5 + 1, -7, 6, 14);

    if (!placement.valid && placement.reason) {
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      const tw = ctx.measureText(placement.reason).width + 18;
      ctx.fillStyle = 'rgba(98, 28, 24, 0.94)';
      ctx.fillRect(-tw * 0.5, -spec.height * 0.5 - 32, tw, 22);
      ctx.strokeStyle = '#d48d86';
      ctx.lineWidth = 1;
      ctx.strokeRect(-tw * 0.5, -spec.height * 0.5 - 32, tw, 22);
      ctx.fillStyle = '#f5ebe6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(placement.reason, 0, -spec.height * 0.5 - 21);
    }

    ctx.restore();
  }

  /** Deterministic puddles on a coarse grid over the visible rect only:
   *  dark wet rim, sky-reflecting surface, rain ripples while raining. */
  private drawGroundPuddles(
    ctx: CanvasRenderingContext2D,
    engine: RTSGameEngine,
    visX0: number,
    visY0: number,
    visX1: number,
    visY1: number
  ) {
    const w = engine.groundWetness;
    const cell = 185;
    const gx0 = Math.floor(visX0 / cell);
    const gy0 = Math.floor(visY0 / cell);
    const gx1 = Math.floor(visX1 / cell);
    const gy1 = Math.floor(visY1 / cell);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const seed = gx * 374761 + gy * 668265;
        if (this.hash01(seed) > 0.16 + 0.5 * w) continue;
        const px = (gx + 0.2 + this.hash01(seed + 1) * 0.6) * cell;
        const py = (gy + 0.2 + this.hash01(seed + 2) * 0.6) * cell;
        const rx = (16 + this.hash01(seed + 3) * 30) * (0.55 + 0.65 * w);
        const ry = rx * (0.34 + this.hash01(seed + 4) * 0.16);
        ctx.fillStyle = `rgba(42, 36, 26, ${0.18 + 0.24 * w})`;
        ctx.beginPath();
        ctx.ellipse(px, py + 2, rx * 1.12, ry * 1.18, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(88, 112, 116, ${0.2 + 0.34 * w})`;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(178, 200, 204, ${0.1 + 0.2 * w})`;
        ctx.beginPath();
        ctx.ellipse(px - rx * 0.2, py - ry * 0.3, rx * 0.55, ry * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
        if (engine.rainIntensity > 0.12) {
          const phase = (engine.time * 1.7 + this.hash01(seed + 5) * 3) % 1;
          ctx.strokeStyle = `rgba(210, 230, 234, ${(1 - phase) * 0.38 * engine.rainIntensity})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.ellipse(px + (this.hash01(seed + 6) - 0.5) * rx, py, 2 + phase * 7, (2 + phase * 7) * 0.4, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  }

  private drawAtmosphere(
    ctx: CanvasRenderingContext2D,
    engine: RTSGameEngine,
    cam: CameraState,
    width: number,
    height: number
  ) {
    const h = engine.timeOfDay;
    // Ambient floor: night tint caps at 16% so the map is never black/unreadable.
    let nightAlpha = 0;
    if (h >= 18.5 && h <= 24) {
      nightAlpha = Math.min(0.16, ((h - 18.5) / 2.5) * 0.16);
    } else if (h >= 0 && h < 6) {
      nightAlpha = Math.min(0.16, ((6 - h) / 2.5) * 0.16);
    }

    const viewW = width / cam.zoom + 40;
    const viewH = height / cam.zoom + 40;

    if (nightAlpha > 0.01) {
      ctx.fillStyle = `rgba(30, 44, 76, ${nightAlpha})`;
      ctx.fillRect(cam.x - viewW * 0.5, cam.y - viewH * 0.5, viewW, viewH);
    } else {
      // Directional late-afternoon light over the whole frame: warm from
      // the NW corner cooling to blue-grey shade in the SE, strongest in
      // the golden hours, a whisper of it the rest of the day.
      const golden = h >= 15.5 && h < 18.5 ? 1 : h >= 6 && h < 15.5 ? 0.45 : 0.7;
      const x0 = cam.x - viewW * 0.5;
      const y0 = cam.y - viewH * 0.5;
      const lightGrad = ctx.createLinearGradient(x0, y0, x0 + viewW, y0 + viewH);
      lightGrad.addColorStop(0, `rgba(255, 176, 92, ${0.13 * golden})`);
      lightGrad.addColorStop(0.5, `rgba(255, 176, 92, ${0.035 * golden})`);
      lightGrad.addColorStop(1, `rgba(30, 40, 64, ${0.11 * golden})`);
      ctx.fillStyle = lightGrad;
      ctx.fillRect(x0, y0, viewW, viewH);
      // Dust motes drifting through the light (deterministic, view-culled);
      // they vanish once the rain actually starts falling.
      if (engine.rainIntensity < 0.15) {
        ctx.fillStyle = `rgba(255, 224, 168, ${0.16 * golden})`;
        for (let i = 0; i < 34; i++) {
          const mx = x0 + ((this.hash01(i * 37 + 5) * viewW + engine.time * (9 + (i % 5) * 3)) % viewW);
          const my =
            y0 +
            ((this.hash01(i * 53 + 9) * viewH + Math.sin(engine.time * 0.6 + i * 1.7) * 14 + viewH) % viewH);
          ctx.fillRect(mx, my, 1.8, 1.8);
        }
      }
    }

    if (engine.rainIntensity > 0.03) {
      const ri = engine.rainIntensity;
      const startX = cam.x - viewW * 0.5;
      const startY = cam.y - viewH * 0.5;
      ctx.save();
      // Overcast wash + drifting mist banks: the visual side of the
      // sight-range cut (never so thick the map goes unreadable).
      ctx.fillStyle = `rgba(96, 112, 120, ${0.04 + 0.09 * ri})`;
      ctx.fillRect(startX, startY, viewW, viewH);
      for (let i = 0; i < 5; i++) {
        const mx =
          startX +
          ((this.hash01(i * 71 + 3) * viewW + engine.time * (14 + i * 4)) % (viewW + 420)) -
          210;
        const my = startY + this.hash01(i * 97 + 11) * viewH;
        const mist = ctx.createRadialGradient(mx, my, 10, mx, my, 230 + i * 40);
        mist.addColorStop(0, `rgba(178, 194, 198, ${0.1 * ri})`);
        mist.addColorStop(1, 'rgba(178, 194, 198, 0)');
        ctx.fillStyle = mist;
        ctx.beginPath();
        ctx.ellipse(mx, my, 230 + i * 40, 74 + i * 14, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Rain streaks, density/alpha/length by intensity
      ctx.strokeStyle = `rgba(176, 198, 206, ${0.13 + 0.17 * ri})`;
      ctx.lineWidth = 1.1;
      const drops = Math.round(22 + 88 * ri);
      for (let i = 0; i < drops; i++) {
        const rx = startX + ((i * 173 + engine.time * 420) % viewW);
        const ry = startY + ((i * 97 + engine.time * 680) % viewH);
        const len = 12 + 10 * ri + (i % 4) * 2;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - len * 0.42, ry + len);
        ctx.stroke();
      }
      // Ground splash rings where drops land
      ctx.lineWidth = 0.9;
      const splashes = Math.round(36 * ri);
      for (let i = 0; i < splashes; i++) {
        const sx = startX + this.hash01(i * 131 + 7) * viewW;
        const sy = startY + this.hash01(i * 149 + 13) * viewH;
        const phase = (engine.time * 2.2 + this.hash01(i * 167 + 19) * 3) % 1;
        ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.32 * ri})`;
        ctx.beginPath();
        ctx.ellipse(sx, sy, 1.5 + phase * 6, (1.5 + phase * 6) * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawVignette(ctx: CanvasRenderingContext2D, width: number, height: number) {
    if (width <= 0 || height <= 0) return;
    if (!this.vignetteCanvas || this.vignetteW !== width || this.vignetteH !== height) {
      this.vignetteW = width;
      this.vignetteH = height;
      const vc = document.createElement('canvas');
      vc.width = width;
      vc.height = height;
      const vCtx = vc.getContext('2d');
      if (vCtx) {
        const cx = width * 0.5;
        const cy = height * 0.5;
        const r = Math.hypot(cx, cy);
        const g = vCtx.createRadialGradient(cx, cy, r * 0.52, cx, cy, r);
        g.addColorStop(0, 'rgba(14, 12, 9, 0)');
        g.addColorStop(0.76, 'rgba(14, 12, 9, 0.12)');
        g.addColorStop(1, 'rgba(16, 11, 7, 0.26)');
        vCtx.fillStyle = g;
        vCtx.fillRect(0, 0, width, height);
      }
      this.vignetteCanvas = vc;
    }
    if (this.vignetteCanvas) {
      ctx.drawImage(this.vignetteCanvas, 0, 0);
    }
  }

  private drawSelectionBrackets(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const hw = w * 0.5;
    const hh = h * 0.5;
    const len = 7;
    ctx.strokeStyle = 'rgba(232, 224, 196, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(-hw, -hh + len);
    ctx.lineTo(-hw, -hh);
    ctx.lineTo(-hw + len, -hh);
    // Top-right
    ctx.moveTo(hw - len, -hh);
    ctx.lineTo(hw, -hh);
    ctx.lineTo(hw, -hh + len);
    // Bottom-right
    ctx.moveTo(hw, hh - len);
    ctx.lineTo(hw, hh);
    ctx.lineTo(hw - len, hh);
    // Bottom-left
    ctx.moveTo(-hw + len, hh);
    ctx.lineTo(-hw, hh);
    ctx.lineTo(-hw, hh - len);
    ctx.stroke();
  }

  private drawMiniBar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    width: number,
    ratio: number,
    color: string
  ) {
    const clamped = Math.max(0, Math.min(1, ratio));
    ctx.fillStyle = 'rgba(14, 15, 12, 0.78)';
    ctx.fillRect(cx - width * 0.5, cy, width, 3);
    ctx.fillStyle = color;
    ctx.fillRect(cx - width * 0.5, cy, width * clamped, 3);
  }
}
