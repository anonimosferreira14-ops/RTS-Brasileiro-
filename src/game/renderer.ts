import { BUILDING_SPECS } from './buildings';
import { FOG_CELL, FOG_COLS, FOG_ROWS, RTSGameEngine } from './engine';
import { FACTIONS } from './factions';
import {
  AIRCRAFT_SPRITE_WIDTH_FACTOR,
  BUILDING_FACADE,
  BUILDING_FACADE_DEFAULT,
  DRONE_SPRITE_WIDTH,
  SOLDIER_DRAW_SCALE,
  SOLDIER_VISUAL_HEIGHT,
  TREE_DRAW_FACTOR,
  TREE_SPRITE_SIZE,
  aircraftVisualDims,
  vehicleVisualDims,
} from './scale';
import {
  SPRITE_CONFIG,
  drawSpriteFrame,
  getAircraftSheetSprite,
  getAnimSprite,
  getBuildingSprite,
  getDroneSprite,
  getExplosionSprite,
  getGuaraniDamageSprite,
  getHouseDamageSprite,
  getMedicSprite,
  getSoldierSprite,
  getBackhoeSprite,
  getBaseBuildingSprite,
  getHarvesterSprite,
  getLauncherSprite,
  getPropSprite,
  getStoredBuildingSprite,
  getTrenchTileSprite,
  getVehicleSprite,
  hasEmbeddedSheet,
} from './sprites';
import { isoGroundPattern, whenGroundTexturesReady } from './textures';
import {
  BRIDGES,
  getRiverCenterX,
  isOnRoad,
  roadSurfaceAt,
  isPointInRiver,
  MAIN_ROADS,
  RIVER_WIDTH,
  EAST_BASE,
  WEST_BASE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  TACTICAL_ZONES,
  elevationAt,
  sx,
  sy,
} from './mapGen';
import {
  Building,
  FactionId,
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

// One sun for the whole map. The match starts at 08:30, so morning light
// comes low from the NW and every cast shadow falls long toward the SE,
// elongated by SHADOW_DX/DY per unit of object height. Terrain hillshade,
// road/river banks, building/vehicle/prop/tree shadows share this direction.
const TERRAIN_SCALE = 0.52; // item 6: mundo 8198x4460 com o mesmo teto de memória do bake
const SHADOW_DX = 0.92;
const SHADOW_DY = 1.18;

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
    whenGroundTexturesReady(() => this.bakeTerrain(engine));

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
    bgGrad.addColorStop(0, '#5d6444');
    bgGrad.addColorStop(0.5, '#555e3e');
    bgGrad.addColorStop(1, '#4c5438');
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
        const cityDx = Math.max(sx(2744) - wx, 0, wx - sx(4256));
        const cityDy = Math.max(sy(650) - wy, 0, wy - sy(3100));
        let flat = 1 - smoothstep(0, 280, Math.hypot(cityDx, cityDy));
        for (const base of [
          [WEST_BASE.x, WEST_BASE.y],
          [EAST_BASE.x, EAST_BASE.y],
        ] as const) {
          flat = Math.max(flat, 1 - smoothstep(240, 640, Math.hypot(wx - base[0], wy - base[1])));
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
        h = h * (1 - flat * 0.76) + 0.46 * flat * 0.76;
        h -= valley * 0.3; // incised river valley below the plain
        h += elevationAt(wx, wy) * 0.34; // item 6: colinas nomeadas sobem no relevo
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
          let r = 84 + (nGrass - 0.5) * 30 + (nFine - 0.5) * 14;
          let g = 94 + (nGrass - 0.5) * 28 + (nFine - 0.5) * 12;
          let b = 58 + (nGrass - 0.5) * 16 + (nFine - 0.5) * 8;

          // Patchy earth & mud blend using smooth thresholded noise
          if (nMud > 0.57) {
            const m = Math.min(1, (nMud - 0.57) * 3.1);
            r = r * (1 - m) + (106 + (nFine - 0.5) * 16) * m;
            g = g * (1 - m) + (84 + (nFine - 0.5) * 12) * m;
            b = b * (1 - m) + (56 + (nFine - 0.5) * 10) * m;
          } else if (nMud < 0.36) {
            const d = Math.min(1, (0.36 - nMud) * 2.5);
            r = r * (1 - d) + 70 * d;
            g = g * (1 - d) + 78 * d;
            b = b * (1 - d) + 50 * d;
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
          const relief = 1550;
          const nx = -dhdx * relief;
          const ny = -dhdy * relief;
          const invLen = 1 / Math.sqrt(nx * nx + ny * ny + 1);
          // Unit vector toward the NW sun; flat ground shades at ~0.54.
          const shade = (nx * -0.5 + ny * -0.64 + 0.54) * invLen;
          const alt = hC - 0.46;
          let light = 0.98 + (shade - 0.54) * 1.45 + alt * 0.3;
          light = Math.max(0.62, Math.min(1.5, light));
          r *= light;
          g *= light;
          b *= light;
          if (shade > 0.54) {
            // Warm late-afternoon catch-light on NW slopes and high ground
            r += (shade - 0.54) * 44 + Math.max(0, alt) * 26;
            g += (shade - 0.54) * 22 + Math.max(0, alt) * 13;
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

    // Textura de grama pixel art em losango isométrico (45° + altura/2)
    // sobre a base procedural, que segue dando relevo/luz por baixo.
    const grassPattern = isoGroundPattern(ctx, 'grama', 300);
    if (grassPattern) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = grassPattern;
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
      ctx.restore();
    }

    // Grama seca em manchas (pattern isometrico, alpha baixo) e lama
    // nas margens do rio.
    const dryPattern = isoGroundPattern(ctx, 'grama-seca', 340);
    if (dryPattern) {
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.globalCompositeOperation = 'overlay';
      ctx.fillStyle = dryPattern;
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
      ctx.restore();
    }
    const mudPattern = isoGroundPattern(ctx, 'lama', 170);
    if (mudPattern) {
      ctx.save();
      ctx.globalAlpha = 0.34;
      ctx.strokeStyle = mudPattern;
      ctx.lineWidth = 46;
      ctx.lineCap = 'round';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        for (let y = -40; y <= WORLD_HEIGHT + 40; y += 90) {
          const x = getRiverCenterX(y) + side * (RIVER_WIDTH * 0.5 + 26);
          if (y === -40) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();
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
      const cropPattern = isoGroundPattern(ctx, 'lavoura', 260);
      if (cropPattern) {
        ctx.fillStyle = cropPattern;
        ctx.fillRect(farm.x - farm.width * 0.48, farm.y - farm.height * 0.48, farm.width * 0.96, farm.height * 0.96);
      }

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
    const waterPattern = isoGroundPattern(ctx, 'agua-rio', 280);
    if (waterPattern) {
      ctx.save();
      ctx.globalAlpha = 0.85;
      riverStroke(0, RIVER_WIDTH * 0.86, waterPattern as unknown as string);
      ctx.restore();
    }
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
        // Portão de grade brasileiro no vão do muro, entreaberto p/ dentro
        ctx.strokeStyle = 'rgba(28, 30, 28, 0.9)';
        ctx.lineWidth = 1.1;
        for (let gx = ub.x - 7; gx <= ub.x + 1; gx += 2.4) {
          ctx.beginPath(); ctx.moveTo(gx, y1 - 3.5); ctx.lineTo(gx, y1 + 1); ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(ub.x - 8, y1 - 3.5); ctx.lineTo(ub.x + 2, y1 - 3.5);
        ctx.moveTo(ub.x - 8, y1 + 1); ctx.lineTo(ub.x + 2, y1 + 1);
        ctx.stroke();
        // Caixa de correio no pilar do portão
        ctx.fillStyle = '#7c2d2a';
        ctx.fillRect(ub.x + 9, y1 - 3, 5, 4);
        ctx.fillStyle = 'rgba(240, 235, 220, 0.8)';
        ctx.fillRect(ub.x + 10, y1 - 2, 3, 1);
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

    // Poste com fio: catenária entre luminárias alinhadas da mesma rua,
    // com sombra deslocada no asfalto — fiação brasileira sobre a calçada.
    {
      const lamps = engine.props.filter((pr) => pr.kind === 'lamp');
      ctx.lineWidth = 1;
      for (let i = 0; i < lamps.length; i++) {
        for (let k = i + 1; k < lamps.length; k++) {
          const a = lamps[i], b = lamps[k];
          const dx = b.x - a.x, dy = b.y - a.y;
          const d = Math.hypot(dx, dy);
          if (d < 110 || d > 320) continue;
          if (Math.abs(dx) > 46 && Math.abs(dy) > 46) continue; // só mesma rua
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 + 9; // barriga do fio
          ctx.strokeStyle = 'rgba(12, 12, 10, 0.28)';
          ctx.beginPath(); ctx.moveTo(a.x + 7, a.y + 10);
          ctx.quadraticCurveTo(mx + 7, my + 10, b.x + 7, b.y + 10); ctx.stroke();
          ctx.strokeStyle = 'rgba(24, 24, 22, 0.75)';
          ctx.beginPath(); ctx.moveTo(a.x, a.y - 14);
          ctx.quadraticCurveTo(mx, my - 14, b.x, b.y - 14); ctx.stroke();
          ctx.strokeStyle = 'rgba(24, 24, 22, 0.45)';
          ctx.beginPath(); ctx.moveTo(a.x, a.y - 11);
          ctx.quadraticCurveTo(mx, my - 10, b.x, b.y - 11); ctx.stroke();
        }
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
        mudPuddle(r.x1 + dx * t + nx * off, r.y1 + dy * t + ny * off, Math.atan2(dy, dx), 13 + rand() * 17, mudSeed += 13);
      }
    }
    for (let y = 120; y < WORLD_HEIGHT - 80; y += 150) {
      if (rand() < 0.3) continue;
      const side = rand() < 0.5 ? 1 : -1;
      mudPuddle(
        getRiverCenterX(y) + side * (RIVER_WIDTH * 0.5 + 24 + rand() * 30),
        y + rand() * 60,
        Math.PI / 2 + (rand() - 0.5) * 0.5,
        14 + rand() * 17,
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

    // Textura fina de grama/terra assada: tufos e pedrinhas fora das vias,
    // para o terreno não ler liso no zoom do print (22:38).
    for (let i = 0; i < 2600; i++) {
      const mx = 60 + rand() * (WORLD_WIDTH - 120);
      const my = 60 + rand() * (WORLD_HEIGHT - 120);
      if (isPointInRiver(mx, my) || isOnRoad(mx, my, 30)) continue;
      if (engine.urbanBuildings.some((ub) => Math.abs(mx - ub.x) < ub.width * 0.5 + 12 && Math.abs(my - ub.y) < ub.height * 0.5 + 12)) continue;
      const dry = rand() < 0.34;
      ctx.strokeStyle = dry ? 'rgba(168, 156, 96, 0.5)' : 'rgba(46, 64, 32, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let tIdx = 0; tIdx < 3; tIdx++) {
        const tx = mx + (rand() - 0.5) * 7;
        ctx.moveTo(tx, my);
        ctx.lineTo(tx + (rand() - 0.5) * 4, my - 3.5 - rand() * 3.5);
      }
      ctx.stroke();
      if (rand() < 0.3) {
        ctx.fillStyle = 'rgba(122, 112, 96, 0.5)';
        ctx.fillRect(mx + 3, my + 1, 2.6, 1.8);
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
      ctx.lineWidth = r.width + 20;
      roadLine(0, 13, 16);
      ctx.strokeStyle = 'rgba(12, 11, 8, 0.24)';
      ctx.lineWidth = r.width + 15;
      roadLine(0, 7, 9);

      // Gravel/dirt shoulder (the raised bed's skirt)
      ctx.strokeStyle = r.paved ? '#5c574d' : '#5e432d';
      ctx.lineWidth = r.width + 11;
      roadLine(0);
      // Shaded SE slope + sunlit NW lip of the shoulder
      ctx.strokeStyle = 'rgba(16, 14, 10, 0.42)';
      ctx.lineWidth = 5;
      roadLine(seSign * (r.width * 0.5 + 4));
      ctx.strokeStyle = 'rgba(216, 188, 130, 0.4)';
      ctx.lineWidth = 3;
      roadLine(-seSign * (r.width * 0.5 + 4));

      if (r.paved) {
        // Calçada de concreto dos dois lados + meio-fio: a via lê urbana e
        // proporcional, não uma faixa gigante de asfalto (print 22:38).
        ctx.strokeStyle = '#7b7d74';
        ctx.lineWidth = 7;
        for (const side of [-1, 1]) roadLine(side * (r.width * 0.5 + 4.5));
        ctx.strokeStyle = 'rgba(30, 30, 26, 0.5)';
        ctx.lineWidth = 1.6;
        for (const side of [-1, 1]) roadLine(side * (r.width * 0.5 + 1.2));
        ctx.strokeStyle = 'rgba(226, 214, 182, 0.35)';
        ctx.lineWidth = 1.4;
        roadLine(-seSign * (r.width * 0.5 + 8));
        // Juntas da calçada
        ctx.strokeStyle = 'rgba(34, 34, 30, 0.4)';
        ctx.lineWidth = 1.2;
        const joints = Math.floor(len / 46);
        for (let k = 1; k < joints; k++) {
          const t = k / joints;
          for (const side of [-1, 1]) {
            const cxp = r.x1 + dx * t + nx * side * (r.width * 0.5 + 4.5);
            const cyp = r.y1 + dy * t + ny * side * (r.width * 0.5 + 4.5);
            ctx.beginPath();
            ctx.moveTo(cxp - nx * 3.5, cyp - ny * 3.5);
            ctx.lineTo(cxp + nx * 3.5, cyp + ny * 3.5);
            ctx.stroke();
          }
        }
      }

      // Road bed + lighter crown where traffic polishes the centre.
      // Com textura (asfalto/terra batida), o leito é pintado em
      // pattern contínuo — sem peças de encaixe.
      const roadPattern = isoGroundPattern(ctx, r.paved ? 'asfalto' : 'terra-batida', 240);
      ctx.strokeStyle = roadPattern ?? (r.paved ? '#414446' : '#734d32');
      ctx.lineWidth = r.width;
      roadLine(0);
      ctx.strokeStyle = r.paved ? 'rgba(150, 152, 148, 0.13)' : 'rgba(172, 132, 90, 0.2)';
      ctx.lineWidth = r.width * 0.52;
      roadLine(0);

      const trackOff = r.width * 0.22;
      // Twin wheel ruts with a polished inner edge
      ctx.strokeStyle = r.paved ? 'rgba(24, 26, 28, 0.36)' : 'rgba(46, 27, 16, 0.56)';
      ctx.lineWidth = r.paved ? 5 : 6;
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

    // Item 1 (visual): ponte tem sprite isométrico (props) desenhado na
    // camada de props; com a folha embutida, o deck procedural NÃO é
    // assado no terreno por baixo dela. Sem folha, deck procedural assume.
    const bridgeSpriteSheet = hasEmbeddedSheet('predios', 'props_sudeste');
    if (!bridgeSpriteSheet) for (const b of BRIDGES) {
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
      ctx.fillRect(deckX, b.y - 18, b.width, 9);
      ctx.fillRect(deckX, b.y + 9, b.width, 9);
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

    // Baked atmosphere: pale morning sun wash from the NW, barely cooling
    // toward the SE, so terrain, roads and river share one clear daylight.
    const sunWash = ctx.createLinearGradient(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    sunWash.addColorStop(0, 'rgba(255, 222, 164, 0.07)');
    sunWash.addColorStop(0.45, 'rgba(255, 222, 164, 0.015)');
    sunWash.addColorStop(1, 'rgba(74, 88, 74, 0.035)');
    ctx.fillStyle = sunWash;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    const sunGlow = ctx.createRadialGradient(0, 0, 0, 0, 0, 2700);
    sunGlow.addColorStop(0, 'rgba(255, 226, 170, 0.05)');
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
    ctx.fillStyle = '#23281e';
    ctx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.translate(width * 0.5, height * 0.5);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    const viewHalfW = (width * 0.5) / cam.zoom + 180;
    const viewHalfH = (height * 0.5) / cam.zoom + 180;
    const inView = (x: number, y: number, pad = 120) =>
      Math.abs(x - cam.x) <= viewHalfW + pad && Math.abs(y - cam.y) <= viewHalfH + pad;
    // Round I: dusk/night factor for headlights (0 day .. 1 full night)
    const tod = engine.timeOfDay;
    const nightFactor =
      tod >= 18.2 ? Math.min(1, (tod - 18.2) / 1.6) : tod <= 6.4 ? Math.min(1, (6.4 - tod) / 1.6) : 0;
    const vehicleEnv = { wet: engine.groundWetness, rain: engine.rainIntensity, night: nightFactor };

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

    // 2c. Item 6: terreno tático nomeado — anel discreto + nome quando a
    // câmera está afastada o bastante para planejar rota (some no zoom de
    // combate para não poluir). É conhecimento de mapa, não intel: fica
    // sob a névoa como o resto do chão.
    if (cam.zoom < 0.85) {
      ctx.save();
      ctx.textAlign = 'center';
      for (const z of TACTICAL_ZONES) {
        if (!inView(z.x, z.y, z.radius)) continue;
        ctx.strokeStyle = 'rgba(232, 222, 190, 0.20)';
        ctx.lineWidth = 1.6 / Math.max(0.3, cam.zoom);
        ctx.setLineDash([10, 9]);
        ctx.beginPath();
        ctx.arc(z.x, z.y, z.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        const fs = Math.max(15, 17 / Math.max(0.35, cam.zoom));
        ctx.font = `600 ${fs}px system-ui, sans-serif`;
        ctx.fillStyle = 'rgba(20, 24, 16, 0.55)';
        ctx.fillText(z.name, z.x + 1.5, z.y - z.radius - 8 + 1.5);
        ctx.fillStyle = 'rgba(240, 234, 210, 0.82)';
        ctx.fillText(z.name, z.x, z.y - z.radius - 8);
      }
      ctx.restore();
    }

    // 3. Persistent Shell Craters (cached irregular sprites, no circles)
    for (const cr of engine.craters) {
      if (!inView(cr.x, cr.y, 60)) continue;
      const sprite = this.getCraterSprite(cr.radius, cr.x, cr.y);
      // No per-crater rotation: the sprite's lit NW rim / shadowed SE lip
      // must agree with the map sun, not spin with the crater.
      ctx.drawImage(sprite, cr.x - sprite.width * 0.5, cr.y - sprite.height * 0.5);
      // Deep bowl shadow (depth reads from above) + mud/water pooled by
      // the crater's own mud level, not just global wetness.
      if (cr.depth > 0.45) {
        ctx.fillStyle = `rgba(12, 8, 5, ${(cr.depth - 0.45) * 0.5})`;
        ctx.beginPath();
        ctx.ellipse(cr.x, cr.y + cr.radius * 0.1, cr.radius * 0.52, cr.radius * 0.34, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (cr.mud > 0.18) {
        const w = cr.mud;
        ctx.fillStyle = `rgba(56, 44, 30, ${0.3 + 0.4 * w})`;
        ctx.beginPath();
        ctx.ellipse(cr.x, cr.y + cr.radius * 0.14, cr.radius * (0.4 + 0.38 * w), cr.radius * (0.24 + 0.24 * w), 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (engine.groundWetness > 0.35 && cr.mud > 0.3) {
        const w = Math.min(engine.groundWetness, cr.mud + 0.25);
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

    // 4d. Rodada 2: supply routes on the road network. The player's FOB
    // line is always drawn (dashed olive, amber held, red cut) with an X
    // where the interdicting force sits; a loaded player farm convoy shows
    // its road too. Enemy routes only where the truck itself is visible.
    {
      const drawRoute = (
        route: Array<{ x: number; y: number }>,
        state: 'open' | 'held' | 'cut',
        blockX: number | null,
        blockY: number | null
      ) => {
        if (route.length < 2) return;
        ctx.save();
        ctx.strokeStyle =
          state === 'cut' ? 'rgba(224,90,72,0.85)' : state === 'held' ? 'rgba(229,193,88,0.8)' : 'rgba(168,184,120,0.5)';
        ctx.lineWidth = state === 'open' ? 2 : 2.6;
        ctx.setLineDash([9, 7]);
        ctx.lineDashOffset = -(engine.time * 22) % 16;
        ctx.beginPath();
        ctx.moveTo(route[0].x, route[0].y);
        for (const pt of route.slice(1)) ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (blockX !== null && blockY !== null && state !== 'open') {
          const pulse = 11 + Math.sin(engine.time * 5) * 2.5;
          ctx.strokeStyle = 'rgba(240,110,90,0.95)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(blockX - pulse, blockY - pulse);
          ctx.lineTo(blockX + pulse, blockY + pulse);
          ctx.moveTo(blockX + pulse, blockY - pulse);
          ctx.lineTo(blockX - pulse, blockY + pulse);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(blockX, blockY, pulse + 7, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(240,110,90,0.45)';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.restore();
      };
      for (const b of engine.buildings) {
        if (b.kind !== 'base_avancada' || !b.fobSupply || b.progress < 100) continue;
        const fs = b.fobSupply;
        const mine = b.team === 'player';
        if (!mine && !(fs.truckState !== 'destroyed' && engine.isVisibleTo('player', fs.truckX, fs.truckY))) continue;
        drawRoute(
          fs.route,
          fs.supplyCut ? 'cut' : fs.held ? 'held' : 'open',
          mine || (fs.blockX !== null && engine.isVisibleTo('player', fs.blockX, fs.blockY ?? b.y)) ? fs.blockX : null,
          fs.blockY
        );
      }
      for (const farm of engine.farms) {
        const t = farm.truck;
        if (farm.ownerTeam !== 'player' || t.state !== 'to_base' || t.cargo <= 0) continue;
        drawRoute(t.route, t.held ? 'held' : t.underAttackTimer > 0 ? 'cut' : 'open', t.blockX, t.blockY);
      }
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

        this.drawHarvester(ctx, farm.harvester.x, farm.harvester.y, farm.harvester.angle, engine.time, engine.groundWetness, farm.ownerTeam === 'neutral' ? 'parada' : farm.harvester.storedFood >= 72 ? 'descarregando' : 'colhendo');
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
          farm.truck.maxHp,
          {
            moving: farm.truck.state === 'to_base' || farm.truck.state === 'to_farm',
            wet: engine.groundWetness,
            night: nightFactor,
            time: engine.time,
            ownerColor: farm.ownerTeam === 'player' ? '#4a729c' : farm.ownerTeam === 'enemy' ? '#9c3e3a' : '#a87028',
            alert: farm.truck.underAttackTimer > 0 ? 'attack' : farm.truck.held ? 'held' : null,
          }
        );
      }
    }

    // 5b. Drawn Trench Lines (underneath buildings & units)
    this.drawTrenchSegments(ctx, engine, inView);
    // 5b2. Barbed-wire belts + selected squad's protected network route
    this.drawWireSegments(ctx, engine, inView);
    this.drawTrenchPaths(ctx, engine);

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
          fs.truckMaxHp,
          {
            moving: fs.truckState === 'to_fob' || fs.truckState === 'to_city',
            wet: engine.groundWetness,
            night: nightFactor,
            time: engine.time,
            ownerColor: b.team === 'player' ? '#4a729c' : '#9c3e3a',
            alert: fs.underAttackTimer > 0 ? 'attack' : fs.held ? 'held' : null,
            fuelRatio: fs.cargo > 0 ? fs.cargoFuel / fs.cargo : 0,
          }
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
      } else if (p.kind === 'bush') {
        const bushSprite = getPropSprite(p.id % 3 === 0 ? 'capim' : 'arbusto');
        if (bushSprite) drawSpriteFrame(ctx, bushSprite, p.x, p.y + 8, { width: 54 * p.scale });
        else this.drawBush(ctx, p.x, p.y, p.scale, p.color, p.rotation, engine.time, engine.rainIntensity);
      } else if (p.kind === 'rock') {
        const rockSprite = getPropSprite(p.scale > 1.15 ? 'pedra' : 'pedras');
        if (rockSprite) drawSpriteFrame(ctx, rockSprite, p.x, p.y + 8, { width: 58 * p.scale });
        else this.drawRock(ctx, p.x, p.y, p.scale, p.color, p.rotation);
      } else if (p.kind === 'fence') {
        const fenceSprite = getPropSprite('cerca');
        if (fenceSprite && !this.houseFenceIds.has(p.id)) {
          drawSpriteFrame(ctx, fenceSprite, p.x, p.y + 10, { width: 76 * p.scale });
        } else if (!this.houseFenceIds.has(p.id)) this.drawFence(ctx, p.x, p.y, p.rotation, p.scale);
      }
    }

    // Pontes do Flow sobre o deck procedural (destruida guardada:
    // ponte ainda nao tem HP proprio).
    for (const b of BRIDGES) {
      const bx = getRiverCenterX(b.y);
      if (!inView(bx, b.y, 220)) continue;
      const bridgeSprite = getPropSprite('ponte');
      if (bridgeSprite) drawSpriteFrame(ctx, bridgeSprite, bx, b.y + b.height * 0.42, { width: b.width * 1.12 });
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
      this.drawMilitaryBuilding(ctx, b, engine.time, b.team === 'player' ? engine.config.playerFaction : engine.config.enemyFaction, engine);
      if (b.progress >= 100 && b.hp < b.maxHp * 0.68 && b.kind !== 'trincheira') {
        ctx.save();
        ctx.translate(b.x, b.y - b.height * 0.22);
        this.drawDamageSmokeFire(
          ctx,
          engine.time,
          b.id * 197 + 13,
          (0.68 - b.hp / b.maxHp) / 0.68,
          Math.max(1, b.width / 90),
          this.currentZoom >= 0.42
        );
        ctx.restore();
      }
    }

    // 9. Civilians (patrolling, working, fleeing)
    for (const c of engine.civilians) {
      if (!inView(c.x, c.y, 30)) continue;
      if (!engine.isVisibleTo('player', c.x, c.y)) continue;
      this.drawCivilian(ctx, c, engine.time);
    }

    // 9b. Item 6: vida ambiente — tráfego civil na via, animais pastando.
    for (const car of engine.ambient.cars) {
      if (!inView(car.x, car.y, 70)) continue;
      if (!engine.isVisibleTo('player', car.x, car.y)) continue;
      this.drawAmbientCar(ctx, car, nightFactor);
    }
    for (const a of engine.ambient.animals) {
      if (!inView(a.x, a.y, 50)) continue;
      if (!engine.isVisibleTo('player', a.x, a.y)) continue;
      this.drawAmbientAnimal(ctx, a);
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

    // 11. Vehicle wrecks (burnt hulls left on the field), then live vehicles
    for (const wreck of engine.vehicleWrecks) {
      if (!inView(wreck.x, wreck.y, 90)) continue;
      if (wreck.team !== 'player' && !engine.isVisibleTo('player', wreck.x, wreck.y)) continue;
      this.drawVehicleWreck(ctx, wreck, engine.time);
    }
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

      this.drawVehicle(ctx, v, engine.time, vehicleEnv);
    }

    // 11.5 Inspected entity ring (item 1 click-to-inspect)
    if (engine.inspected) {
      const t = engine.inspected;
      let ix: number | null = null;
      let iy = 0;
      let ir = 22;
      if (t.kind === 'soldier') {
        const sol = engine.squads.find((sq) => sq.id === t.squadId)?.soldiers.find((x) => x.id === t.id);
        if (sol && sol.state !== 'dead') { ix = sol.x; iy = sol.y; ir = 17; }
      } else if (t.kind === 'vehicle') {
        const v = engine.vehicles.find((x) => x.id === t.id);
        if (v) { ix = v.x; iy = v.y; ir = 36; }
      } else if (t.kind === 'building') {
        const b = engine.buildings.find((x) => x.id === t.id);
        if (b) { ix = b.x; iy = b.y; ir = Math.max(b.width, b.height) * 0.62; }
      } else {
        const ub = engine.urbanBuildings.find((x) => x.id === t.id);
        if (ub) { ix = ub.x; iy = ub.y; ir = Math.max(ub.width, ub.height) * 0.62; }
      }
      if (ix !== null) {
        ctx.save();
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.95)';
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 5]);
        ctx.lineDashOffset = -engine.time * 22;
        ctx.beginPath();
        ctx.arc(ix, iy, ir + Math.sin(engine.time * 4) * 1.6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 12. Trees & Palms
    for (const p of engine.props) {
      if (p.kind !== 'tree' && p.kind !== 'palm') continue;
      if (!inView(p.x, p.y, 70)) continue;
      const sway = Math.sin(engine.time * 1.15 + p.x * 0.013 + p.y * 0.017) * (1.1 + engine.rainIntensity * 2.2);
      const treeSprite = p.kind === 'tree' ? getPropSprite(p.id % 3 === 0 ? 'pinheiro' : 'arvore') : null;
      if (treeSprite) {
        drawSpriteFrame(ctx, treeSprite, p.x + sway, p.y + 10, { height: 104 * p.scale });
      } else {
        this.drawTree(ctx, p.x + sway, p.y + sway * 0.35, p.kind, p.scale, p.color, p.rotation);
      }
    }

    // 13. Smokes, Projectiles & Particles (Round I layered effects)
    for (const pr of engine.projectiles) {
      if (!inView(pr.x, pr.y, 50)) continue;
      this.drawProjectile(ctx, pr, engine.time, engine.rainIntensity);
    }

    this.drawSmokesAndParticles(ctx, engine, inView);

    // 14. FPV Drones & Aircraft
    for (const drone of engine.fpvDrones) {
      if (!inView(drone.x, drone.y, 70)) continue;
      const visible = drone.team === 'player' || engine.isVisibleTo('player', drone.x, drone.y);
      if (!visible) continue;
      this.drawFpvDrone(ctx, drone, engine.time);
    }

    for (const air of engine.aircraft) {
      if (!inView(air.x, air.y, 220)) continue;
      this.drawAircraft(ctx, air, engine.time);
    }

    // 14b. Item 6: aves — sombra no chão + corpo; bando que levanta é
    // sinal de tiroteio para quem está olhando o setor.
    for (const b of engine.ambient.birds) {
      if (!inView(b.x, b.y, 60)) continue;
      this.drawAmbientBird(ctx, b, engine.time);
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

    // 19. Light world-edge vignette (screen space, before HUD)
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
    // Item 6: car was 28x16, smaller than a soldier (~50 tall). Now ~44x22
    // so it reads as a car next to infantry; the wreck shares this scale.
    ctx.scale(1.58, 1.38);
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

  // Round I: harvester + supply truck polished to the vehicle standard —
  // bigger, animated wheels/reel, cargo that reads, dust/chaff and mud by
  // soil wetness, headlights at night, damage smoke when shot up.
  private drawHarvester(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    time: number,
    wet: number,
    state: 'parada' | 'colhendo' | 'descarregando' | 'destruida' = 'colhendo'
  ) {
    const harvesterSprite = getHarvesterSprite(state, angle);
    if (harvesterSprite) {
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = 'rgba(10, 11, 8, 0.3)';
      ctx.beginPath();
      ctx.ellipse(6, 16, 46, 15, 0, 0, Math.PI * 2);
      ctx.fill();
      drawSpriteFrame(ctx, harvesterSprite, 0, 18, { width: 104 });
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    this.castShadowRect(ctx, -24, -16, 54, 34, 13, angle, 0.44);
    // Chaff/dust plume behind the header, darker when the soil is soaked
    for (let i = 0; i < 4; i++) {
      const phase = (time * 1.7 + i * 0.25) % 1;
      ctx.fillStyle = wet > 0.3 ? `rgba(86, 70, 46, ${(1 - phase) * 0.34})` : `rgba(178, 152, 96, ${(1 - phase) * 0.3})`;
      ctx.beginPath();
      ctx.arc(-26 - phase * 24, (i - 1.5) * 7 + Math.sin(time * 6 + i) * 2, 3.6 + phase * 6.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // Wheels: big driven fronts, small steered rears, tread marks scrolling
    const wheel = (wx: number, wy: number, r: number, steer: number) => {
      ctx.save();
      ctx.translate(wx, wy);
      ctx.rotate(steer);
      ctx.fillStyle = '#171816';
      ctx.strokeStyle = '#0b0c0b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(-r, -3.4, r * 2, 6.8, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#35372f';
      const off = (time * 26) % 4.4;
      for (let tx = -r - 4.4 + off; tx < r; tx += 4.4) ctx.fillRect(tx, -3.4, 2, 6.8);
      ctx.fillStyle = '#7a6a34';
      ctx.beginPath();
      ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    wheel(12, -16.5, 8.4, 0);
    wheel(12, 16.5, 8.4, 0);
    wheel(-17, -14.5, 5.6, Math.sin(time * 0.7) * 0.14);
    wheel(-17, 14.5, 5.6, Math.sin(time * 0.7) * 0.14);

    // Header platform + cutter teeth + spinning reel
    ctx.fillStyle = '#8a5426';
    ctx.strokeStyle = '#17130e';
    ctx.lineWidth = 1.2;
    ctx.fillRect(22, -21, 9, 42);
    ctx.strokeRect(22, -21, 9, 42);
    ctx.fillStyle = '#c8c2ae';
    for (let ty = -20; ty <= 20; ty += 3.4) {
      ctx.beginPath();
      ctx.moveTo(31, ty);
      ctx.lineTo(35, ty + 1.7);
      ctx.lineTo(31, ty + 3.4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = '#d8b25e';
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 3; i++) {
      const off = ((time * 30 + i * 14) % 42) - 21;
      ctx.beginPath();
      ctx.moveTo(24.5, off);
      ctx.lineTo(29.5, off + 4);
      ctx.stroke();
    }
    ctx.fillStyle = '#6e451f';
    ctx.fillRect(17, -15, 6, 30);

    // Body: grain tank, side panels, ladder, unloading auger folded along top
    ctx.fillStyle = '#3d5c2e';
    ctx.strokeStyle = '#12160f';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(-24, -13);
    ctx.lineTo(14, -13);
    ctx.lineTo(19, -9);
    ctx.lineTo(19, 9);
    ctx.lineTo(14, 13);
    ctx.lineTo(-24, 13);
    ctx.lineTo(-26, 9);
    ctx.lineTo(-26, -9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(238, 222, 182, 0.18)';
    ctx.fillRect(-24, -13, 40, 3);
    ctx.fillStyle = 'rgba(12, 13, 10, 0.3)';
    ctx.fillRect(-24, 9.6, 40, 3.4);
    ctx.fillStyle = '#2e4823';
    ctx.fillRect(-22, -9.5, 24, 19);
    ctx.strokeStyle = 'rgba(14, 16, 12, 0.55)';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(-22, -9.5, 24, 19);
    ctx.beginPath();
    ctx.moveTo(-10, -9.5);
    ctx.lineTo(-10, 9.5);
    ctx.stroke();
    // Golden grain heaped in the tank
    ctx.fillStyle = '#c49a3e';
    this.blobPath(ctx, -11, 0, 9.5, 6.4, 417, 0.4);
    ctx.fill();
    ctx.fillStyle = '#dcb45e';
    this.blobPath(ctx, -13, -1.6, 5.6, 3.4, 419, 0.4);
    ctx.fill();
    // Cab with glass all round + mirrors + beacon
    ctx.fillStyle = '#466636';
    ctx.fillRect(4, -10, 13, 20);
    ctx.strokeStyle = '#12160f';
    ctx.strokeRect(4, -10, 13, 20);
    ctx.fillStyle = '#24313a';
    ctx.fillRect(11, -8.4, 5.4, 16.8);
    ctx.fillRect(5.4, -8.4, 4.6, 4.4);
    ctx.fillRect(5.4, 4, 4.6, 4.4);
    ctx.fillStyle = 'rgba(190, 220, 232, 0.4)';
    ctx.fillRect(12, -8.4, 1.7, 16.8);
    ctx.fillStyle = '#1d1f1b';
    ctx.fillRect(15, -13.4, 3.4, 2.2);
    ctx.fillRect(15, 11.2, 3.4, 2.2);
    if (Math.sin(time * 8) > 0.2) {
      ctx.fillStyle = 'rgba(245, 158, 11, 0.95)';
      ctx.beginPath();
      ctx.arc(6.5, 0, 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    // Auger tube along the flank + exhaust stack with diesel puffs
    ctx.strokeStyle = '#7a5c28';
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-20, 11.4);
    ctx.lineTo(8, 11.4);
    ctx.stroke();
    ctx.fillStyle = '#26281f';
    ctx.fillRect(-24, -11, 3.6, 3.6);
    for (let i = 0; i < 2; i++) {
      const phase = (time * 2.1 + i * 0.5) % 1;
      ctx.fillStyle = `rgba(72, 70, 66, ${(1 - phase) * 0.32})`;
      ctx.beginPath();
      ctx.arc(-24 - phase * 9, -9.4 - phase * 5, 1.8 + phase * 3, 0, Math.PI * 2);
      ctx.fill();
    }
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
    maxHp: number,
    env: { moving: boolean; wet: number; night: number; time: number; ownerColor: string; alert?: 'attack' | 'held' | null; fuelRatio?: number }
  ) {
    const detail = this.currentZoom >= 0.42;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(1.24, 1.24); // item 6: ~58 long, above car/infantry scale
    this.castShadowRect(ctx, -23, -12, 47, 24, 12, angle, 0.45);
    // Dust / mud behind the wheels by soil wetness
    if (env.moving) {
      const wet = env.wet > 0.3;
      for (let i = 0; i < 4; i++) {
        const phase = (env.time * 2.2 + i * 0.25 + x * 0.01) % 1;
        const side = i % 2 === 0 ? -1 : 1;
        if (wet) {
          ctx.fillStyle = `rgba(58, 42, 26, ${(1 - phase) * 0.7})`;
          ctx.beginPath();
          ctx.ellipse(-22 - phase * 17, side * (10 + phase * 6), 2.4 - phase * 0.8, 1.6, 0.5, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(140, 118, 86, ${(1 - phase) * 0.27})`;
          ctx.beginPath();
          ctx.arc(-22 - phase * 24, side * 8.5, 3 + phase * 5.6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    // Headlight beams at night
    if (env.night > 0.05) {
      for (const side of [-1, 1]) {
        const ly = side * 8;
        const grad = ctx.createLinearGradient(23, ly, 23 + 58, ly);
        grad.addColorStop(0, `rgba(255, 232, 160, ${0.28 * env.night})`);
        grad.addColorStop(1, 'rgba(255, 232, 160, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(22, ly - 1.8);
        ctx.lineTo(81, ly - 12);
        ctx.lineTo(81, ly + 12);
        ctx.lineTo(22, ly + 1.8);
        ctx.closePath();
        ctx.fill();
      }
    }
    // Wheels with scrolling treads (front pair steers a touch in turns)
    const wheel = (wx: number, wy: number) => {
      ctx.fillStyle = '#161716';
      ctx.strokeStyle = '#0a0b0a';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(wx - 6.4, wy - 3.1, 12.8, 6.2, 2.6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#33352f';
      const off = env.moving ? (env.time * 34) % 4.2 : 0;
      for (let tx = wx - 6.4 - 4.2 + off; tx < wx + 6.4; tx += 4.2) ctx.fillRect(tx, wy - 3.1, 1.9, 6.2);
      ctx.fillStyle = '#55584c';
      ctx.beginPath();
      ctx.arc(wx, wy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    };
    wheel(-15, -11.6);
    wheel(-15, 11.6);
    wheel(-6, -11.6);
    wheel(-6, 11.6);
    wheel(15, -11.6);
    wheel(15, 11.6);

    // Cargo bed: plank walls, crates and sacks stacked by load level
    ctx.fillStyle = '#4e4a41';
    ctx.strokeStyle = '#141613';
    ctx.lineWidth = 1.2;
    ctx.fillRect(-23, -11, 29, 22);
    ctx.strokeRect(-23, -11, 29, 22);
    ctx.fillStyle = '#3a372f';
    ctx.fillRect(-21.4, -9.4, 25.8, 18.8);
    const fillRatio = Math.max(0, Math.min(1, cargo / Math.max(1, maxCargo)));
    if (fillRatio > 0.04) {
      const cols = Math.max(1, Math.round(fillRatio * 4));
      for (let c = 0; c < cols; c++) {
        for (let rI = 0; rI < 2; rI++) {
          const cx = -20 + c * 6.6;
          const cy = -8.6 + rI * 9.2;
          ctx.fillStyle = (c + rI) % 2 === 0 ? '#8a6f3c' : '#75643e';
          ctx.fillRect(cx, cy, 6, 8.4);
          ctx.strokeStyle = 'rgba(20, 17, 12, 0.6)';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(cx, cy, 6, 8.4);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + 6, cy + 8.4);
          ctx.moveTo(cx + 6, cy);
          ctx.lineTo(cx, cy + 8.4);
          ctx.stroke();
        }
      }
      // Tarp strap over the load
      ctx.fillStyle = 'rgba(62, 68, 50, 0.85)';
      ctx.fillRect(-21.4, -2.2, 25.8 * fillRatio, 4.4);
      // Fuel drums read differently from ammo crates (Rodada 2 cargo split)
      const drums = Math.round((env.fuelRatio ?? 0) * 4);
      for (let dI = 0; dI < drums; dI++) {
        const ddx = -17.5 + dI * 6.6;
        const ddy = dI % 2 === 0 ? -4.6 : 4.6;
        ctx.fillStyle = '#3f5a66';
        ctx.strokeStyle = 'rgba(10,14,16,0.75)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(ddx, ddy, 3.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#7fa3b0';
        ctx.beginPath();
        ctx.arc(ddx - 0.8, ddy - 0.8, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Owner stripe along the bed + tailgate lights
    ctx.fillStyle = env.ownerColor;
    ctx.fillRect(-23, -11, 29, 2.6);
    ctx.fillStyle = '#8c2f28';
    ctx.fillRect(-23.6, -9, 1.8, 3.4);
    ctx.fillRect(-23.6, 5.6, 1.8, 3.4);

    // Cab: hood, windshield, roof, mirrors, grille, bumper
    ctx.fillStyle = '#4c573f';
    ctx.strokeStyle = '#141613';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(6, -10);
    ctx.lineTo(19, -10);
    ctx.lineTo(23.5, -6.4);
    ctx.lineTo(23.5, 6.4);
    ctx.lineTo(19, 10);
    ctx.lineTo(6, 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(238, 222, 182, 0.18)';
    ctx.fillRect(6, -10, 15, 2.6);
    ctx.fillStyle = 'rgba(12, 13, 10, 0.28)';
    ctx.fillRect(6, 7.4, 15, 2.6);
    ctx.fillStyle = '#27323b';
    ctx.fillRect(13.4, -8.2, 4.8, 16.4);
    ctx.fillStyle = 'rgba(190, 220, 232, 0.38)';
    ctx.fillRect(14.4, -8.2, 1.5, 16.4);
    ctx.fillStyle = '#222a30';
    ctx.fillRect(7.4, -8.2, 4.4, 3.6);
    ctx.fillRect(7.4, 4.6, 4.4, 3.6);
    ctx.fillStyle = '#39412f';
    ctx.fillRect(18.6, -6.8, 4.2, 13.6);
    ctx.strokeStyle = 'rgba(14, 15, 12, 0.5)';
    ctx.lineWidth = 0.8;
    for (let ly = -5; ly <= 5; ly += 2.6) {
      ctx.beginPath();
      ctx.moveTo(19, ly);
      ctx.lineTo(22.4, ly);
      ctx.stroke();
    }
    ctx.fillStyle = '#e8dfae';
    ctx.fillRect(22.4, -8.8, 1.8, 3.2);
    ctx.fillRect(22.4, 5.6, 1.8, 3.2);
    ctx.fillStyle = '#24261f';
    ctx.fillRect(23.2, -7, 2, 14);
    ctx.fillRect(12, -12.6, 3.2, 2);
    ctx.fillRect(12, 10.6, 3.2, 2);
    // Exhaust stack behind the cab
    ctx.fillStyle = '#26281f';
    ctx.fillRect(4.6, 9.2, 2.6, 2.6);
    ctx.restore();

    const hpRatio = hp / Math.max(1, maxHp);
    if (hpRatio < 0.62) {
      ctx.save();
      ctx.translate(x, y - 4);
      this.drawDamageSmokeFire(ctx, env.time, Math.floor(x * 0.7 + y * 1.3), (0.62 - hpRatio) / 0.62, 0.9, detail);
      ctx.restore();
    }
    if (hp < maxHp) this.drawMiniBar(ctx, x, y - 24, 36, hpRatio, '#d4af45');
    if (env.alert) {
      const bob = Math.sin(env.time * 6) * 2;
      const ay = y - 44 + bob;
      ctx.save();
      ctx.fillStyle = env.alert === 'attack' ? 'rgba(160,42,32,0.95)' : 'rgba(150,110,20,0.95)';
      ctx.strokeStyle = 'rgba(255,240,210,0.9)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, ay - 9);
      ctx.lineTo(x + 9, ay + 7);
      ctx.lineTo(x - 9, ay + 7);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff4dc';
      ctx.font = 'bold 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('!', x, ay + 2.5);
      ctx.restore();
    }
  }


  // --- Round D: consistent high-camera perspective for urban buildings ---
  // Sun from the NW: the roof sits on the NW of the footprint, the south and
  // east facades show as shaded bands (east darker), shadow falls to the SE.
  // Footprint and garrison rules are untouched; only the painting changed.
  private urbanFacade(ub: UrbanBuilding): { facadeH: number; eastW: number } {
    // Altura comprimida da escala semirrealista (scale.ts): fachada legível
    // sem esconder a tropa atrás do prédio.
    return BUILDING_FACADE[ub.kind] ?? BUILDING_FACADE_DEFAULT;
  }

  /** Window/door openings in building-local coords, shared by the static
   *  painter and the dynamic garrison figures so they always line up. */
  private urbanOpenings(ub: UrbanBuilding): Array<{ x: number; y: number; side: 'south' | 'east' | 'door' }> {
    const hw = ub.width * 0.5;
    const hh = ub.height * 0.5;
    const { facadeH, eastW } = this.urbanFacade(ub);
    const out: Array<{ x: number; y: number; side: 'south' | 'east' | 'door' }> = [];
    const cols = Math.max(2, Math.floor((ub.width - eastW) / 27));
    for (let i = 0; i < cols; i++) {
      const x = -hw + ((i + 0.5) * (ub.width - eastW)) / cols;
      if (Math.abs(x) < 9) continue; // centre bay is the door
      out.push({ x, y: hh - facadeH * 0.42, side: 'south' });
    }
    const eastRows = Math.max(1, Math.floor((ub.height - facadeH) / 30));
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
        return 98;
      case 'igreja':
        return 82;
      case 'mercado':
      case 'escola':
        return 68;
      case 'posto_saude':
        return 62;
      case 'praca':
        return 5;
      default:
        return 58;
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
    const roofAlpha = selected ? 0.16 : garrisonSquad?.team === 'player' ? 0.34 : occupiedVisible ? 0.55 : 1; // rodada Q: telhado some ao guarnecer, interior legível

    // Item 1 (visual): havendo sprite isométrico, ele substitui o corpo
    // procedural — nada de versão vista de cima por baixo. Guarnecido
    // (roofAlpha < 1) segue procedural, que tem interior e soldado na
    // abertura; praça/apartamento sem folha também.
    const buildingSprite =
      roofAlpha === 1 && ub.kind !== 'praca' && ub.kind !== 'apartamento'
        ? (() => {
            const hpRatioB = ub.hp / Math.max(1, ub.maxHp);
            return ub.kind === 'casa' && ub.id % 2 === 0
              ? getStoredBuildingSprite('casa-fazenda', hpRatioB)
              : ub.kind === 'casa' && ub.damageState !== 'inteiro'
              ? getHouseDamageSprite(
                  ub.damageState === 'ruina' ? 'ruina' : hpRatioB < 0.35 ? 'fogo' : 'danificado'
                )
              : ub.damageState === 'inteiro'
              ? getBuildingSprite('predios', ub.kind)
              : null;
          })()
        : null;
    if (buildingSprite) {
      drawSpriteFrame(ctx, buildingSprite, ub.x, ub.y + hh + 8, {
        height: ub.height * 1.62,
      });
    } else {
      const sprite = this.getUrbanSprite(ub, roofAlpha);
      ctx.drawImage(sprite, ub.x - hw - 10, ub.y - hh - 20);
    }

    ctx.save();
    ctx.translate(ub.x, ub.y);

    if (selected) this.drawSelectionBrackets(ctx, ub.width + 10, ub.height + 10);

    // Door stands open while a squad files in or out through it.
    const transitioning = engine.squads.some(
      (s) =>
        (s.targetBuildingId === ub.id && s.garrisonTransition === 'entering') ||
        (s.garrisonId === ub.id && s.garrisonTransition === 'exiting')
    );
    if (!buildingSprite && transitioning && ub.kind !== 'praca' && ub.damageState !== 'ruina') {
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
            // Rodada Q: quem não está na janela aparece dentro do cômodo,
            // torso + capacete + arma na direção da mira.
            const ix = sol.x - ub.x;
            const iy = sol.y - ub.y;
            ctx.fillStyle = 'rgba(10,8,6,0.4)';
            ctx.beginPath(); ctx.ellipse(ix + 2, iy + 6, 6, 2.6, 0, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = sol.role === 'medico' ? '#c9cfc9' : uniform;
            ctx.beginPath(); ctx.roundRect(ix - 4.6, iy - 1, 9.2, 8.4, 2.2); ctx.fill();
            ctx.strokeStyle = '#101208'; ctx.lineWidth = 0.8; ctx.stroke();
            ctx.fillStyle = 'rgba(20,24,16,0.75)';
            ctx.fillRect(ix - 2.2, iy + 0.6, 4.4, 5);
            ctx.fillStyle = sol.skinTone || '#8b6a4e';
            ctx.beginPath(); ctx.arc(ix, iy - 3.4, 3.2, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = helmet;
            ctx.beginPath(); ctx.arc(ix, iy - 4.2, 4.3, Math.PI * 0.94, Math.PI * 2.06); ctx.closePath(); ctx.fill();
            ctx.strokeStyle = '#22241e'; ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(ix + Math.cos(sol.angle) * 3, iy + 2 + Math.sin(sol.angle) * 2);
            ctx.lineTo(ix + Math.cos(sol.angle) * 11, iy + 2 + Math.sin(sol.angle) * 7);
            ctx.stroke();
          }
          return;
        }
        // Round H: torso + vest + helmet filling the opening, weapon by role
        // (same silhouettes as the field soldiers, cropped by the window)
        ctx.fillStyle = '#101208';
        ctx.beginPath();
        ctx.roundRect(op.x - 5.6, op.y - 1.4, 11.2, 9, 2.4);
        ctx.fill();
        ctx.fillStyle = sol.role === 'medico' ? '#c9cfc9' : uniform;
        ctx.beginPath();
        ctx.roundRect(op.x - 4.9, op.y - 0.9, 9.8, 8.2, 2);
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
        ctx.arc(op.x + 0.4, op.y - 4.0, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = helmet;
        ctx.strokeStyle = '#101208';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(op.x, op.y - 4.9, 4.7, Math.PI * 0.94, Math.PI * 2.06);
        ctx.lineTo(op.x + 4.5, op.y - 4.1);
        ctx.lineTo(op.x - 4.5, op.y - 4.1);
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
        }, garrisonSquad.faction) * 0.92;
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

    // Round I: damaged buildings smoke (and burn when nearly ruined);
    // ruins keep smouldering. Shared helper, deterministic phases.
    if (ub.damageState !== 'inteiro' && ub.kind !== 'praca') {
      const hpRatio = ub.hp / Math.max(1, ub.maxHp);
      const intensity =
        ub.damageState === 'ruina' ? 0.24 : Math.min(1, 0.45 + (0.55 - hpRatio) * 1.1);
      ctx.save();
      ctx.translate(-6, -10);
      this.drawDamageSmokeFire(
        ctx,
        engine.time,
        ub.id * 211 + 17,
        intensity,
        Math.max(1.1, ub.width / 74),
        this.currentZoom >= 0.42
      );
      ctx.restore();
    }

    // Rodada R: poeira flutuando no feixe de luz do interior guarnecido e
    // janela acesa ao entardecer/noite (imersão sem custo de partícula).
    if (occupiedVisible && ub.damageState !== 'ruina' && ub.kind !== 'praca') {
      const { facadeH, eastW } = this.urbanFacade(ub);
      const iw2 = ub.width - eastW - 8;
      const ih2 = ub.height - facadeH - 8;
      ctx.fillStyle = 'rgba(255,236,190,0.55)';
      for (let i = 0; i < 14; i++) {
        const ph = ub.id * 7.3 + i * 1.71;
        const dx = -hw + 8 + ((Math.sin(ph) * 0.5 + 0.5) * iw2 + engine.time * (2 + (i % 3))) % Math.max(10, iw2);
        const dy = -hh + 8 + ((Math.cos(ph * 1.3) * 0.5 + 0.5) * ih2 + Math.sin(engine.time * 0.7 + ph) * 3);
        ctx.globalAlpha = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(engine.time * 1.3 + ph * 2));
        ctx.fillRect(dx, dy, 1.4, 1.4);
      }
      ctx.globalAlpha = 1;
    }
    if (!buildingSprite && (engine.timeOfDay >= 17.6 || engine.timeOfDay <= 6.2) && ub.kind !== 'praca' && ub.damageState !== 'ruina') {
      // Janela acesa: casa civil acende algumas, guarnecida acende a do posto
      const lit = occupiedVisible ? 0.85 : 0.4;
      ctx.fillStyle = `rgba(255,196,96,${lit})`;
      for (const op of this.urbanOpenings(ub)) {
        if (op.side === 'door') continue;
        if (!occupiedVisible && this.hash01(ub.id * 53 + op.x) < 0.55) continue;
        const w2 = op.side === 'east' ? 6.5 : 13;
        const h2 = op.side === 'east' ? 9.5 : 17;
        ctx.fillRect(op.x - w2 * 0.5 + 1, op.y - h2 * 0.5 + 1, w2 - 2, h2 - 2);
      }
      // Halo de luz vazando na calçada
      const grad = ctx.createRadialGradient(0, hh, 4, 0, hh, ub.width * 0.55);
      grad.addColorStop(0, 'rgba(255,190,90,0.20)');
      grad.addColorStop(1, 'rgba(255,190,90,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(-ub.width * 0.55, hh - 6, ub.width * 1.1, ub.width * 0.4);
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


  /** Interior legível do edifício guarnecido (rodada Q): piso por tipo,
   *  paredes internas com vão de porta, móvel reconhecível, feixe de luz
   *  entrando pela janela sul/leste, poeira e desgaste. Local coords:
   *  origem no centro do footprint; interior = NW (roofW x roofH). */
  private paintUrbanInterior(
    ctx: CanvasRenderingContext2D,
    ub: UrbanBuilding,
    roofW: number,
    roofH: number,
    h01: (n: number) => number,
    damaged: boolean
  ) {
    const hw = ub.width * 0.5;
    const hh = ub.height * 0.5;
    const x0 = -hw + 4;
    const y0 = -hh + 4;
    const iw = roofW - 8;
    const ih = roofH - 8;
    if (iw < 24 || ih < 18) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, iw, ih);
    ctx.clip();

    // --- Piso por tipo ---
    const floorBase =
      ub.kind === 'casa' ? '#7a5f40' : ub.kind === 'posto_saude' ? '#b9bcb4' :
      ub.kind === 'mercado' ? '#8d8a80' : ub.kind === 'igreja' ? '#6d675e' : '#6a6257';
    ctx.fillStyle = floorBase;
    ctx.fillRect(x0, y0, iw, ih);
    if (ub.kind === 'casa' || ub.kind === 'apartamento') {
      // Tábuas de madeira com variação
      for (let py = y0, i = 0; py < y0 + ih; py += 7, i++) {
        ctx.fillStyle = i % 2 ? 'rgba(255,230,190,0.07)' : 'rgba(30,20,10,0.10)';
        ctx.fillRect(x0, py, iw, 7);
        ctx.fillStyle = 'rgba(35,24,14,0.45)';
        ctx.fillRect(x0, py, iw, 0.9);
        const joint = x0 + ((i * 37 + ub.id * 13) % Math.max(20, iw - 10));
        ctx.fillRect(joint, py, 0.9, 7);
      }
    } else {
      // Ladrilho / cerâmica
      const tile = ub.kind === 'mercado' ? 13 : 11;
      for (let ty = y0, r = 0; ty < y0 + ih; ty += tile, r++) {
        for (let tx = x0, c = 0; tx < x0 + iw; tx += tile, c++) {
          if ((r + c) % 2 === 0) {
            ctx.fillStyle = ub.kind === 'posto_saude' ? 'rgba(120,150,150,0.20)' : 'rgba(255,255,255,0.06)';
            ctx.fillRect(tx, ty, tile, tile);
          }
        }
      }
      ctx.strokeStyle = 'rgba(30,28,24,0.35)';
      ctx.lineWidth = 0.8;
      for (let tx = x0; tx <= x0 + iw; tx += tile) { ctx.beginPath(); ctx.moveTo(tx, y0); ctx.lineTo(tx, y0 + ih); ctx.stroke(); }
      for (let ty = y0; ty <= y0 + ih; ty += tile) { ctx.beginPath(); ctx.moveTo(x0, ty); ctx.lineTo(x0 + iw, ty); ctx.stroke(); }
    }
    if (ub.kind === 'igreja') {
      // Carpete do corredor central até o altar
      ctx.fillStyle = '#6e2a2e';
      ctx.fillRect(x0 + iw * 0.42, y0 + ih * 0.3, iw * 0.16, ih * 0.7);
      ctx.strokeStyle = 'rgba(216,190,120,0.7)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x0 + iw * 0.42, y0 + ih * 0.3, iw * 0.16, ih * 0.7);
    }
    if (ub.kind === 'casa' || ub.kind === 'apartamento') {
      // Tapete da sala
      ctx.fillStyle = h01(310) < 0.5 ? '#5e4a5a' : '#4a5a52';
      ctx.fillRect(x0 + iw * 0.1, y0 + ih * 0.52, iw * 0.34, ih * 0.36);
      ctx.strokeStyle = 'rgba(230,220,190,0.45)';
      ctx.strokeRect(x0 + iw * 0.1 + 2, y0 + ih * 0.52 + 2, iw * 0.34 - 4, ih * 0.36 - 4);
    }

    // --- Móvel por tipo (antes das paredes, para parede cobrir encosto) ---
    const box = (x: number, y: number, w: number, h: number, fill: string, edge = 'rgba(20,16,12,0.55)') => {
      ctx.fillStyle = 'rgba(10,8,6,0.35)';
      ctx.fillRect(x + 2, y + 2.5, w, h);
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = edge;
      ctx.lineWidth = 0.9;
      ctx.strokeRect(x, y, w, h);
    };
    const bed = (x: number, y: number, w: number, h: number, blanket: string) => {
      box(x, y, w, h, '#c9c2b2');
      ctx.fillStyle = blanket;
      ctx.fillRect(x, y + h * 0.34, w, h * 0.66);
      ctx.fillStyle = '#e8e2d2';
      ctx.fillRect(x + 2, y + 2, w - 4, h * 0.24); // travesseiro
    };
    const table = (x: number, y: number, w: number, h: number) => {
      box(x, y, w, h, '#6b4e32');
      ctx.fillStyle = 'rgba(255,235,200,0.18)';
      ctx.fillRect(x + 1.5, y + 1.5, w - 3, 2.5);
    };
    if (ub.kind === 'casa' || ub.kind === 'apartamento') {
      // Sala: sofá, mesa de centro, TV na parede sul
      box(x0 + iw * 0.08, y0 + ih * 0.46, iw * 0.36, 11, h01(311) < 0.5 ? '#5a6a72' : '#72604e');
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      for (let i = 1; i < 3; i++) ctx.fillRect(x0 + iw * 0.08 + (iw * 0.36 * i) / 3, y0 + ih * 0.46 + 1, 1.2, 9);
      table(x0 + iw * 0.16, y0 + ih * 0.68, iw * 0.2, 9);
      box(x0 + iw * 0.12, y0 + ih - 7, iw * 0.28, 4.5, '#1c1e22'); // TV
      // Quarto: cama de casal + guarda-roupa
      bed(x0 + iw * 0.56, y0 + 5, iw * 0.3, ih * 0.42, h01(312) < 0.5 ? '#7a4a4a' : '#4a5e7a');
      box(x0 + iw * 0.88, y0 + 5, iw * 0.1, ih * 0.44, '#5c4630');
      // Cozinha: bancada em L, geladeira, fogão, mesa de jantar
      box(x0 + 4, y0 + 4, iw * 0.4, 9, '#9a948a');
      box(x0 + 4, y0 + 4, 9, ih * 0.3, '#9a948a');
      box(x0 + iw * 0.36, y0 + 3, 11, 11, '#c8ccc8'); // geladeira
      ctx.fillStyle = '#2a2a2a';
      for (const [bx, by] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const)
        { ctx.beginPath(); ctx.arc(x0 + 9 + bx * 5, y0 + 7 + by * 5, 1.9, 0, Math.PI * 2); ctx.fill(); }
      table(x0 + iw * 0.58, y0 + ih * 0.62, iw * 0.24, ih * 0.2);
      ctx.fillStyle = '#54402a';
      for (let i = 0; i < 4; i++)
        ctx.fillRect(x0 + iw * 0.58 + (i % 2) * iw * 0.24 - 3, y0 + ih * 0.62 + Math.floor(i / 2) * ih * 0.2 - 2, 6, 5);
      // Banheiro: vaso + box de chuveiro
      box(x0 + iw * 0.9, y0 + ih * 0.6, iw * 0.09, ih * 0.3, 'rgba(170,200,205,0.55)');
      ctx.fillStyle = '#e2e2da';
      ctx.beginPath(); ctx.ellipse(x0 + iw * 0.83, y0 + ih * 0.68, 4, 5.5, 0, 0, Math.PI * 2); ctx.fill();
    } else if (ub.kind === 'mercado') {
      // Gôndolas em fileiras com produtos coloridos + balcão/caixa
      for (let r = 0; r < 3; r++) {
        const gy = y0 + ih * (0.16 + r * 0.26);
        box(x0 + iw * 0.08, gy, iw * 0.62, 10, '#7d7a72');
        const cols = ['#b8543e', '#d4a03c', '#5e8a4a', '#4a6a9a', '#c9c2b2', '#8a4a6a'];
        for (let i = 0; i < 12; i++) {
          ctx.fillStyle = cols[(i + r * 2 + ub.id) % cols.length];
          ctx.fillRect(x0 + iw * 0.08 + 3 + i * (iw * 0.62 - 6) / 12, gy + 2, (iw * 0.62 - 6) / 12 - 1.6, 6);
        }
      }
      box(x0 + iw * 0.76, y0 + ih * 0.62, iw * 0.2, 12, '#6b4e32'); // caixa
      box(x0 + iw * 0.78, y0 + ih * 0.1, iw * 0.18, ih * 0.3, '#a8b4b8'); // geladeira expositora
      ctx.fillStyle = 'rgba(190,220,230,0.5)';
      ctx.fillRect(x0 + iw * 0.78 + 2, y0 + ih * 0.1 + 2, iw * 0.18 - 4, ih * 0.3 - 4);
    } else if (ub.kind === 'escola') {
      // Quadro-negro na parede norte + carteiras em grade
      box(x0 + iw * 0.18, y0 + 3, iw * 0.64, 7, '#2e4038');
      ctx.strokeStyle = 'rgba(240,240,230,0.5)';
      ctx.lineWidth = 0.8;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(x0 + iw * 0.22, y0 + 5 + i * 2);
        ctx.lineTo(x0 + iw * (0.5 + h01(320 + i) * 0.25), y0 + 5 + i * 2);
        ctx.stroke();
      }
      table(x0 + iw * 0.42, y0 + ih * 0.16, iw * 0.16, 8); // mesa do professor
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 4; c++) {
          const dx = x0 + iw * (0.1 + c * 0.22);
          const dy = y0 + ih * (0.34 + r * 0.22);
          box(dx, dy, 13, 8, '#8a6a44');
          ctx.fillStyle = '#54402a';
          ctx.fillRect(dx + 2, dy + 9.5, 9, 4); // cadeira
          if (h01(330 + r * 4 + c) < 0.5) { ctx.fillStyle = '#c9c2b2'; ctx.fillRect(dx + 3, dy + 2, 6, 4); }
        }
    } else if (ub.kind === 'posto_saude') {
      // Macas/leitos, armário de remédios, mesa de triagem
      for (let i = 0; i < 3; i++)
        bed(x0 + iw * (0.08 + i * 0.3), y0 + 6, iw * 0.22, ih * 0.4, '#7a9aa8');
      box(x0 + iw * 0.08, y0 + ih * 0.62, iw * 0.3, 10, '#c8ccc8');
      ctx.fillStyle = '#b01e1e';
      ctx.fillRect(x0 + iw * 0.2, y0 + ih * 0.62 + 2, 6, 2); ctx.fillRect(x0 + iw * 0.2 + 2, y0 + ih * 0.62 + 0.5, 2, 5);
      table(x0 + iw * 0.58, y0 + ih * 0.66, iw * 0.26, 10);
      box(x0 + iw * 0.88, y0 + ih * 0.55, iw * 0.1, ih * 0.36, '#9aa8a8'); // armário
    } else if (ub.kind === 'igreja') {
      // Altar ao norte + bancos em duas alas
      box(x0 + iw * 0.34, y0 + 5, iw * 0.32, 12, '#d8d2c2');
      ctx.fillStyle = '#8a6a34';
      ctx.fillRect(x0 + iw * 0.485, y0 + 7, 3, 8); ctx.fillRect(x0 + iw * 0.485 - 3, y0 + 9, 9, 2.5);
      for (let r = 0; r < 4; r++)
        for (const side of [0.08, 0.6] as const)
          box(x0 + iw * side, y0 + ih * (0.34 + r * 0.16), iw * 0.32, 7, '#5c4630');
    }

    // --- Paredes internas com vão de porta (topo claro, sombra SE) ---
    const wall = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = 'rgba(10,8,6,0.4)';
      ctx.fillRect(x + 2, y + 2.5, w, h);
      ctx.fillStyle = '#cfc6b4';
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = 'rgba(255,246,220,0.75)';
      ctx.fillRect(x, y, w, Math.min(2, h));
      if (w > h) ctx.fillRect(x, y, 2, h); else ctx.fillRect(x, y, w, 2);
      ctx.strokeStyle = 'rgba(40,34,26,0.65)';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(x, y, w, h);
    };
    if (ub.kind === 'casa' || ub.kind === 'apartamento') {
      const vx = x0 + iw * 0.52;
      wall(vx, y0, 4, ih * 0.34);
      wall(vx, y0 + ih * 0.46, 4, ih * 0.54); // vão entre 0,34 e 0,46
      wall(x0, y0 + ih * 0.42, iw * 0.34, 4);
      wall(x0 + iw * 0.44, y0 + ih * 0.42, iw * 0.08, 4);
      wall(x0 + iw * 0.78, y0 + ih * 0.54, 4, ih * 0.46);
      // Porta entreaberta no vão principal
      ctx.strokeStyle = '#4a3826';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(vx + 2, y0 + ih * 0.34);
      ctx.lineTo(vx + 2 + iw * 0.09, y0 + ih * 0.42);
      ctx.stroke();
    } else if (ub.kind === 'mercado' || ub.kind === 'escola' || ub.kind === 'posto_saude') {
      const vx = x0 + iw * 0.72;
      wall(vx, y0, 4, ih * 0.4);
      wall(vx, y0 + ih * 0.52, 4, ih * 0.48);
    }
    // Parede externa interna: sombra ao pé das paredes sul/leste
    ctx.fillStyle = 'rgba(15,12,9,0.35)';
    ctx.fillRect(x0, y0 + ih - 5, iw, 5);
    ctx.fillRect(x0 + iw - 5, y0, 5, ih);
    ctx.fillStyle = 'rgba(255,246,220,0.5)';
    ctx.fillRect(x0, y0, iw, 2.5);
    ctx.fillRect(x0, y0, 2.5, ih);

    // --- Luz entrando pelas janelas (sol NW -> feixe para SE) ---
    const openings = this.urbanOpenings(ub);
    ctx.fillStyle = 'rgba(255,226,160,0.16)';
    for (const op of openings) {
      if (op.side === 'south') {
        ctx.beginPath();
        ctx.moveTo(op.x - 6, y0 + ih);
        ctx.lineTo(op.x + 6, y0 + ih);
        ctx.lineTo(op.x + 6 + ih * 0.34, y0 + ih * 0.42);
        ctx.lineTo(op.x - 6 + ih * 0.34, y0 + ih * 0.42);
        ctx.closePath(); ctx.fill();
      } else if (op.side === 'east') {
        ctx.beginPath();
        ctx.moveTo(x0 + iw, op.y - 5);
        ctx.lineTo(x0 + iw, op.y + 5);
        ctx.lineTo(x0 + iw * 0.55, op.y + 5 + ih * 0.2);
        ctx.lineTo(x0 + iw * 0.55, op.y - 5 + ih * 0.2);
        ctx.closePath(); ctx.fill();
      }
    }
    // Poeira/desgaste: manchas, entulho se danificado
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = 'rgba(40,32,22,0.16)';
      this.blobPath(ctx, x0 + h01(340 + i) * iw, y0 + h01(350 + i) * ih, 8 + h01(360 + i) * 14, 6 + h01(370 + i) * 9, ub.id * 31 + i, 0.4);
      ctx.fill();
    }
    if (damaged) {
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = i % 2 ? '#6a6258' : '#4c463e';
        ctx.fillRect(x0 + h01(380 + i) * (iw - 10), y0 + h01(390 + i) * (ih - 8), 4 + h01(400 + i) * 7, 3 + h01(410 + i) * 5);
      }
      ctx.strokeStyle = 'rgba(25,20,15,0.55)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x0 + iw * 0.2, y0);
      ctx.lineTo(x0 + iw * 0.38, y0 + ih * 0.4);
      ctx.lineTo(x0 + iw * 0.3, y0 + ih * 0.75);
      ctx.stroke();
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
      // Coreto octogonal no canto NW + mastro com bandeira no SE
      {
        const cx = -hw * 0.52, cy = -hh * 0.52;
        ctx.fillStyle = 'rgba(10, 10, 8, 0.35)';
        ctx.beginPath(); ctx.ellipse(cx + 9, cy + 12, 17, 12, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#8a8478';
        ctx.beginPath(); ctx.arc(cx, cy, 15, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#6e685c';
        ctx.beginPath(); ctx.arc(cx, cy, 12, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#7e3b2b';
        ctx.beginPath(); ctx.arc(cx, cy - 2, 16, Math.PI, 0); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#96492f';
        ctx.beginPath();
        ctx.moveTo(cx - 16, cy - 2); ctx.lineTo(cx, cy - 19); ctx.lineTo(cx + 16, cy - 2);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#4a3826'; ctx.lineWidth = 1.6;
        for (const px of [-13, -5, 5, 13]) {
          ctx.beginPath(); ctx.moveTo(cx + px, cy - 3); ctx.lineTo(cx + px, cy + 8); ctx.stroke();
        }
        ctx.fillStyle = '#d8d2c2'; ctx.fillRect(cx - 1.5, cy - 24, 3, 6);
        const fx = hw * 0.52, fy = hh * 0.52;
        ctx.strokeStyle = 'rgba(10, 10, 8, 0.35)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx + 14, fy + 17); ctx.stroke();
        ctx.strokeStyle = '#c9c4b4'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx, fy - 30); ctx.stroke();
        ctx.fillStyle = '#2f6d34'; ctx.fillRect(fx, fy - 30, 13, 8);
        ctx.fillStyle = '#e8c832';
        ctx.beginPath();
        ctx.moveTo(fx + 6.5, fy - 29); ctx.lineTo(fx + 11, fy - 26);
        ctx.lineTo(fx + 6.5, fy - 23); ctx.lineTo(fx + 2, fy - 26);
        ctx.closePath(); ctx.fill();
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
    ctx.fillStyle = '#66675f';
    ctx.fillRect(-hw - 7, -hh - 7, ub.width + 14, ub.height + 14);
    ctx.strokeStyle = 'rgba(22, 22, 20, 0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(-hw - 7, -hh - 7, ub.width + 14, ub.height + 14);
    // Calçada com juntas e meio-fio claro no lado do sol
    ctx.strokeStyle = 'rgba(30, 30, 26, 0.35)';
    for (let jx = -hw + 14; jx < hw; jx += 16) {
      ctx.beginPath(); ctx.moveTo(jx, hh + 1); ctx.lineTo(jx, hh + 7); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(226, 214, 182, 0.35)';
    ctx.fillRect(-hw - 7, -hh - 7, ub.width + 14, 2);
    ctx.fillRect(-hw - 7, -hh - 7, 2, ub.height + 14);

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

    // Interior completo (rodada Q), revelado quando o telhado some ao
    // guarnecer: cômodos, móvel por tipo, luz de janela e desgaste.
    if (roofAlpha < 1) {
      this.paintUrbanInterior(ctx, ub, roofW, roofH, h01, damaged);
    }

    // Cornice shadow line under the eave, floor band and plinth: the
    // south/east walls read as storeys with weight, not a thin strip.
    ctx.fillStyle = 'rgba(255, 240, 210, 0.28)';
    ctx.fillRect(-hw, southY, roofW, 2);
    ctx.fillRect(eastX, -hh, 2, roofH);
    ctx.fillStyle = 'rgba(20, 17, 13, 0.3)';
    ctx.fillRect(-hw, southY + 2, roofW, 2.4);
    ctx.fillRect(eastX + 2, -hh, 2.4, roofH);
    if (facadeH >= 26) {
      ctx.fillStyle = 'rgba(255, 240, 210, 0.16)';
      ctx.fillRect(-hw, southY + facadeH * 0.52, roofW, 1.8);
      ctx.fillStyle = 'rgba(20, 17, 13, 0.22)';
      ctx.fillRect(-hw, southY + facadeH * 0.52 + 1.8, roofW, 1.8);
    }
    ctx.fillStyle = 'rgba(38, 34, 28, 0.55)';
    ctx.fillRect(-hw, hh - 5, ub.width, 5);
    ctx.fillRect(hw - 4, -hh, 4, ub.height);
    ctx.fillStyle = 'rgba(255, 240, 210, 0.2)';
    ctx.fillRect(-hw, hh - 5, ub.width, 1.6);

    // --- South facade: door, windows, shutters/AC/balconies, signs ---
    const openings = this.urbanOpenings(ub);
    const winW = ub.kind === 'apartamento' ? 14 : 13;
    const winH = ub.kind === 'apartamento' ? 19 : 17;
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
        paintWindow(op.x, op.y, 6.5, 9.5, damaged && h01(70 + op.y) < 0.55);
      }
    }
    // Placa legível + marquise: loja brasileira se reconhece da rua
    if (ub.kind === 'mercado' || ub.kind === 'escola' || ub.kind === 'posto_saude') {
      const sign = ub.kind === 'mercado' ? 'MERCADO' : ub.kind === 'escola' ? 'ESCOLA' : 'POSTO DE SAÚDE';
      ctx.fillStyle = ub.kind === 'mercado' ? '#7c2d2a' : ub.kind === 'escola' ? '#33526e' : '#e3e3dc';
      ctx.fillRect(-hw + 3, southY + 1, roofW - 6, 8);
      ctx.strokeStyle = 'rgba(20, 18, 14, 0.65)'; ctx.lineWidth = 1;
      ctx.strokeRect(-hw + 3, southY + 1, roofW - 6, 8);
      ctx.fillStyle = ub.kind === 'posto_saude' ? '#992222' : '#f0e8d4';
      ctx.font = 'bold 7px "Barlow Condensed", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(sign, -eastW * 0.5, southY + 5.2);
      if (ub.kind === 'mercado') {
        // Marquise listrada projetando sombra sobre a vitrine + caixotes
        ctx.fillStyle = 'rgba(12, 10, 8, 0.4)';
        ctx.fillRect(-hw + 5, hh - 3, roofW - 10, 4);
        for (let sx = -hw + 4, i = 0; sx < eastX - 10; sx += 8, i++) {
          ctx.fillStyle = i % 2 ? '#e6dcc2' : '#9c3a30';
          ctx.beginPath();
          ctx.moveTo(sx, southY + 10); ctx.lineTo(sx + 8, southY + 10);
          ctx.lineTo(sx + 9.5, southY + 16); ctx.lineTo(sx - 1.5, southY + 16);
          ctx.closePath(); ctx.fill();
        }
        ctx.fillStyle = 'rgba(150, 190, 200, 0.4)';
        ctx.fillRect(-hw + 6, southY + 17, roofW - 26, facadeH - 22);
        ctx.fillStyle = '#6f5a38';
        ctx.fillRect(eastX - 17, hh - 9, 9, 8);
        ctx.fillStyle = '#7d683f';
        ctx.fillRect(eastX - 16, hh - 15, 8, 6);
        ctx.strokeStyle = '#463a24'; ctx.lineWidth = 0.8;
        ctx.strokeRect(eastX - 17, hh - 9, 9, 8);
      }
      if (ub.kind === 'escola') {
        // Mastro com bandeira + quadra riscada no pátio sul
        ctx.strokeStyle = '#c9c4b4'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(-hw + 9, hh - 2); ctx.lineTo(-hw + 9, southY - 14); ctx.stroke();
        ctx.fillStyle = '#2f6d34'; ctx.fillRect(-hw + 9, southY - 14, 11, 7);
        ctx.fillStyle = '#e8c832'; ctx.fillRect(-hw + 12.5, southY - 12.5, 4, 4);
        ctx.strokeStyle = 'rgba(232, 226, 208, 0.55)'; ctx.lineWidth = 1.2;
        ctx.strokeRect(-hw + 16, hh - 1, roofW - 30, 6);
      }
      if (ub.kind === 'posto_saude') {
        // Vaga de ambulância pintada na calçada
        ctx.fillStyle = 'rgba(190, 60, 50, 0.75)';
        ctx.fillRect(8, hh + 1, 26, 5.5);
        ctx.fillStyle = '#f2eee2';
        ctx.font = 'bold 5px "JetBrains Mono", monospace';
        ctx.fillText('AMBULÂNCIA', 21, hh + 4);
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
      const tilePal = [['#8b4330', '#6f3323'], ['#96492f', '#783a26'], ['#7e4a34', '#653a28'], ['#8a5a3a', '#6e452c'], ['#7c3b2e', '#633026']];
      const tile = ub.kind === 'igreja' ? ['#8b4e38', '#6f3c2a'] : tilePal[Math.floor(h01(77) * tilePal.length) % tilePal.length];
      ctx.fillStyle = tile[0];
      ctx.fillRect(rx, ry, roofW, ridgeY - ry);
      ctx.fillStyle = tile[1];
      ctx.fillRect(rx, ridgeY, roofW, southY - ridgeY);
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, roofW, roofH);
      ctx.clip();
      // Águas laterais (telhado de 4 águas) mais escuras que as principais
      ctx.fillStyle = 'rgba(46, 20, 12, 0.45)';
      ctx.beginPath();
      ctx.moveTo(rx, ry); ctx.lineTo(rx + roofW * 0.2, ridgeY); ctx.lineTo(rx, southY); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(eastX, ry); ctx.lineTo(eastX - roofW * 0.2, ridgeY); ctx.lineTo(eastX, southY); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(32, 14, 10, 0.3)';
      ctx.lineWidth = 1;
      for (let ty = ry + 6; ty < southY; ty += 6) {
        ctx.beginPath(); ctx.moveTo(rx, ty); ctx.lineTo(eastX, ty); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(32, 14, 10, 0.34)';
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
      // Laje com juntas espaçadas e caixas de ar/claraboia: sem grade densa
      // (print 15/12: mercado/escola liam como galpão gradeado chapado).
      ctx.strokeStyle = 'rgba(18, 22, 26, 0.32)';
      ctx.lineWidth = 1;
      for (let ly = ry + 16; ly < southY - 4; ly += 17) {
        ctx.beginPath(); ctx.moveTo(rx + 4, ly); ctx.lineTo(eastX - 4, ly); ctx.stroke();
      }
      for (let lx = rx + 20; lx < eastX - 6; lx += 24) {
        ctx.beginPath(); ctx.moveTo(lx, ry + 4); ctx.lineTo(lx, southY - 4); ctx.stroke();
      }
      if (ub.kind === 'mercado' || ub.kind === 'escola' || ub.kind === 'posto_saude') {
        for (let i = 0; i < 3; i++) {
          const bx = rx + 10 + h01(200 + i) * Math.max(8, roofW - 34);
          const by = ry + 8 + h01(210 + i) * Math.max(6, roofH - 26);
          ctx.fillStyle = 'rgba(10, 10, 8, 0.35)';
          ctx.fillRect(bx + 3, by + 4, 15, 10);
          ctx.fillStyle = '#9aa0a2';
          ctx.fillRect(bx, by, 15, 10);
          ctx.fillStyle = '#c3c8c6';
          ctx.fillRect(bx, by, 15, 3);
          ctx.strokeStyle = '#565b58';
          ctx.strokeRect(bx, by, 15, 10);
          ctx.beginPath(); ctx.arc(bx + 7.5, by + 6, 3.2, 0, Math.PI * 2); ctx.stroke();
        }
      }
      ctx.strokeStyle = '#3d3f3c';
      ctx.lineWidth = 2.4;
      ctx.strokeRect(rx + 2.5, ry + 2.5, roofW - 5, roofH - 5);
      // Platibanda com volume: topo claro NW, sombra interna SE
      ctx.fillStyle = 'rgba(232, 220, 192, 0.5)';
      ctx.fillRect(rx, ry, roofW, 3);
      ctx.fillRect(rx, ry, 3, roofH);
      ctx.fillStyle = 'rgba(10, 10, 8, 0.42)';
      ctx.fillRect(rx, southY - 3, roofW, 3);
      ctx.fillRect(eastX - 3, ry, 3, roofH);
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

    if (ub.kind === 'igreja') {
      // Torre sineira no canto NW: fuste, arco do sino, pirâmide e cruz
      const tx = rx + 4, ty = ry + 2, tw = 20;
      ctx.fillStyle = 'rgba(10, 10, 8, 0.4)';
      ctx.fillRect(tx + 10, ty + 12, tw, roofH * 0.72);
      ctx.fillStyle = ub.wallColor;
      ctx.fillRect(tx, ty, tw, roofH * 0.78);
      ctx.fillStyle = 'rgba(24, 20, 16, 0.3)';
      ctx.fillRect(tx + tw - 6, ty, 6, roofH * 0.78);
      ctx.strokeStyle = '#2c2620'; ctx.lineWidth = 1.2;
      ctx.strokeRect(tx, ty, tw, roofH * 0.78);
      ctx.fillStyle = '#241d16';
      ctx.beginPath();
      ctx.arc(tx + tw / 2, ty + 13, 5.5, Math.PI, 0);
      ctx.lineTo(tx + tw / 2 + 5.5, ty + 24);
      ctx.lineTo(tx + tw / 2 - 5.5, ty + 24);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#c9a84c';
      ctx.beginPath(); ctx.arc(tx + tw / 2, ty + 17, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#6f3c2a';
      ctx.beginPath();
      ctx.moveTo(tx - 3, ty + 2); ctx.lineTo(tx + tw / 2, ty - 15); ctx.lineTo(tx + tw + 3, ty + 2);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#e8e2d2';
      ctx.fillRect(tx + tw / 2 - 1.2, ty - 23, 2.4, 9);
      ctx.fillRect(tx + tw / 2 - 3.6, ty - 20, 7.2, 2.2);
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

  /** Bandeira nacional ondulando (mastro já desenhado pelo chamador). */
  private drawNationFlag(ctx: CanvasRenderingContext2D, faction: FactionId | 'rebel', x: number, y: number, w: number, time: number) {
    const h = w * 0.62;
    const wave = Math.sin(time * 3.2 + x * 0.05) * 1.6;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + w * 0.55, y + wave, x + w, y + wave * 1.7);
    ctx.lineTo(x + w, y + h + wave * 1.7);
    ctx.quadraticCurveTo(x + w * 0.55, y + h + wave, x, y + h);
    ctx.closePath();
    ctx.clip();
    if (faction === 'brasil') {
      ctx.fillStyle = '#2f7a38'; ctx.fillRect(x, y - 3, w, h + 6);
      ctx.fillStyle = '#e8c832';
      ctx.beginPath();
      ctx.moveTo(x + w / 2, y + 1); ctx.lineTo(x + w - 2, y + h / 2);
      ctx.lineTo(x + w / 2, y + h - 1); ctx.lineTo(x + 2, y + h / 2);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#274b8f';
      ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, h * 0.24, 0, Math.PI * 2); ctx.fill();
    } else if (faction === 'eua') {
      for (let i = 0; i < 7; i++) {
        ctx.fillStyle = i % 2 ? '#e8e2d4' : '#a83a3a';
        ctx.fillRect(x, y - 3 + (i * (h + 6)) / 7, w, (h + 6) / 7 + 1);
      }
      ctx.fillStyle = '#2c3e6e'; ctx.fillRect(x, y - 3, w * 0.44, h * 0.55);
      ctx.fillStyle = '#f2eee2';
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) ctx.fillRect(x + 2 + c * 3.4, y + 1 + r * 3.2, 1.4, 1.4);
    } else if (faction === 'russia') {
      ctx.fillStyle = '#e8e6e0'; ctx.fillRect(x, y - 3, w, (h + 6) / 3);
      ctx.fillStyle = '#2c4a8a'; ctx.fillRect(x, y - 3 + (h + 6) / 3, w, (h + 6) / 3);
      ctx.fillStyle = '#b03030'; ctx.fillRect(x, y - 3 + (2 * (h + 6)) / 3, w, (h + 6) / 3 + 1);
    } else if (faction === 'china') {
      ctx.fillStyle = '#b02a26'; ctx.fillRect(x, y - 3, w, h + 6);
      ctx.fillStyle = '#e8c832';
      const star = (sx: number, sy: number, r: number) => {
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const rr = i % 2 ? r * 0.45 : r;
          const px = sx + Math.cos(a) * rr, py = sy + Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath(); ctx.fill();
      };
      star(x + 5, y + 5, 3.4);
      star(x + 11, y + 2.5, 1.5); star(x + 12.5, y + 6, 1.5);
      star(x + 12.5, y + 10, 1.5); star(x + 11, y + 13, 1.5);
    } else {
      ctx.fillStyle = '#2a2622'; ctx.fillRect(x, y - 3, w, h + 6);
      ctx.fillStyle = '#9c3327'; ctx.fillRect(x, y + h * 0.38, w, h * 0.26);
      ctx.fillStyle = '#d8d2c2';
      ctx.beginPath(); ctx.arc(x + w / 2, y + h / 2, 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(x + w * 0.55, y - 3, w * 0.2, h + 6);
    ctx.restore();
    ctx.strokeStyle = 'rgba(20,18,14,0.5)'; ctx.lineWidth = 0.8;
    ctx.strokeRect(x, y, w, h);
  }

  /**
   * Quartel realista por nação (David 15/12 22:41): mesmo footprint e
   * função, identidade própria — Brasil verde-oliva com alambrado,
   * guarita e pátio de formatura; EUA expedicionário com contêiner e
   * HESCO; Rússia verde escuro com estrela, concreto e torre; China
   * digital com prédio administrativo e faixa vermelha; rebelde
   * improvisado com lona e pneu. Porta sul no centro do bloco, spawn
   * lateral marchando ao rally como já era.
   */
  private drawBarracks(ctx: CanvasRenderingContext2D, b: Building, faction: FactionId | 'rebel', time: number, engine?: RTSGameEngine) {
    const hw = b.width * 0.5, hh = b.height * 0.5;
    // Item 1 (visual): quartel pronto com sprite isométrico não desenha
    // o quartel procedural (pátio/bloco/identidade) por baixo; treino no
    // pátio continua desenhado depois, por cima. Em construção, procedural.
    const barracksSprite = b.progress >= 100 ? getBuildingSprite(faction, 'quartel') : null;
    const pal = {
      brasil: { ground: '#5c5a4c', parade: '#6b685a', wall: '#5a6448', roof: '#46523a', trim: '#2f6d34', sign: 'QUARTEL' },
      eua: { ground: '#6e6350', parade: '#7a6f58', wall: '#8a7f5f', roof: '#6e6450', trim: '#4a4232', sign: 'BARRACKS' },
      russia: { ground: '#55584f', parade: '#62655c', wall: '#3d4c36', roof: '#2e3c2a', trim: '#8a2f28', sign: 'КАЗАРМА' },
      china: { ground: '#5d5c50', parade: '#6a695c', wall: '#4c6a50', roof: '#38543c', trim: '#b02a26', sign: '营房' },
      rebel: { ground: '#5e5340', parade: '#665a44', wall: '#6b5a44', roof: '#4d5a52', trim: '#9c3327', sign: 'BASE' },
    }[faction];
    if (!barracksSprite) {
    // Pátio do aquartelamento + pátio de formatura com marcações
    ctx.fillStyle = pal.ground;
    ctx.fillRect(-hw, -hh, b.width, b.height);
    const yardY = -hh + 7 + Math.max(30, b.height * 0.34) + 5;
    ctx.fillStyle = pal.parade;
    ctx.fillRect(-hw + 6, yardY, b.width - 12, hh - yardY - 5);
    ctx.strokeStyle = 'rgba(238, 232, 212, 0.5)'; ctx.lineWidth = 1.2;
    ctx.strokeRect(-hw + 10, yardY + 4, b.width - 20, hh - yardY - 13);
    ctx.beginPath();
    ctx.moveTo(-6, yardY + 4); ctx.lineTo(-6, hh - 9);
    ctx.stroke();
    ctx.fillStyle = 'rgba(20,18,14,0.25)';
    for (let i = 0; i < 6; i++) ctx.fillRect(-hw + 10 + ((b.id * 37 + i * 29) % (b.width - 24)), -hh + 6 + ((b.id * 17 + i * 23) % (b.height - 16)), 7, 3);

    // Bloco principal (norte): telhado, fachada sul, janelas, porta
    const bx = -hw + 10, by = -hh + 7, bw = b.width - 20, bh = Math.max(30, b.height * 0.34);
    const facadeH = 17;
    ctx.fillStyle = 'rgba(10,10,8,0.4)';
    ctx.fillRect(bx + 9, by + 11, bw, bh);
    ctx.fillStyle = pal.wall;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = pal.roof;
    ctx.fillRect(bx, by, bw, bh - facadeH);
    ctx.strokeStyle = 'rgba(16,18,14,0.45)'; ctx.lineWidth = 1;
    for (let rx = bx + 6; rx < bx + bw - 3; rx += 7) {
      ctx.beginPath(); ctx.moveTo(rx, by + 2); ctx.lineTo(rx, by + bh - facadeH - 1); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,240,210,0.35)';
    ctx.fillRect(bx, by, bw, 2);
    ctx.fillStyle = 'rgba(12,10,8,0.45)';
    ctx.fillRect(bx, by + bh - facadeH - 2, bw, 2.4);
    // Faixa/placa da unidade
    ctx.fillStyle = pal.trim;
    ctx.fillRect(bx + 4, by + bh - facadeH + 1, bw - 8, 5);
    ctx.fillStyle = '#f2ecd8';
    ctx.font = 'bold 5.5px "Barlow Condensed", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(pal.sign, 0, by + bh - facadeH + 3.6);
    // Janelas da fachada + porta central com degrau
    for (let i = 0; i < 5; i++) {
      const wx = bx + 9 + i * ((bw - 18) / 4);
      if (Math.abs(wx) < 9) continue;
      ctx.fillStyle = '#cdc7b8'; ctx.fillRect(wx - 4, by + bh - 9, 8, 7);
      ctx.fillStyle = '#26313c'; ctx.fillRect(wx - 3, by + bh - 8, 6, 5);
      ctx.fillStyle = 'rgba(170,196,205,0.35)'; ctx.fillRect(wx - 3, by + bh - 8, 2.6, 2.2);
    }
    ctx.fillStyle = '#241c14'; ctx.fillRect(-5, by + bh - 11, 10, 11);
    ctx.fillStyle = '#8a8478'; ctx.fillRect(-7, by + bh, 14, 2.6);
    ctx.strokeStyle = '#141210'; ctx.lineWidth = 1.1;
    ctx.strokeRect(bx, by, bw, bh);

    // Identidade por nação
    if (faction === 'brasil') {
      // Alambrado + guarita no portão sul + caixa d'água azul
      ctx.strokeStyle = 'rgba(190,196,190,0.75)'; ctx.lineWidth = 1;
      ctx.setLineDash([3, 2.4]);
      ctx.strokeRect(-hw + 2.5, -hh + 2.5, b.width - 5, b.height - 5);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#3c4038';
      for (const [px, py] of [[-hw + 2.5, -hh + 2.5], [hw - 2.5, -hh + 2.5], [-hw + 2.5, hh - 2.5], [hw - 2.5, hh - 2.5], [0, hh - 2.5]] as const) {
        ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px, py - 6); ctx.stroke();
      }
      const gx = -hw + 8, gy = hh - 16;
      ctx.fillStyle = 'rgba(10,10,8,0.4)'; ctx.fillRect(gx + 4, gy + 5, 13, 12);
      ctx.fillStyle = '#5a6448'; ctx.fillRect(gx, gy, 13, 12);
      ctx.fillStyle = '#2c3844'; ctx.fillRect(gx + 2, gy + 2.5, 9, 4.5);
      ctx.fillStyle = '#7e3b2b';
      ctx.beginPath(); ctx.moveTo(gx - 2, gy + 1); ctx.lineTo(gx + 6.5, gy - 6); ctx.lineTo(gx + 15, gy + 1); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#1f4a63';
      ctx.beginPath(); ctx.ellipse(hw - 13, -hh + 12, 6, 4.4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#2c6284';
      ctx.beginPath(); ctx.ellipse(hw - 13, -hh + 10.5, 6, 4.4, 0, 0, Math.PI * 2); ctx.fill();
    } else if (faction === 'eua') {
      // HESCO no perímetro + contêineres empilhados + tenda multicam
      this.drawHescoWall(ctx, b.width - 4, b.height - 4);
      const cont = (cx: number, cy: number, col: string) => {
        ctx.fillStyle = 'rgba(10,10,8,0.4)'; ctx.fillRect(cx + 4, cy + 5, 26, 11);
        ctx.fillStyle = col; ctx.fillRect(cx, cy, 26, 11);
        ctx.strokeStyle = 'rgba(16,16,14,0.55)'; ctx.lineWidth = 0.9;
        for (let lx = cx + 3; lx < cx + 25; lx += 3.4) {
          ctx.beginPath(); ctx.moveTo(lx, cy + 1); ctx.lineTo(lx, cy + 10); ctx.stroke();
        }
        ctx.strokeRect(cx, cy, 26, 11);
      };
      cont(hw - 32, hh - 17, '#6e5a3a');
      cont(hw - 30, hh - 27, '#55604a');
      ctx.fillStyle = '#8a7f5f';
      ctx.beginPath();
      ctx.moveTo(-hw + 6, hh - 6); ctx.lineTo(-hw + 17, hh - 19); ctx.lineTo(-hw + 28, hh - 6);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(109,98,72,0.8)';
      ctx.beginPath(); ctx.ellipse(-hw + 14, hh - 11, 5, 3, 0.4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(-hw + 21, hh - 8, 4, 2.4, -0.3, 0, Math.PI * 2); ctx.fill();
    } else if (faction === 'russia') {
      // Muro de concreto, estrela na fachada, torre de vigia NE
      ctx.strokeStyle = '#7a7d76'; ctx.lineWidth = 3.4;
      ctx.strokeRect(-hw + 2, -hh + 2, b.width - 4, b.height - 4);
      ctx.strokeStyle = 'rgba(30,30,28,0.5)'; ctx.lineWidth = 1;
      for (let px = -hw + 12; px < hw - 6; px += 13) {
        ctx.beginPath(); ctx.moveTo(px, -hh + 0.5); ctx.lineTo(px, -hh + 3.5); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(px, hh - 3.5); ctx.lineTo(px, hh - 0.5); ctx.stroke();
      }
      ctx.fillStyle = '#b03030';
      const sx = bx + bw - 11, sy = by + 7;
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rr = i % 2 ? 2.4 : 5.4;
        const px = sx + Math.cos(a) * rr, py = sy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
      const tx = hw - 17, ty = hh - 19;
      ctx.strokeStyle = '#3a3d36'; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tx, ty + 13); ctx.lineTo(tx + 3, ty + 4);
      ctx.moveTo(tx + 11, ty + 13); ctx.lineTo(tx + 8, ty + 4);
      ctx.stroke();
      ctx.fillStyle = '#33452c'; ctx.fillRect(tx - 1, ty - 5, 13, 10);
      ctx.fillStyle = '#1c2622'; ctx.fillRect(tx + 1.5, ty - 2.5, 8, 4);
      ctx.fillStyle = '#26331f';
      ctx.beginPath(); ctx.moveTo(tx - 3, ty - 4); ctx.lineTo(tx + 5.5, ty - 11); ctx.lineTo(tx + 14, ty - 4); ctx.closePath(); ctx.fill();
    } else if (faction === 'china') {
      // Ala administrativa leste mais alta + sebe aparada + faixa vermelha
      const ax = hw - 24, ay = -hh + 5;
      ctx.fillStyle = 'rgba(10,10,8,0.4)'; ctx.fillRect(ax + 7, ay + 9, 19, 34);
      ctx.fillStyle = '#55755a'; ctx.fillRect(ax, ay, 19, 34);
      ctx.fillStyle = '#3d5c42'; ctx.fillRect(ax, ay, 19, 12);
      ctx.fillStyle = '#b02a26'; ctx.fillRect(ax, ay + 13, 19, 4.5);
      ctx.fillStyle = '#e8c832'; ctx.fillRect(ax + 8, ay + 14.2, 3, 2.2);
      for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) {
        ctx.fillStyle = '#26313c';
        ctx.fillRect(ax + 3.5 + c * 8.5, ay + 21 + r * 7, 5.5, 4.5);
      }
      ctx.strokeStyle = '#141a14'; ctx.lineWidth = 1.1; ctx.strokeRect(ax, ay, 19, 34);
      ctx.fillStyle = '#33502e';
      for (let hx = -hw + 8; hx < hw - 30; hx += 11) {
        ctx.beginPath(); ctx.ellipse(hx, hh - 6, 5.4, 3.4, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = 'rgba(140,170,100,0.6)';
      for (let hx = -hw + 8; hx < hw - 30; hx += 11) ctx.fillRect(hx - 3, hh - 8.4, 6, 1.4);
    } else {
      // Rebelde improvisado: lona sobre o bloco, pneus, caixotes, pixo
      ctx.fillStyle = 'rgba(77,90,82,0.92)';
      ctx.beginPath();
      ctx.moveTo(bx + 4, by + 3); ctx.lineTo(bx + bw * 0.55, by - 3); ctx.lineTo(bx + bw - 6, by + 6);
      ctx.lineTo(bx + bw - 12, by + 13); ctx.lineTo(bx + 10, by + 12);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(20,24,20,0.6)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#22221f';
      for (const [px, py] of [[-hw + 11, hh - 10], [-hw + 20, hh - 8], [hw - 14, hh - 11]] as const) {
        ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#4c4a42';
        ctx.beginPath(); ctx.arc(px, py, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#22221f';
      }
      ctx.fillStyle = '#6f5a38'; ctx.fillRect(hw - 30, hh - 18, 11, 9);
      ctx.strokeStyle = '#463a24'; ctx.strokeRect(hw - 30, hh - 18, 11, 9);
      ctx.strokeStyle = 'rgba(200,60,44,0.85)'; ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(bx + 8, by + bh - 4); ctx.lineTo(bx + 20, by + bh - 8); ctx.lineTo(bx + 30, by + bh - 4);
      ctx.stroke();
    }

    // Mastro com bandeira da nação no pátio de formatura
    const fx = -6, fy = 18;
    ctx.strokeStyle = 'rgba(10,10,8,0.4)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(fx, fy + 8); ctx.lineTo(fx + 13, fy + 24); ctx.stroke();
    ctx.fillStyle = '#6e685c';
    ctx.beginPath(); ctx.arc(fx, fy + 8, 4.6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#d8d2c2'; ctx.lineWidth = 1.7;
    ctx.beginPath(); ctx.moveTo(fx, fy + 8); ctx.lineTo(fx, fy - 26); ctx.stroke();
    this.drawNationFlag(ctx, faction, fx + 0.8, fy - 26, 19, time);

    // Caixotes/tambores junto à porta + antena de comunicações
    ctx.fillStyle = '#5d4c30'; ctx.fillRect(-hw + 7, 2, 10, 8);
    ctx.strokeStyle = '#3a2e1c'; ctx.lineWidth = 0.9; ctx.strokeRect(-hw + 7, 2, 10, 8);
    ctx.fillStyle = '#4a5a3a';
    ctx.beginPath(); ctx.arc(-hw + 22, 6, 3.6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(10,10,8,0.4)'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(bx + 8, by + 6); ctx.lineTo(bx + 20, by + 20); ctx.stroke();
    ctx.strokeStyle = '#b9bcb6'; ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(bx + 8, by + 6); ctx.lineTo(bx + 8, by - 12);
    ctx.moveTo(bx + 4, by - 9); ctx.lineTo(bx + 12, by - 9);
    ctx.stroke();

    } else {
      drawSpriteFrame(ctx, barracksSprite, 0, hh + 10, {
        height: b.height * 1.58,
      });
    }

    // --- Item 2: trainees in the yard while a squad is being generated ---
    // Head of this quartel's queue = the class under instruction: half on
    // physical training (PT) on the west side, half on the firing range
    // east; the groups swap at half-time. If no squad is training but a
    // vehicle crew is reserved in the oficina, the crew class trains here
    // instead (first operational quartel of the team only).
    if (b.progress >= 100 && engine) {
      const head = b.productionQueue[0];
      let trainees = 0;
      let progress01 = 0;
      let label = '';
      if (head && head.type === 'squad') {
        trainees = head.personnel;
        progress01 = 1 - head.remaining / Math.max(0.1, head.total);
        label = `TREINO ${trainees} · ${Math.ceil(head.remaining)}s`;
      } else {
        const firstQuartel = engine.buildings.find(
          (x) => x.team === b.team && x.kind === 'quartel' && x.progress >= 100
        );
        const crewItem = engine.buildings
          .filter((x) => x.team === b.team && x.kind === 'oficina')
          .flatMap((x) => x.productionQueue)
          .find((q) => q.type === 'vehicle');
        if (firstQuartel?.id === b.id && crewItem) {
          trainees = crewItem.personnel;
          progress01 = 1 - crewItem.remaining / Math.max(0.1, crewItem.total);
          label = crewItem.waitingCrew ? `TRIPULAÇÃO AGUARDANDO ${trainees}` : `TRIPULAÇÃO EM TREINO ${trainees}`;
        }
      }
      if (trainees > 0) {
        const yardTop = -hh + 7 + Math.max(30, b.height * 0.34) + 9;
        const yardBottom = hh - 10;
        const yardH = Math.max(18, yardBottom - yardTop);
        const skins = ['#d6ad8b', '#bd8f6a', '#9c6e4b', '#754e34'];
        const figure = (x: number, y: number, i: number, mode: 'pt' | 'shoot') => {
          const ph = time * 6 + i * 1.7;
          ctx.fillStyle = 'rgba(10,10,8,0.35)';
          ctx.beginPath(); ctx.ellipse(x + 3, y + 5, 6, 2.4, 0, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#2c3324'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
          if (mode === 'pt') {
            // jumping-jack / squat cycle: legs and arms swing with phase
            const spread = 3 + Math.abs(Math.sin(ph)) * 3.4;
            const bob = Math.abs(Math.sin(ph)) * 2.2;
            ctx.beginPath();
            ctx.moveTo(x, y + 1 - bob); ctx.lineTo(x - spread, y + 6);
            ctx.moveTo(x, y + 1 - bob); ctx.lineTo(x + spread, y + 6);
            ctx.moveTo(x, y - 3 - bob); ctx.lineTo(x - spread - 1, y - 7 - bob * 1.6);
            ctx.moveTo(x, y - 3 - bob); ctx.lineTo(x + spread + 1, y - 7 - bob * 1.6);
            ctx.stroke();
            ctx.fillStyle = pal.wall;
            ctx.beginPath(); ctx.ellipse(x, y - 2 - bob, 3.4, 4.4, 0, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = skins[i % skins.length];
            ctx.beginPath(); ctx.arc(x, y - 7.5 - bob, 2.6, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = pal.roof;
            ctx.beginPath(); ctx.arc(x, y - 8.4 - bob, 2.9, Math.PI, Math.PI * 2); ctx.fill();
          } else {
            // kneeling on the firing line, rifle toward the targets (east)
            const recoil = Math.max(0, Math.sin(time * 2.4 + i * 2.1)) > 0.92 ? 1.4 : 0;
            ctx.beginPath();
            ctx.moveTo(x - 1, y + 2); ctx.lineTo(x - 4, y + 6);
            ctx.moveTo(x + 1, y + 2); ctx.lineTo(x + 3, y + 6);
            ctx.stroke();
            ctx.fillStyle = pal.wall;
            ctx.beginPath(); ctx.ellipse(x - recoil, y - 1, 3.6, 4.2, 0.35, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = skins[i % skins.length];
            ctx.beginPath(); ctx.arc(x + 1 - recoil, y - 6, 2.6, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = pal.roof;
            ctx.beginPath(); ctx.arc(x + 1 - recoil, y - 6.9, 2.9, Math.PI, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#1d1a16'; ctx.lineWidth = 1.8;
            ctx.beginPath(); ctx.moveTo(x + 2 - recoil, y - 3); ctx.lineTo(x + 11 - recoil, y - 4.5); ctx.stroke();
            if (recoil > 0) {
              ctx.fillStyle = 'rgba(253,224,130,0.95)';
              ctx.beginPath(); ctx.arc(x + 13, y - 4.8, 2.4, 0, Math.PI * 2); ctx.fill();
            }
          }
          ctx.lineCap = 'butt';
        };

        // PT ground (west): worn dirt patch + rows of trainees
        ctx.fillStyle = 'rgba(112,96,70,0.55)';
        ctx.fillRect(-hw + 12, yardTop, hw - 24, yardH);
        ctx.strokeStyle = 'rgba(238,232,212,0.35)'; ctx.lineWidth = 1;
        ctx.strokeRect(-hw + 14, yardTop + 2, hw - 28, yardH - 4);
        // Firing range (east): lane lines + target silhouettes
        ctx.fillStyle = 'rgba(90,84,66,0.5)';
        ctx.fillRect(2, yardTop, hw - 14, yardH);
        const rows = Math.max(2, Math.min(5, Math.ceil(trainees / 2)));
        for (let r = 0; r < rows; r++) {
          const ty = yardTop + 6 + (r * (yardH - 10)) / Math.max(1, rows - 1 || 1);
          ctx.strokeStyle = 'rgba(238,232,212,0.3)';
          ctx.beginPath(); ctx.moveTo(6, ty + 4); ctx.lineTo(hw - 18, ty + 4); ctx.stroke();
          // target: post + silhouette board
          ctx.fillStyle = '#4a4234'; ctx.fillRect(hw - 16, ty - 1, 2, 7);
          ctx.fillStyle = '#d8d2c2'; ctx.fillRect(hw - 19, ty - 8, 7, 8);
          ctx.fillStyle = '#8a2f28'; ctx.beginPath(); ctx.arc(hw - 15.5, ty - 4, 1.8, 0, Math.PI * 2); ctx.fill();
        }

        const swap = progress01 >= 0.5;
        for (let i = 0; i < trainees; i++) {
          const inPt = (i % 2 === 0) !== swap;
          const slot = Math.floor(i / 2);
          const col = slot % 3;
          const row = Math.floor(slot / 3);
          if (inPt) {
            figure(-hw + 26 + col * 17, yardTop + 11 + row * Math.max(13, yardH / 3), i, 'pt');
          } else {
            const ty = yardTop + 6 + (Math.min(rows - 1, slot) * (yardH - 10)) / Math.max(1, rows - 1 || 1);
            figure(18 + (slot >= rows ? 14 : 0), ty, i, 'shoot');
          }
        }
        // Instructor watching the yard
        figure(-10, yardTop + yardH * 0.5, 99, 'shoot');

        ctx.font = 'bold 8px "JetBrains Mono", monospace';
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = 'rgba(24,26,21,0.92)';
        ctx.fillRect(-tw * 0.5, -hh - 19, tw, 12);
        ctx.fillStyle = '#e8dfc8';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, -hh - 13);
      }
    }
  }

  private drawMilitaryBuilding(ctx: CanvasRenderingContext2D, b: Building, time: number, faction: FactionId | 'rebel' = 'brasil', engine?: RTSGameEngine) {
    const teamColor = b.team === 'player' ? '#5e88b8' : '#a84743';
    const damaged = b.progress >= 100 && b.hp < b.maxHp * 0.65;

    ctx.save();
    ctx.translate(b.x, b.y);

    if (b.kind === 'trincheira') {
      const hw = b.width * 0.5;
      const hh = b.height * 0.5;

      // Berm shadow spilling SE, then the churned mud apron. The visual
      // ditch is taller than the 30px footprint (deep pit + parapet +
      // near wall), like the drawn trench strip — no flat brown tray.
      ctx.fillStyle = 'rgba(12, 11, 8, 0.3)';
      ctx.beginPath();
      ctx.roundRect(-hw - 4, -hh - 3, b.width + 20, b.height + 26, 10);
      ctx.fill();
      ctx.fillStyle = 'rgba(56, 42, 28, 0.8)';
      ctx.beginPath();
      ctx.roundRect(-hw - 10, -hh - 10, b.width + 20, b.height + 26, 10);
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
        // 2. Spoil parapet mound on the fire (north) side only — a full
        // rim all around is what made this read as a brown tray.
        for (let mx = -hw + 2; mx <= hw - 2; mx += 11) {
          ctx.fillStyle = '#5f4b34';
          ctx.beginPath();
          ctx.ellipse(mx, -hh - 4, 7.5, 4.2, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(150, 122, 84, 0.35)';
          ctx.beginPath();
          ctx.ellipse(mx - 2, -hh - 5.5, 4, 2, 0, 0, Math.PI * 2);
          ctx.fill();
        }

        // 3. Deep shadowed trench pit, extended toward the camera so the
        // near wall has a face (soldiers sink chest-deep into it).
        ctx.fillStyle = '#100b07';
        ctx.beginPath();
        ctx.roundRect(-hw + 2, -hh + 1, b.width - 4, b.height + 8, 4);
        ctx.fill();

        // 4. Far wall: dark earth face + timber revetment & stakes
        const wallH = 13;
        ctx.fillStyle = '#2e2114';
        ctx.fillRect(-hw + 4, -hh + 2, b.width - 8, wallH);
        ctx.fillStyle = 'rgba(122, 94, 60, 0.5)';
        ctx.fillRect(-hw + 4, -hh + 2, b.width - 8, 1.6);
        ctx.fillStyle = 'rgba(76, 54, 33, 0.55)';
        for (let py = -hh + 4; py < -hh + 2 + wallH - 2; py += 4.2) {
          ctx.fillRect(-hw + 4, py, b.width - 8, 2.6);
        }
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
        ctx.fillStyle = '#1b130c';
        ctx.fillRect(-hw + 5, -hh + 2 + wallH, b.width - 10, b.height + 4 - wallH);
        ctx.fillStyle = '#5c4328';
        for (let dx = -hw + 7; dx <= hw - 20; dx += 17) {
          ctx.fillRect(dx, -hh + wallH + 4, 14, 3);
          ctx.fillRect(dx + 6, -hh + wallH + 9, 14, 3);
        }
        ctx.fillStyle = '#453218';
        for (let dx = -hw + 18; dx <= hw - 12; dx += 34) {
          ctx.fillRect(dx, -hh + wallH + 3, 3, Math.max(6, b.height - wallH - 6));
        }
        // Near (camera-side) earth wall face below the lip: dark cut earth
        // with stakes; drawSquad repaints this band over a manning
        // soldier's legs so he sits chest-deep behind it.
        ctx.fillStyle = '#2a1e12';
        ctx.fillRect(-hw + 3, hh - 1, b.width - 6, 9);
        ctx.fillStyle = 'rgba(8, 5, 3, 0.5)';
        ctx.fillRect(-hw + 3, hh + 5, b.width - 6, 3);
        ctx.fillStyle = '#1d140c';
        for (let px = -hw + 10; px <= hw - 8; px += 13) {
          ctx.fillRect(px - 1.1, hh - 1, 2.2, 8);
        }
        ctx.strokeStyle = 'rgba(170, 140, 92, 0.75)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(-hw + 3, hh - 1);
        ctx.lineTo(hw - 3, hh - 1);
        ctx.stroke();

        // 5b. Rainwater flooding: pool rises over the duckboards, sky
        // reflection + ripples, mud slumping over the rim.
        const flood = b.flood ?? 0;
        if (flood > 0.03) {
          const waterH = b.height * (0.3 + 0.78 * flood); // surface climbs the far wall as flood rises
          ctx.fillStyle = `rgba(46, 68, 72, ${0.45 + 0.42 * flood})`;
          ctx.beginPath();
          ctx.roundRect(-hw + 5, hh + 6 - waterH, b.width - 10, waterH, 3);
          ctx.fill();
          ctx.fillStyle = `rgba(150, 178, 184, ${0.14 + 0.26 * flood})`;
          ctx.beginPath();
          ctx.ellipse(-hw * 0.25, hh + 5 - waterH * 0.72, hw * 0.55, Math.max(1.6, waterH * 0.2), 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = `rgba(216, 232, 234, ${0.14 + 0.3 * flood})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(-hw + 9, hh + 6 - waterH + 1.5);
          ctx.lineTo(hw - 14, hh + 6 - waterH + 1.5);
          ctx.stroke();
          for (let ri = 0; ri < 3; ri++) {
            const phase = (time * 1.6 + ri * 0.37 + b.id * 0.13) % 1;
            ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.35})`;
            ctx.beginPath();
            ctx.ellipse(-hw + 14 + ri * (b.width - 28) * 0.5, hh + 6 - waterH * 0.45, 1.5 + phase * 5, (1.5 + phase * 5) * 0.42, 0, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.fillStyle = `rgba(40, 30, 19, ${0.3 + 0.4 * flood})`;
          ctx.beginPath();
          ctx.ellipse(0, hh + 9, hw + 4, 4.5, 0, 0, Math.PI * 2);
          ctx.fill();
          if (flood >= 0.35) {
            const draining = (b.drainingWorkers ?? 0) > 0;
            const label = draining
              ? `DRENANDO ${Math.round(flood * 100)}% · ${b.drainingWorkers}`
              : `ALAGADA ${Math.round(flood * 100)}%`;
            ctx.font = 'bold 8px "JetBrains Mono", monospace';
            const tw = ctx.measureText(label).width + 12;
            ctx.fillStyle = draining ? 'rgba(38, 62, 58, 0.92)' : 'rgba(34, 54, 66, 0.92)';
            ctx.fillRect(-tw * 0.5, -hh - 32, tw, 13);
            ctx.fillStyle = '#dcebee';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, 0, -hh - 25.5);
          }
        }

        // 6. Sandbags: double staggered row on the fire-side parapet only
        // (the camera side is the open near wall, not a tray rim).
        ctx.fillStyle = '#8e7d60';
        ctx.strokeStyle = '#463a28';
        ctx.lineWidth = 0.9;
        for (let sx = -hw + 1; sx <= hw - 10; sx += 10) {
          ctx.fillRect(sx, -hh - 3, 9, 5);
          ctx.strokeRect(sx, -hh - 3, 9, 5);
          ctx.fillRect(sx + 5, -hh - 7.5, 9, 5);
          ctx.strokeRect(sx + 5, -hh - 7.5, 9, 5);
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
          ctx.arc(wx, -hh - 13, 3.2, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      if (b.selected) {
        this.drawSelectionBrackets(ctx, b.width + 16, b.height + 30);
      }
      if (b.hp < b.maxHp || b.selected) {
        this.drawMiniBar(ctx, 0, hh + 17, b.width * 0.78, b.hp / b.maxHp, teamColor);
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

      // Item 1 (visual): prédio da base com sprite isométrico não desenha
      // a versão procedural por baixo. Sem folha (QG de outra nação,
      // bunker_aa), procedural assume. Quartel tem caminho próprio acima.
      const baseSprite =
        b.kind !== 'quartel'
          ? getBaseBuildingSprite(b.kind, faction, b.hp / Math.max(1, b.maxHp))
          : null;
      if (!baseSprite && b.kind === 'posto_mg') {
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
      } else if (b.kind === 'quartel') {
        this.drawBarracks(ctx, b, faction, time, engine);
      } else {
        ctx.fillStyle = '#3d4236';
        ctx.fillRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height);
        this.drawHescoWall(ctx, b.width, b.height);

        if (b.kind === 'fabrica_municao') {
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
            const fuelRatio = Math.max(0, Math.min(1, b.fobSupply.fobFuel / b.fobSupply.maxFobFuel));
            this.drawMiniBar(ctx, 0, -b.height * 0.5 - 13, b.width * 0.76, ammoRatio, b.fobSupply.supplyCut ? '#b85042' : '#c9a646');
            this.drawMiniBar(ctx, 0, -b.height * 0.5 - 8, b.width * 0.76, fuelRatio, b.fobSupply.supplyCut ? '#8a4a42' : '#4e8a96');
            if (b.fobSupply.supplyCut) {
              ctx.fillStyle = 'rgba(116, 36, 30, 0.92)';
              ctx.fillRect(-42, -b.height * 0.5 - 28, 84, 12);
              ctx.fillStyle = '#f5deda';
              ctx.font = 'bold 8px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(
                `FOB ISOLADA ${Math.round(b.fobSupply.fobAmmo)}%`,
                0,
                -b.height * 0.5 - 22
              );
            }
          }
        }
      }

      if (b.kind !== 'quartel') {
        if (baseSprite) {
          drawSpriteFrame(ctx, baseSprite, 0, b.height * 0.5 + 8, {
            height: Math.max(64, b.height * 1.5),
          });
          // FOB: medidores de munição/combustível são leitura de jogo,
          // não corpo procedural — continuam sobre o sprite.
          if (b.kind === 'base_avancada' && b.fobSupply) {
            const ammoRatio = Math.max(0, Math.min(1, b.fobSupply.fobAmmo / b.fobSupply.maxFobAmmo));
            const fuelRatio = Math.max(0, Math.min(1, b.fobSupply.fobFuel / b.fobSupply.maxFobFuel));
            this.drawMiniBar(ctx, 0, -b.height * 0.5 - 13, b.width * 0.76, ammoRatio, b.fobSupply.supplyCut ? '#b85042' : '#c9a646');
            this.drawMiniBar(ctx, 0, -b.height * 0.5 - 8, b.width * 0.76, fuelRatio, b.fobSupply.supplyCut ? '#8a4a42' : '#4e8a96');
            if (b.fobSupply.supplyCut) {
              ctx.fillStyle = 'rgba(116, 36, 30, 0.92)';
              ctx.fillRect(-42, -b.height * 0.5 - 28, 84, 12);
              ctx.fillStyle = '#f5deda';
              ctx.font = 'bold 8px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(`FOB ISOLADA ${Math.round(b.fobSupply.fobAmmo)}%`, 0, -b.height * 0.5 - 22);
            }
          }
        }
        // Retroescavadeira parada no patio da oficina (engenharia).
        if (b.kind === 'oficina') {
          const backhoe = getBackhoeSprite('parada', Math.PI * 0.75);
          if (backhoe) drawSpriteFrame(ctx, backhoe, b.width * 0.52, b.height * 0.52, { width: 74 });
        }
        // Radar + torre de radio guardam o QG brasileiro.
        if (b.kind === 'hq' && faction === 'brasil') {
          const radar = getStoredBuildingSprite('radar', b.hp / Math.max(1, b.maxHp));
          if (radar) drawSpriteFrame(ctx, radar, -b.width * 0.62, b.height * 0.5 + 6, { height: 92 });
          const tower = getStoredBuildingSprite('torre-radio', b.hp / Math.max(1, b.maxHp));
          if (tower) drawSpriteFrame(ctx, tower, b.width * 0.62, b.height * 0.5 + 6, { height: 118 });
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

    // Finite turret ammunition: amber bar over the post (red at <=25%),
    // with a plain tag when it cannot fire. Enemy posts only reach here
    // when visible through fog, so the tag is honest intel.
    if (
      b.progress >= 100 &&
      (b.kind === 'posto_mg' || b.kind === 'bunker_aa') &&
      (b.turretMaxAmmo ?? 0) > 0
    ) {
      const ammoRatio = Math.max(0, Math.min(1, (b.turretAmmo ?? 0) / (b.turretMaxAmmo ?? 1)));
      this.drawMiniBar(
        ctx,
        0,
        -b.height * 0.5 - 9,
        b.width * 0.8,
        ammoRatio,
        ammoRatio <= 0.25 ? '#c0392b' : '#c9a646'
      );
      // Selected post shows the exact belt count over the bar, so the
      // drain under fire (and the slow refill) reads on the map itself.
      if (b.selected) {
        const label = `MUN ${Math.floor(b.turretAmmo ?? 0)}/${b.turretMaxAmmo}${b.turretResupplySource ? ` · +${b.turretResupplySource}` : ''}`;
        ctx.font = 'bold 8px "JetBrains Mono", monospace';
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = 'rgba(24, 26, 21, 0.92)';
        ctx.fillRect(-tw * 0.5, -b.height * 0.5 - 23, tw, 12);
        ctx.fillStyle = ammoRatio <= 0.25 ? '#f0b8a8' : '#e8dfc8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, -b.height * 0.5 - 17);
      } else if ((b.turretAmmo ?? 0) < 1 || ammoRatio <= 0.25) {
        const label = (b.turretAmmo ?? 0) < 1 ? 'SEM MUNIÇÃO' : 'MUN BAIXA';
        ctx.font = 'bold 8px "JetBrains Mono", monospace';
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = (b.turretAmmo ?? 0) < 1 ? 'rgba(116, 36, 30, 0.92)' : 'rgba(94, 70, 24, 0.92)';
        ctx.fillRect(-tw * 0.5, -b.height * 0.5 - 23, tw, 12);
        ctx.fillStyle = '#f5deda';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, -b.height * 0.5 - 17);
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
    if (b.productionQueue[0]?.waitingCrew) {
      const label = `SEM TRIPULAÇÃO · ${b.productionQueue[0].personnel} HOMENS`;
      ctx.font = 'bold 8px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = 'rgba(116, 36, 30, 0.94)';
      ctx.fillRect(-tw * 0.5, -b.height * 0.5 - 24, tw, 12);
      ctx.fillStyle = '#f5deda';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, -b.height * 0.5 - 18);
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
    if (sol.role === 'medico' || sol.role === 'fpv' || sol.role === 'suprimento') {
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
    } else if (sol.role === 'suprimento') {
      // Caixa de munição grande nas costas: madeira, cinta, projéteis em
      // cima e faixa clara de stencil — lê de longe como logística.
      ctx.fillStyle = OUT;
      rr(-9.7, packY - 2.6, 6.4, packH + 3.2, 1.2);
      ctx.fill();
      ctx.fillStyle = '#6e5636';
      rr(-9.2, packY - 2.1, 5.4, packH + 2.2, 0.9);
      ctx.fill();
      ctx.strokeStyle = 'rgba(36,26,15,0.7)';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(-9.2, packY + 1.6);
      ctx.lineTo(-3.8, packY + 1.6);
      ctx.moveTo(-6.5, packY - 2.1);
      ctx.lineTo(-6.5, packY + packH + 0.1);
      ctx.stroke();
      ctx.fillStyle = '#d8c9a0';
      ctx.fillRect(-8.9, packY - 1.4, 3.4, 1.25);
      ctx.fillStyle = '#c9a13e';
      for (let bI = 0; bI < 3; bI++) {
        ctx.beginPath();
        ctx.moveTo(-8.6 + bI * 1.7, packY - 2.1);
        ctx.lineTo(-8.05 + bI * 1.7, packY - 4.3);
        ctx.lineTo(-7.5 + bI * 1.7, packY - 2.1);
        ctx.closePath();
        ctx.fill();
      }
      // Cantis pendurados na lateral
      ctx.fillStyle = '#3d4c2c';
      rr(-9.4, packY + packH - 1.6, 1.9, 3.0, 0.7);
      ctx.fill();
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
    } else if (sq.faction === 'eua') {
      // Patch EUA: listras + campo azul
      ctx.fillStyle = '#b8b2a4';
      ctx.fillRect(-3.35, -15.0, 3.0, 2.1);
      ctx.fillStyle = '#8c3a34';
      for (let sI = 0; sI < 3; sI++) ctx.fillRect(-3.35, -15.0 + sI * 0.72, 3.0, 0.36);
      ctx.fillStyle = '#2c3e63';
      ctx.fillRect(-3.35, -15.0, 1.45, 1.1);
    } else if (sq.faction === 'russia') {
      // Patch Rússia: tricolor horizontal apagada (Ratnik)
      ctx.fillStyle = '#c9c9c2';
      ctx.fillRect(-3.35, -15.0, 3.0, 0.7);
      ctx.fillStyle = '#2c4470';
      ctx.fillRect(-3.35, -14.3, 3.0, 0.7);
      ctx.fillStyle = '#8c2f28';
      ctx.fillRect(-3.35, -13.6, 3.0, 0.7);
    } else if (sq.faction === 'china') {
      // Patch China: vermelho com estrela amarela (Type 21)
      ctx.fillStyle = '#9c2b24';
      ctx.fillRect(-3.35, -15.0, 3.0, 2.1);
      ctx.fillStyle = '#e8c33a';
      ctx.beginPath();
      ctx.arc(-2.55, -14.35, 0.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(-1.35, -14.75, 0.26, 0, Math.PI * 2);
      ctx.arc(-1.15, -14.05, 0.26, 0, Math.PI * 2);
      ctx.fill();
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
    opts: { bipod: boolean; magDrop: number; detail: boolean; backblast: boolean },
    faction: FactionId | 'rebel' = 'brasil'
  ): number {
    // Item 3: arma por país legível na silhueta — BR IA2 verde-oliva,
    // EUA M4 tan/curto, Rússia AK-12 escuro/carregador curvo, China
    // QBZ-95 bullpup (carregador atrás do punho), rebelde AK de madeira.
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
      ctx.fillStyle = manpads
        ? faction === 'eua'
          ? '#6b6248' // Stinger tan-oliva
          : faction === 'russia'
          ? '#2f4030' // Verba verde escuro
          : faction === 'china'
          ? '#3d5c42' // QW digital
          : '#3c4a34' // BR Igla/RBS
        : '#4e6329';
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
        ctx.fillStyle = faction === 'eua' ? '#8a7f5c' : faction === 'china' ? '#c9a13e' : '#c23b2e';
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
    const furniture =
      wood ??
      (faction === 'eua'
        ? '#8a7a56' // M4 tan
        : faction === 'russia'
        ? '#23281f' // AK-12 preto-esverdeado
        : faction === 'china'
        ? '#2e4034' // QBZ-95
        : '#4c5c33'); // IA2 verde-oliva
    const bullpup = faction === 'china' && !isRebelGun;
    ctx.fillStyle = OUT;
    ctx.beginPath();
    ctx.roundRect(-3.6, -1.35, 7.6, 2.7, 0.8);
    ctx.fill();
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.roundRect(-3.25, -1.05, 6.9, 2.1, 0.7);
    ctx.fill();
    // Stock (EUA: coronha retrátil curta com entalhe; bullpup: integrada)
    ctx.fillStyle = furniture;
    ctx.beginPath();
    const stockBack = faction === 'eua' && !isRebelGun ? -5.2 : bullpup ? -5.6 : -6.3;
    ctx.moveTo(-3.4, -1.15);
    ctx.lineTo(stockBack, -0.55);
    ctx.lineTo(stockBack, 1.75);
    ctx.lineTo(-3.4, 1.15);
    ctx.closePath();
    ctx.fill();
    if (faction === 'eua' && !isRebelGun) {
      ctx.fillStyle = dark;
      ctx.fillRect(-5.2, -0.2, 1.1, 1.5);
    }
    // Handguard + barrel + muzzle
    ctx.fillStyle = furniture;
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
    // Curved magazine (AK curves harder; M4 quase reto; bullpup atrás
    // do punho), drops out while reloading
    const magCurve = isRebelGun ? 1.5 : faction === 'russia' ? 1.35 : faction === 'eua' ? 0.35 : 0.85;
    const magX0 = bullpup ? -2.9 : 0.55;
    ctx.fillStyle = isRebelGun ? '#3a332a' : '#1e211b';
    ctx.strokeStyle = OUT;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(magX0, 0.95 + opts.magDrop);
    ctx.quadraticCurveTo(magX0 + 0.2 + magCurve * 0.4, 2.9 + opts.magDrop, magX0 + 0.6 + magCurve, 4.15 + opts.magDrop);
    ctx.lineTo(magX0 + 1.9 + magCurve, 3.75 + opts.magDrop);
    ctx.quadraticCurveTo(magX0 + 1.6 + magCurve * 0.35, 2.2 + opts.magDrop, magX0 + 1.6, 0.95 + opts.magDrop);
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
    if (bullpup) {
      // Alça de transporte longa do QBZ-95 sobre o receptor
      ctx.strokeStyle = dark;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(-3.2, -1.35);
      ctx.lineTo(-3.2, -3.1);
      ctx.lineTo(3.6, -3.1);
      ctx.lineTo(3.6, -1.35);
      ctx.stroke();
    } else if (!isRebelGun) {
      // Red-dot sight + foregrip (EUA: ACOG maior)
      ctx.fillStyle = '#14161a';
      if (faction === 'eua') ctx.fillRect(0.4, -3.15, 2.7, 2.0);
      else ctx.fillRect(0.7, -2.75, 1.9, 1.65);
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
      if (sol.state === 'dead') {
        // Queda animada por nacao (5 quadros em ~0,9s) e corpo fica
        // no chao no ultimo quadro. Rebelde: sem folha, some.
        if (sq.faction !== 'rebel') {
          const elapsed = Math.max(0, time - (sol.deathTime ?? time - 10));
          const frame = Math.min(4, Math.floor(elapsed / 0.22));
          const deathSprite = getAnimSprite('morrer', frame, sol.angle, sq.faction);
          if (deathSprite) {
            ctx.save();
            ctx.fillStyle = 'rgba(10,11,8,0.35)';
            ctx.beginPath();
            ctx.ellipse(sol.x + 2, sol.y + 3, 18, 5.5, 0, 0, Math.PI * 2);
            ctx.fill();
            drawSpriteFrame(ctx, deathSprite, sol.x, sol.y + 4, {
              height: SOLDIER_VISUAL_HEIGHT * sol.heightScale * (deathSprite.h / deathSprite.refH) * 1.08,
            });
            ctx.restore();
          }
        }
        continue;
      }
      const pal = this.soldierPalette(sq, sol);
      const scale = sol.heightScale * SOLDIER_DRAW_SCALE; // escala: 1,80 m ref., ~38,5 visual
      const widthScale = 0.9 + this.hash01(sol.id * 13 + 1) * 0.18; // constituição individual
      const isSurrendered = sq.surrendered || sol.action === 'surrendered';
      const isRunning = sol.action === 'running';
      const isWalking = sol.action === 'walking' || sol.action === 'entering' || sol.action === 'exiting';
      const isMoving = isRunning || isWalking || sol.action === 'carrying';
      const isDigging = sol.action === 'digging';
      const isBuilding = sol.action === 'building';
      const isCarrying = sol.action === 'carrying';
      const isDragging = sol.action === 'dragging';
      const isTreating = isDragging && sol.role === 'medico' && sol.evacTargetX === null; // dragging to cover reads as drag, treating kneels
      const isReloading = sol.action === 'reloading' || sol.reloadTimer > 0;
      const isFiring = sol.action === 'firing' || sol.recoilTimer > 0;
      const aimX = Math.cos(sol.angle);
      const aimY = Math.sin(sol.angle);
      const facing = aimX >= -0.05 ? 1 : -1;
      // Chest-deep in a finished trench (item 3): body sunk ~20px so the
      // chest meets the lip, legs hidden behind the near earth wall drawn
      // below. Digging/building/carrying/dragging/surrendered stay full
      // height (they work beside the ditch, not in it).
      const inTrench =
        sol.inTrench && !isDigging && !isBuilding && !isCarrying && !isDragging && !isSurrendered;
      const trenchSink = inTrench
        ? SOLDIER_VISUAL_HEIGHT * 0.416 * sol.heightScale // até o peito
        : sol.inCrater && !isDigging && !isBuilding && !isSurrendered
        ? SOLDIER_VISUAL_HEIGHT * 0.2 * sol.craterDepth * sol.heightScale // cratera rasa: cintura
        : 0;

      // --- Incapacitated: prone body, dropped weapon, pulsing cross badge ---
      if (sol.state === 'downed') {
        // Caído brasileiro da folha Flow (outras nações: procedural)
        const downedSprite =
          sq.faction === 'brasil' ? getMedicSprite('caido', sol.angle) : null;
        if (downedSprite) {
          ctx.save();
          ctx.translate(sol.x, sol.y + (sol.inTrench ? 7 : 0));
          ctx.fillStyle = 'rgba(10,11,8,0.4)';
          ctx.beginPath();
          ctx.ellipse(2, 3, 17, 5, 0, 0, Math.PI * 2);
          ctx.fill();
          drawSpriteFrame(ctx, downedSprite, 0, 4, { width: 54 });
          ctx.restore();
          const pulseD = 0.82 + 0.18 * Math.sin(time * 5 + sol.id);
          ctx.save();
          ctx.translate(sol.x, sol.y - 20);
          ctx.fillStyle = `rgba(127,35,35,${pulseD})`;
          ctx.strokeStyle = '#181412';
          ctx.lineWidth = 1.1;
          ctx.beginPath(); ctx.arc(0, 0, 5.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.strokeStyle = '#f0ead8'; ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.moveTo(-3, 0); ctx.lineTo(3, 0);
          ctx.moveTo(0, -3); ctx.lineTo(0, 3);
          ctx.stroke();
          ctx.restore();
          continue;
        }
        ctx.save();
        ctx.translate(sol.x, sol.y + (sol.inTrench ? 7 : 0));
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
        this.drawWeapon(ctx, sol.role === 'medico' || sol.role === 'fpv' || sol.role === 'suprimento' ? { ...sol, role: 'fuzileiro' } : sol, {
          bipod: false, magDrop: 0, detail: false, backblast: false,
        }, sq.faction);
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
      if (sol.trenchFlood > 0.3 && !inTrench) {
        ctx.fillStyle = `rgba(52, 76, 80, ${0.3 + 0.4 * sol.trenchFlood})`;
        ctx.beginPath();
        ctx.ellipse(0, 3.4, 11.5, 4.6, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Snagged in wire: coil rings around the legs, mud caked on boots.
      if (sol.inWire && !inTrench) {
        ctx.strokeStyle = 'rgba(198, 206, 202, 0.85)';
        ctx.lineWidth = 1.1;
        for (let ring = 0; ring < 2; ring++) {
          ctx.beginPath();
          ctx.ellipse(0, 1.5 - ring * 3.4, 8.6 - ring * 1.4, 3.6 - ring * 0.7, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      if (sol.mudDepth > 0.5 && !inTrench) {
        ctx.fillStyle = `rgba(52, 38, 24, ${0.35 + 0.4 * sol.mudDepth})`;
        ctx.beginPath();
        ctx.ellipse(0, 3.8, 9.5, 3.8, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Selection: dark under-ring + cream ring + corner ticks, sized to the
      // bigger silhouette so it never hides under the boots.
      if (sq.selected) {
        // Anel fino e discreto (print 22:38: anel grosso + cantos por
        // soldado poluíam o pelotão); leitura fica no anel + badge x10.
        const pulse = 0.62 + 0.18 * Math.sin(time * 4 + sq.id * 1.7);
        ctx.strokeStyle = 'rgba(16, 15, 10, 0.55)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.ellipse(0, 2.2, 12.6, 7.4, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(240, 217, 140, ${pulse})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(0, 2.2, 12.6, 7.4, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Sombra de contato macia sob as botas (ancora o boneco no chão)
      if (!inTrench) {
        ctx.fillStyle = 'rgba(10, 11, 8, 0.30)';
        ctx.beginPath();
        ctx.ellipse(1.5, 2.6, 10.5 * scale, 4.4 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(10, 11, 8, 0.22)';
        ctx.beginPath();
        ctx.ellipse(1.5, 2.6, 7 * scale, 3 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Cast shadow to the SE, elongated by the taller figure (clipped
      // short inside a trench: the wall swallows most of it)
      const shadowLen = inTrench ? 0.38 : 1;
      ctx.fillStyle = 'rgba(10, 11, 8, 0.36)';
      ctx.beginPath();
      ctx.moveTo(-3.4, 0.6);
      ctx.lineTo(3.4, 0.6);
      ctx.lineTo(23 * scale * 0.72 * shadowLen, 15.5 * scale * 0.72 * shadowLen);
      ctx.lineTo(15.5 * scale * 0.72 * shadowLen, 18 * scale * 0.72 * shadowLen);
      ctx.closePath();
      ctx.fill();

      // Near earth wall of the ditch, in front of the sunk soldier: dark
      // cut-earth face with revetment stakes and a lit lip at chest
      // height. Floodwater rises up this face toward his chest as the
      // trench fills (surface line + ripples), so alagamento reads on
      // the man, not just as a blue strip on the ground.
      if (inTrench) {
        const bandHalf = 19;
        const lipY = 1.5;
        const bandBottom = 17.5;
        const lipPt = (bx: number) =>
          lipY + this.hash01(Math.round((sol.x + bx) / 7) * 3.7) * 1.5;
        ctx.beginPath();
        for (let bx = -bandHalf; bx <= bandHalf; bx += 6.3) {
          if (bx === -bandHalf) ctx.moveTo(bx, lipPt(bx));
          else ctx.lineTo(bx, lipPt(bx));
        }
        ctx.lineTo(bandHalf, bandBottom);
        ctx.lineTo(-bandHalf, bandBottom);
        ctx.closePath();
        ctx.fillStyle = '#332619';
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.fillStyle = 'rgba(140, 110, 70, 0.35)'; // lit upper cut
        ctx.fillRect(-bandHalf, lipY, bandHalf * 2, 3.2);
        ctx.fillStyle = 'rgba(8, 5, 3, 0.55)'; // shadowed foot
        ctx.fillRect(-bandHalf, bandBottom - 4.5, bandHalf * 2, 4.5);
        ctx.fillStyle = 'rgba(20, 14, 8, 0.8)'; // revetment stakes
        for (let sx = -bandHalf + 3; sx <= bandHalf - 2; sx += 7) {
          const wx = Math.round((sol.x + sx) / 7) * 7 - sol.x;
          ctx.fillRect(wx - 1.1, lipY, 2.2, bandBottom - lipY);
        }
        ctx.fillStyle = 'rgba(120, 96, 62, 0.5)'; // stones/roots in the cut
        for (let i = 0; i < 7; i++) {
          const px = -bandHalf + 3 + this.hash01(sol.id * 17 + i * 31) * (bandHalf * 2 - 6);
          const py = lipY + 4 + this.hash01(sol.id * 23 + i * 41) * 10;
          ctx.beginPath();
          ctx.ellipse(px, py, 1.6, 1.0, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        if (sol.trenchFlood > 0.03) {
          const surfY = 15.5 - sol.trenchFlood * 12.5; // climbs to the chest at flood=1
          ctx.fillStyle = `rgba(46, 68, 72, ${0.55 + 0.35 * sol.trenchFlood})`;
          ctx.fillRect(-bandHalf, surfY, bandHalf * 2, bandBottom - surfY);
          ctx.fillStyle = `rgba(150, 178, 184, ${0.18 + 0.24 * sol.trenchFlood})`;
          ctx.fillRect(-bandHalf, surfY, bandHalf * 2, 2.2);
          ctx.strokeStyle = `rgba(216, 232, 234, ${0.25 + 0.35 * sol.trenchFlood})`;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(-bandHalf + 2, surfY + 0.6);
          ctx.lineTo(bandHalf - 2, surfY + 0.6);
          ctx.stroke();
          const phase = (time * 1.8 + sol.id * 0.37) % 1;
          ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.45})`;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.ellipse(0, surfY + 2.6, 3 + phase * 7, (3 + phase * 7) * 0.32, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(175, 144, 94, 0.8)'; // bright lip line
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let bx = -bandHalf; bx <= bandHalf; bx += 6.3) {
          if (bx === -bandHalf) ctx.moveTo(bx, lipPt(bx));
          else ctx.lineTo(bx, lipPt(bx));
        }
        ctx.stroke();
      }

      // Door file: only the man crossing the threshold fades into the
      // doorway; the queue behind him stays fully visible outside/inside.
      if (
        (sq.garrisonTransition === 'entering' || sq.garrisonTransition === 'exiting') &&
        (sol.action === 'entering' || sol.action === 'exiting') &&
        Math.abs(sol.y - sq.garrisonDoorY) < 11 &&
        Math.abs(sol.x - sq.garrisonDoorX) < 16
      ) {
        ctx.globalAlpha = 0.55;
      }

      // --- Sprite externo (Google Flow) -------------------------------------
      // Folha em public/sprites/<nacao>/ substitui o corpo procedural nas
      // ações normais; cavar/construir/carregar/arrastar/rendido/caído
      // continuam procedurais (a folha é pose de combate). Sem folha ou
      // com falha de carga, getSoldierSprite devolve null e nada muda.
      // Sombra, parede da trincheira, seleção, badge e barras são os
      // mesmos nos dois caminhos.
      const spriteUsable =
        !isSurrendered && !isDigging && !isBuilding && !isCarrying && !isDragging;
      // Animação de quadros (lote Flow): só fuzileiro brasileiro e só
      // virado p/ sul/leste/oeste — de costas vale a folha de direção.
      let animSprite = null as ReturnType<typeof getAnimSprite>;
      let animKind: string | null = null;
      // Animacoes por nacao: granada (fuzileiro/granadeiro), pular
      // obstaculo, rastejar sob supressao, caminhada, cobertura, atirar.
      if (
        sq.faction !== 'rebel' &&
        (sol.role === 'fuzileiro' || sol.role === 'granadeiro') &&
        aimY > -0.35 &&
        sol.grenadeTimer > 0
      ) {
        animKind = 'granada';
        const frame = Math.min(4, Math.floor((0.9 - sol.grenadeTimer) / 0.18));
        animSprite = getAnimSprite('granada', frame, sol.angle, sq.faction);
      } else if (sq.faction !== 'rebel' && sol.role === 'fuzileiro' && aimY > -0.35 && !inTrench) {
        if (sol.jumpTimer > 0) {
          animKind = 'pular';
          const frame = Math.min(4, Math.floor((0.55 - sol.jumpTimer) / 0.11));
          animSprite = getAnimSprite('pular', frame, sol.angle, sq.faction);
        } else if (
          sol.suppressed > 0.55 &&
          !sol.inCover &&
          (isMoving || sol.suppressed > 0.75) &&
          !isCarrying
        ) {
          // Rastejar sob fogo: de brucos avancando; supressao extrema
          // mesmo parado ele fica deitado em vez de agachado.
          animKind = 'rastejar';
          const ph = ((sol.walkPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          const frame = isMoving
            ? Math.floor(ph / (Math.PI / 2)) % 4
            : Math.floor(time * 2.2 + sol.id) % 4;
          animSprite = getAnimSprite('rastejar', frame, sol.angle, sq.faction);
        } else if (isMoving && !isCarrying) {
          const ph = ((sol.walkPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          animSprite = getAnimSprite('andar', Math.floor(ph / (Math.PI / 2)) % 4, sol.angle, sq.faction);
        } else if ((sol.inCover || sol.crouched) && !isDigging && !isBuilding && !isDragging) {
          // Cobertura: agachado -> levanta -> atira (clarão) -> volta.
          const frame =
            sol.recoilTimer > 0.1 ? 2 : sol.recoilTimer > 0.03 ? 3 : sol.fireCooldown < 0.3 ? 1 : 0;
          animSprite = getAnimSprite('cobertura', frame, sol.angle, sq.faction);
        } else if (isFiring) {
          // Atirar: mira -> clarão -> recuo/fumaça -> volta.
          const frame = sol.recoilTimer > 0.12 ? 1 : sol.recoilTimer > 0.05 ? 2 : 3;
          animSprite = getAnimSprite('atirar', frame, sol.angle, sq.faction);
        }
      }
      if (!animSprite && sq.faction === 'brasil' && sol.role === 'fuzileiro' && aimY > -0.35 && !inTrench) {
        if (isSurrendered) {
          animSprite = getAnimSprite('render', 3 + (Math.floor(time * 1.1 + sol.id) % 2), sol.angle);
        } else if (isDigging) {
          animSprite = getAnimSprite('cavar', Math.floor(time * 2.4 + sol.id) % 4, sol.angle);
        } else if (isMoving && !isCarrying) {
          const ph = ((sol.walkPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
          animSprite = getAnimSprite('andar', Math.floor(ph / (Math.PI / 2)) % 4, sol.angle);
        } else if (isFiring) {
          animSprite = getAnimSprite(
            'atirar',
            sol.recoilTimer > 0.12 ? 1 : sol.recoilTimer > 0.05 ? 2 : 3,
            sol.angle
          );
        } else if ((sol.crouched || sol.inCover) && !isDigging && !isBuilding && !isDragging) {
          animSprite = getAnimSprite('agachar', 2, sol.angle);
        }
      }
      const medicSprite =
        sq.faction === 'brasil' && sol.role === 'medico' && (isTreating || isDragging)
          ? getMedicSprite(isTreating ? 'tratando' : 'arrastando', sol.angle)
          : null;
      const soldierSprite =
        animSprite ??
        medicSprite ??
        (spriteUsable ? getSoldierSprite(sq.faction, sol.role, sol.angle) : null);
      if (soldierSprite) {
        const bob = animSprite
          ? 0
          : isMoving
          ? Math.abs(Math.cos(sol.walkPhase)) * (isRunning ? 1.05 : 0.7) * scale
          : Math.sin(time * 2.1 + sol.id * 1.37) * 0.16 * scale;
        const crouchFrac =
          !animSprite && (sol.crouched || (sol.inCover && !isMoving)) && !inTrench ? 0.84 : 1;
        // Quadro de animação mais baixo (agachar/render) não estica:
        // altura segue a fração da célula que a figura ocupa.
        const targetH = animSprite
          ? SOLDIER_VISUAL_HEIGHT * sol.heightScale * (soldierSprite.h / soldierSprite.refH) * 1.08
          : SOLDIER_VISUAL_HEIGHT * sol.heightScale * crouchFrac;
        ctx.save();
        if (inTrench) {
          // Mesmo corte no peito do kit procedural: pernas atrás da parede.
          ctx.beginPath();
          ctx.rect(-32, -72, 64, 74);
          ctx.clip();
        }
        // Rastejar: corpo deitado desenhado pelo comprimento (~1,7x a
        // altura em pe). Pular: arco sobre a linha dos pes.
        const jumpLift =
          animKind === 'pular'
            ? Math.sin(Math.PI * Math.min(1, Math.max(0, (0.55 - sol.jumpTimer) / 0.55))) * 11
            : 0;
        if (animKind === 'rastejar') {
          drawSpriteFrame(ctx, soldierSprite, 0, trenchSink - bob * 0.5, {
            width: SOLDIER_VISUAL_HEIGHT * 1.7 * sol.heightScale,
          });
        } else if (soldierSprite.w / soldierSprite.h > 1.25) {
          // Recorte muito largo (MG deitada etc.): limita pela largura.
          drawSpriteFrame(ctx, soldierSprite, 0, trenchSink - bob * 0.5 - jumpLift, {
            width: targetH * 1.25,
          });
        } else {
          drawSpriteFrame(ctx, soldierSprite, 0, trenchSink - bob * 0.5 - jumpLift, {
            height: targetH,
          });
        }
        ctx.restore();
        // Faixa de time no ombro + flash de boca (a arma já vem na folha)
        ctx.fillStyle = teamBandColor;
        ctx.beginPath();
        ctx.arc(2.55 * facing * scale, trenchSink - targetH * 0.72, 1.02 * scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(10,10,8,0.7)';
        ctx.lineWidth = 0.55;
        ctx.stroke();
        if (sol.recoilTimer > 0.085) {
          const tipX = aimX * targetH * 0.62;
          const tipY = trenchSink - targetH * 0.68 + aimY * targetH * 0.3;
          const fs = 2.5 * scale + (sol.recoilTimer / 0.18) * 2.3 * scale;
          ctx.fillStyle = 'rgba(245,158,11,0.92)';
          ctx.beginPath();
          ctx.arc(tipX, tipY, fs * 0.55, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fef3c7';
          ctx.beginPath();
          ctx.arc(tipX, tipY, fs * 0.28, 0, Math.PI * 2);
          ctx.fill();
          // Cápsula ejetada + fio de fumaça da boca do cano.
          const shellT = 1 - sol.recoilTimer / 0.18;
          ctx.fillStyle = '#d9a441';
          ctx.fillRect(tipX - aimX * 14 + shellT * 7, tipY - 6 - shellT * 9 + shellT * shellT * 12, 2.6, 1.4);
          ctx.fillStyle = `rgba(190,190,185,${0.35 * (1 - shellT)})`;
          ctx.beginPath();
          ctx.arc(tipX + aimX * (6 + shellT * 10), tipY - 2 - shellT * 7, 2 + shellT * 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore(); // soldier (sprite)
        if (sol.hp < sol.maxHp && !isSurrendered) {
          this.drawMiniBar(ctx, sol.x, sol.y - (inTrench ? 22 : 39), 14, sol.hp / sol.maxHp, sq.team === 'player' ? '#5e88b8' : '#a84743');
        }
        if (sol.suppressed > 0.55 && !isSurrendered) {
          ctx.save();
          ctx.translate(sol.x, sol.y - (inTrench ? 28 : 45));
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
        continue;
      }

      ctx.translate(0, trenchSink);
      ctx.scale(scale, scale);

      // --- Pose --------------------------------------------------------------
      const digBend = isDigging ? 0.5 + 0.5 * Math.cos(sol.workAnimPhase) : 0;
      const suppressionCrouch = sol.crouched
        ? Math.min(3.0, 1.1 + sol.suppressed * 2.3)
        : !isRunning && sol.suppressed > 0.3
        ? Math.min(2.7, (sol.suppressed - 0.3) * 3.8)
        : 0;
      const kneeling =
        isSurrendered ||
        isTreating ||
        (sol.crouched && !isMoving && !inTrench && !isDigging && !isBuilding && !isDragging) ||
        (sol.inCover && !inTrench && !isMoving && !isDigging && !isBuilding && !isDragging);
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
      if (!inTrench) for (const leg of legs) { // legs are behind the near earth wall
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

      // Lama grudada nas pernas/botas conforme o solo (item 4)
      if (!inTrench && sol.mudDepth > 0.25) {
        ctx.fillStyle = `rgba(66, 48, 30, ${0.25 + 0.45 * sol.mudDepth})`;
        ctx.beginPath();
        ctx.ellipse(0, -1.6, 5.6, 2.6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Flood ripple over the boot tops (Round G waterline; in the ditch
      // the rising water band on the wall face shows it instead)
      if (sol.trenchFlood > 0.3 && !inTrench) {
        const phase = (time * 1.8 + sol.id * 0.37) % 1;
        ctx.strokeStyle = `rgba(205, 226, 230, ${(1 - phase) * 0.45})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.ellipse(0, 1.9, 3.4 + phase * 5.4, (3.4 + phase * 5.4) * 0.4, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // --- Upper body: painted kit sprite + arms + weapon ----------------------
      const mortarDeployed =
        sol.role === 'morteiro' && !inTrench && !isMoving && !isSurrendered && !isDigging && !isBuilding;
      const kit = this.getSoldierKit(sq, sol, pal, !mortarDeployed);

      const recoilKick = isFiring ? Math.min(1, sol.recoilTimer / 0.18) : 0;
      // Tremor sob supressão: nervoso treme mais, veterano quase nada.
      const flinch =
        sol.suppressed > 0.45
          ? Math.sin(time * 37 + sol.id * 9.1) *
            (sol.suppressed - 0.45) *
            2.2 *
            (sol.trait === 'nervoso' ? 1.4 : sol.rank === 'veterano' ? 0.55 : 1)
          : 0;
      ctx.save();
      ctx.translate(flinch - aimX * recoilKick * 1.15, crouchShift - bob - aimY * recoilKick * 0.5);
      ctx.translate(0, -8.4);
      ctx.rotate(lean);
      ctx.translate(0, 8.4);
      // Sprite blit (flipped when facing left), width varies per soldier.
      // In a trench the kit is clipped at the chest (local y=-10.6): head,
      // shoulders and upper vest above the lip, everything below hidden
      // by the near earth wall. Arms/weapon stay unclipped, resting on
      // the parapet.
      ctx.save();
      if (inTrench) {
        ctx.beginPath();
        ctx.rect(-14, -29, 28, 18.4);
        ctx.clip();
      }
      // Respiração sutil parado; corpo firme correndo/atirando.
      const breath = !isMoving && !isFiring ? 1 + Math.sin(time * 2.1 + sol.id * 1.37) * 0.009 : 1;
      ctx.scale(facing * widthScale, breath);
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
        this.drawWeapon(ctx, sol.role === 'medico' || sol.role === 'fpv' || sol.role === 'morteiro' || sol.role === 'suprimento'
          ? { ...sol, role: 'fuzileiro' }
          : sol, { bipod: false, magDrop: 0, detail, backblast: false }, sq.faction);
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
      } else if (sol.role === 'suprimento' && !isFiring && !isReloading) {
        // Caixa de munição no peito (fuzil nas costas, no kit): logística
        // legível de longe; sob fogo ele larga a pose e atira.
        const sway = isMoving ? Math.sin(ph) * 0.7 : 0;
        this.drawArm(ctx, -1.4 * facing, -13.4, 0.4 * facing, -10.4, 3.2 * facing, -9.2 + sway * 0.3, farSleeve);
        ctx.fillStyle = '#6e5636';
        ctx.strokeStyle = '#241a0f';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.roundRect(-1.6, -14.1 + sway * 0.3, 7.2, 5.0, 0.7);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = 'rgba(36,26,15,0.65)';
        ctx.beginPath();
        ctx.moveTo(-1.6, -11.6 + sway * 0.3);
        ctx.lineTo(5.6, -11.6 + sway * 0.3);
        ctx.moveTo(2.0, -14.1 + sway * 0.3);
        ctx.lineTo(2.0, -9.1 + sway * 0.3);
        ctx.stroke();
        ctx.fillStyle = '#d8c9a0';
        ctx.fillRect(0.2, -13.5 + sway * 0.3, 3.4, 1.25);
        ctx.fillStyle = '#c9a13e';
        for (let bI = 0; bI < 3; bI++) ctx.fillRect(3.9 + bI * 0.62, -13.6 + sway * 0.3, 0.42, 1.5);
        this.drawArm(ctx, 1.9 * facing, -13.2, 3.6 * facing, -10.8, 5.2 * facing, -9.4 + sway * 0.3, sleeve);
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
        }, sq.faction);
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
        this.drawMiniBar(ctx, sol.x, sol.y - (inTrench ? 22 : 39), 14, sol.hp / sol.maxHp, sq.team === 'player' ? '#5e88b8' : '#a84743');
      }
      if (sol.suppressed > 0.55 && !isSurrendered) {
        // Pinned marker: amber chevrons pressing down over the helmet
        ctx.save();
        ctx.translate(sol.x, sol.y - (inTrench ? 28 : 45));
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

  // ---------------------------------------------------------------------------
  // Round I: vehicles. Hulls and turrets are painted once per spec/team/
  // damage bucket into 2x-supersampled sprites (sloped armour, camo, deck
  // detail, faction markings) and blitted rotated; wheels/tracks, turret
  // slew + recoil, antenna flag, headlights, dust/mud/wake and damage
  // smoke/fire stay dynamic. Sizes grew ~35% over Round H so a Guarani,
  // a Centauro and a Leopard read as different machines at battle zoom.
  // ---------------------------------------------------------------------------
  private vehicleSpriteCache = new Map<string, { canvas: HTMLCanvasElement; ox: number; oy: number }>();
  private aircraftSpriteCache = new Map<string, { canvas: HTMLCanvasElement; ox: number; oy: number }>();
  private vehicleAnim = new Map<
    number,
    { x: number; y: number; angle: number; phase: number; turret: number; steer: number; seen: number }
  >();
  private aircraftAnim = new Map<number, { angle: number; bank: number; seen: number }>();

  private vehicleClass(spec: Vehicle['spec']): string {
    const id = spec.id;
    if (id === 'rebel_technical') return 'pickup';
    if (id === 'centauro2') return 'centauro';
    if (spec.turretStyle === 'artillery') return 'artillery';
    if (spec.wheels === 0 && spec.turretStyle === 'tank') return 'mbt';
    if (spec.wheels === 0) return 'ifv';
    if (spec.wheels === 4) return 'recon';
    if (spec.wheels === 6) return 'apc6';
    return 'apc8';
  }

  private vehicleDims(spec: Vehicle['spec']): { len: number; wid: number; turretX: number; cls: string } {
    const cls = this.vehicleClass(spec);
    // Dimensões derivadas dos metros reais com compressão visual (scale.ts):
    // MBT > artilharia > Centauro > APC > technical, largura < via.
    return { ...vehicleVisualDims(cls), cls };
  }

  private factionMarkColors(faction: Vehicle['faction']): [string, string] {
    switch (faction) {
      case 'brasil':
        return ['#2e7d3b', '#e0b83a'];
      case 'eua':
        return ['#33506e', '#d8d5c8'];
      case 'russia':
        return ['#7a2e2a', '#d8d5c8'];
      case 'china':
        return ['#9c2b24', '#e0b83a'];
      default:
        return ['#a87028', '#2b2620'];
    }
  }

  private hullPath(g: CanvasRenderingContext2D, len: number, wid: number, cls: string) {
    const hl = len * 0.5;
    const hw = wid * 0.5;
    g.beginPath();
    if (cls === 'pickup' || cls === 'recon') {
      g.moveTo(-hl + 2, -hw);
      g.lineTo(hl - 7, -hw);
      g.lineTo(hl, -hw + 5);
      g.lineTo(hl, hw - 5);
      g.lineTo(hl - 7, hw);
      g.lineTo(-hl + 2, hw);
      g.lineTo(-hl, hw - 4);
      g.lineTo(-hl, -hw + 4);
    } else if (cls === 'apc6' || cls === 'apc8' || cls === 'centauro') {
      // Boat-like sloped nose (amphibious APCs / Centauro glacis)
      g.moveTo(-hl + 3, -hw);
      g.lineTo(hl - 16, -hw);
      g.lineTo(hl, -hw * 0.42);
      g.lineTo(hl, hw * 0.42);
      g.lineTo(hl - 16, hw);
      g.lineTo(-hl + 3, hw);
      g.lineTo(-hl, hw - 5);
      g.lineTo(-hl, -hw + 5);
    } else {
      // Tracked hull: steep glacis, squared rear
      g.moveTo(-hl + 2, -hw);
      g.lineTo(hl - 13, -hw);
      g.lineTo(hl, -hw * 0.55);
      g.lineTo(hl, hw * 0.55);
      g.lineTo(hl - 13, hw);
      g.lineTo(-hl + 2, hw);
      g.lineTo(-hl, hw - 4);
      g.lineTo(-hl, -hw + 4);
    }
    g.closePath();
  }

  private getVehicleHullSprite(
    spec: Vehicle['spec'],
    team: Vehicle['team'],
    faction: Vehicle['faction'],
    damageBucket: number
  ): { canvas: HTMLCanvasElement; ox: number; oy: number } {
    const key = `hull:${spec.id}:${team}:${damageBucket}`;
    const cached = this.vehicleSpriteCache.get(key);
    if (cached) return cached;
    const { len, wid, cls } = this.vehicleDims(spec);
    const SS = 2;
    const pad = 8;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((len + pad * 2) * SS);
    canvas.height = Math.ceil((wid + pad * 2) * SS);
    const g = canvas.getContext('2d');
    const sprite = { canvas, ox: len * 0.5 + pad, oy: wid * 0.5 + pad };
    this.vehicleSpriteCache.set(key, sprite);
    if (!g) return sprite;
    g.scale(SS, SS);
    g.translate(sprite.ox, sprite.oy);
    const hl = len * 0.5;
    const hw = wid * 0.5;
    const hull = spec.hullColor;
    const stripe = team === 'player' ? '#4a729c' : team === 'enemy' ? '#9c3e3a' : '#a87028';
    const [markA, markB] = this.factionMarkColors(faction);
    const seedBase = spec.id.split('').reduce((a, c) => a + c.charCodeAt(0) * 7, 13);

    // Base hull with sloped sides: dark SE flank, lit NW flank
    this.hullPath(g, len, wid, cls);
    g.fillStyle = hull;
    g.fill();
    g.save();
    this.hullPath(g, len, wid, cls);
    g.clip();
    g.fillStyle = this.shade(hull, 0.72);
    g.fillRect(-hl, hw - 6.5, len, 6.5);
    g.fillStyle = 'rgba(238, 222, 182, 0.20)';
    g.fillRect(-hl, -hw, len, 3.2);
    // Camo blotches (deterministic per spec, clipped to the hull)
    for (let i = 0; i < 9; i++) {
      const bx = -hl + 6 + this.hash01(seedBase + i * 31) * (len - 12);
      const by = -hw + 4 + this.hash01(seedBase + i * 47) * (wid - 8);
      g.fillStyle = i % 3 === 0 ? spec.accentColor : this.shade(hull, i % 2 ? 0.82 : 1.16);
      g.globalAlpha = 0.5;
      this.blobPath(g, bx, by, 7 + this.hash01(seedBase + i * 13) * 8, 4.5 + this.hash01(seedBase + i * 19) * 4, seedBase + i * 101, 0.45);
      g.fill();
    }
    g.globalAlpha = 1;
    // Deck plate seams
    g.strokeStyle = 'rgba(16, 18, 14, 0.35)';
    g.lineWidth = 0.8;
    for (let i = 1; i <= 3; i++) {
      const px = -hl + (len / 4) * i;
      g.beginPath();
      g.moveTo(px, -hw + 3);
      g.lineTo(px, hw - 3);
      g.stroke();
    }
    // Mud/dust caked on the lower flanks
    for (let i = 0; i < 14; i++) {
      const mx = -hl + this.hash01(seedBase + 500 + i * 23) * len;
      const side = i % 2 === 0 ? -1 : 1;
      g.fillStyle = 'rgba(74, 58, 38, 0.5)';
      this.blobPath(g, mx, side * (hw - 2.4), 3.4, 1.8, seedBase + i * 61, 0.5);
      g.fill();
    }
    g.restore();
    this.hullPath(g, len, wid, cls);
    g.strokeStyle = '#12140f';
    g.lineWidth = 1.4;
    g.stroke();

    if (cls === 'pickup') {
      // Open bed with crates, spare tyre and sandbag ring around the MG mount
      g.fillStyle = '#3c352c';
      g.fillRect(-hl + 3, -hw + 3, 26, wid - 6);
      g.strokeStyle = 'rgba(14, 13, 10, 0.6)';
      g.lineWidth = 1;
      g.strokeRect(-hl + 3, -hw + 3, 26, wid - 6);
      g.fillStyle = '#6b5a3a';
      g.fillRect(-hl + 5, -hw + 5, 8, 7);
      g.fillRect(-hl + 5, hw - 12, 8, 7);
      g.fillStyle = '#1b1c1a';
      g.beginPath();
      g.arc(-hl + 8, 0, 4.6, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#4a4c46';
      g.beginPath();
      g.arc(-hl + 8, 0, 2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#8a7a56';
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        g.beginPath();
        g.ellipse(-9 + Math.cos(a) * 6.4, Math.sin(a) * 6.4, 3.4, 2.2, a, 0, Math.PI * 2);
        g.fill();
      }
      // Cab + hood
      g.fillStyle = this.shade(hull, 1.08);
      g.fillRect(-2, -hw + 2.5, 17, wid - 5);
      g.strokeRect(-2, -hw + 2.5, 17, wid - 5);
      g.fillStyle = '#232d34';
      g.fillRect(9, -hw + 4.5, 5.5, wid - 9);
      g.fillStyle = 'rgba(190, 214, 224, 0.35)';
      g.fillRect(10, -hw + 5.5, 1.6, wid - 11);
      g.fillStyle = '#2c3136';
      g.fillRect(0, -hw + 4, 6, 3.4);
      g.fillRect(0, hw - 7.4, 6, 3.4);
      g.fillStyle = stripe;
      g.fillRect(17, -hw + 3, 4, wid - 6);
      // Bull bar + rust patches
      g.strokeStyle = '#242522';
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(hl - 1, -hw + 4);
      g.lineTo(hl + 2.5, -hw + 4);
      g.lineTo(hl + 2.5, hw - 4);
      g.lineTo(hl - 1, hw - 4);
      g.stroke();
      g.fillStyle = 'rgba(122, 74, 44, 0.55)';
      this.blobPath(g, 20, hw - 5, 4, 2.4, seedBase + 7, 0.5);
      g.fill();
      this.blobPath(g, -hl + 12, -hw + 4, 3.4, 2, seedBase + 11, 0.5);
      g.fill();
    } else {
      // Fenders / side skirts with stowage boxes
      const skirt = cls === 'mbt' || cls === 'ifv' || cls === 'artillery';
      for (const side of [-1, 1]) {
        const fy = side < 0 ? -hw - 0.5 : hw - (skirt ? 5.5 : 4);
        g.fillStyle = this.shade(hull, skirt ? 0.88 : 0.8);
        g.fillRect(-hl + 4, fy, len - 14, skirt ? 5.5 : 4.5);
        g.strokeStyle = 'rgba(14, 15, 12, 0.55)';
        g.lineWidth = 0.8;
        g.strokeRect(-hl + 4, fy, len - 14, skirt ? 5.5 : 4.5);
        if (skirt) {
          for (let i = 1; i < 6; i++) {
            const px = -hl + 4 + ((len - 14) / 6) * i;
            g.beginPath();
            g.moveTo(px, fy);
            g.lineTo(px, fy + 5.5);
            g.stroke();
          }
        } else {
          g.fillStyle = this.shade(hull, 0.68);
          g.fillRect(-hl + 8, fy + 0.6, 10, 3.4);
          g.fillRect(2, fy + 0.6, 12, 3.4);
        }
      }
      // Engine deck louvers (rear) + exhaust
      g.fillStyle = 'rgba(14, 15, 12, 0.45)';
      g.fillRect(-hl + 4, -hw + 6, 13, wid - 12);
      g.strokeStyle = 'rgba(210, 200, 170, 0.22)';
      g.lineWidth = 0.9;
      for (let ly = -hw + 8.5; ly <= hw - 8; ly += 3.4) {
        g.beginPath();
        g.moveTo(-hl + 5.5, ly);
        g.lineTo(-hl + 15.5, ly);
        g.stroke();
      }
      g.fillStyle = '#26281f';
      g.fillRect(-hl + 1, hw - 9, 5, 3.6);
      // Driver hatch + periscopes at the glacis
      g.fillStyle = this.shade(hull, 1.12);
      g.beginPath();
      g.ellipse(hl - 19, -hw * 0.45, 5, 4.2, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(14, 15, 12, 0.6)';
      g.stroke();
      g.fillStyle = '#1d262c';
      for (let i = 0; i < 3; i++) g.fillRect(hl - 14.5, -hw * 0.45 - 4 + i * 3.2, 2.4, 2.2);
      // Roof hatches / troop compartment (APCs) or turret ring (tanks)
      if (cls === 'apc6' || cls === 'apc8' || cls === 'recon') {
        g.fillStyle = this.shade(hull, 1.06);
        g.fillRect(-hl + 20, -hw + 6, 15, wid - 12);
        g.strokeStyle = 'rgba(14, 15, 12, 0.5)';
        g.strokeRect(-hl + 20, -hw + 6, 15, wid - 12);
        g.beginPath();
        g.moveTo(-hl + 27.5, -hw + 6);
        g.lineTo(-hl + 27.5, hw - 6);
        g.stroke();
      }
      if (cls === 'apc6' && spec.amphibious) {
        // Guarani: folded trim vane on the bow + water-jet outlets astern
        g.fillStyle = this.shade(hull, 0.78);
        g.fillRect(hl - 9, -hw * 0.5, 4.5, wid * 0.5 * 2 * 0.5 + 4);
        g.strokeStyle = 'rgba(14, 15, 12, 0.55)';
        g.strokeRect(hl - 9, -hw * 0.5, 4.5, hw + 4);
        g.fillStyle = '#191b17';
        g.beginPath();
        g.arc(-hl + 2.5, -hw * 0.45, 2.8, 0, Math.PI * 2);
        g.arc(-hl + 2.5, hw * 0.45, 2.8, 0, Math.PI * 2);
        g.fill();
      }
      if (spec.id === 't90' || spec.id === 'type99') {
        // Rear external fuel drums
        g.fillStyle = this.shade(hull, 0.7);
        g.fillRect(-hl - 1, -hw + 4, 5, 8);
        g.fillRect(-hl - 1, hw - 12, 5, 8);
        g.strokeStyle = 'rgba(14, 15, 12, 0.6)';
        g.strokeRect(-hl - 1, -hw + 4, 5, 8);
        g.strokeRect(-hl - 1, hw - 12, 5, 8);
      }
      if (cls === 'artillery') {
        // Rear recoil spade + ammo boxes
        g.fillStyle = this.shade(hull, 0.66);
        g.fillRect(-hl - 2, -7, 5, 14);
        g.fillStyle = '#5c5138';
        g.fillRect(-hl + 19, -hw + 3.5, 9, 5);
        g.fillRect(-hl + 19, hw - 8.5, 9, 5);
      }
      // Camo-net roll + jerry cans + tow cable along the deck
      g.fillStyle = this.shade(hull, 0.6);
      g.beginPath();
      g.ellipse(-hl + 22, hw - 4.6, 6, 2.2, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#4c4433';
      g.fillRect(hl - 24, hw - 8, 4.4, 3.4);
      g.strokeStyle = 'rgba(30, 30, 28, 0.75)';
      g.lineWidth = 1.1;
      g.beginPath();
      g.moveTo(-hl + 18, -hw + 3.4);
      g.quadraticCurveTo(0, -hw + 5.4, hl - 16, -hw + 3.4);
      g.stroke();
      // Team recognition stripe across the rear deck + nose chevron
      g.fillStyle = stripe;
      g.fillRect(-hl + 17.5, -hw + 2, 3.6, wid - 4);
      g.beginPath();
      g.moveTo(hl - 12, -6);
      g.lineTo(hl - 5, 0);
      g.lineTo(hl - 12, 6);
      g.lineTo(hl - 9.5, 0);
      g.closePath();
      g.fill();
      // Faction marking panel on the deck
      g.fillStyle = markA;
      g.fillRect(-6, hw - 9.5, 9, 5.6);
      g.fillStyle = markB;
      if (faction === 'brasil') {
        g.beginPath();
        g.moveTo(-1.5, hw - 9);
        g.lineTo(2.4, hw - 6.7);
        g.lineTo(-1.5, hw - 4.4);
        g.lineTo(-5.4, hw - 6.7);
        g.closePath();
        g.fill();
      } else if (faction === 'russia') {
        g.fillRect(-6, hw - 9.5, 9, 1.8);
        g.fillStyle = '#33506e';
        g.fillRect(-6, hw - 7.7, 9, 1.8);
      } else {
        g.beginPath();
        g.arc(-1.5, hw - 6.7, 1.7, 0, Math.PI * 2);
        g.fill();
      }
    }
    // Headlights / taillights (lenses; beams are dynamic at night)
    g.fillStyle = '#e8dfae';
    g.fillRect(hl - 3.4, -hw + 3, 2.6, 3.4);
    g.fillRect(hl - 3.4, hw - 6.4, 2.6, 3.4);
    g.fillStyle = '#8c2f28';
    g.fillRect(-hl + 0.8, -hw + 3, 2.2, 3);
    g.fillRect(-hl + 0.8, hw - 6, 2.2, 3);
    // Damage buckets: scorch, holes, torn plate
    if (damageBucket >= 1) {
      g.fillStyle = 'rgba(24, 20, 16, 0.55)';
      this.blobPath(g, 4, -4, 11, 7, seedBase + 900, 0.5);
      g.fill();
      g.fillStyle = 'rgba(12, 10, 8, 0.8)';
      g.beginPath();
      g.arc(9, 3, 2.2, 0, Math.PI * 2);
      g.fill();
    }
    if (damageBucket >= 2) {
      g.fillStyle = 'rgba(18, 15, 12, 0.72)';
      this.blobPath(g, -8, 5, 14, 9, seedBase + 950, 0.55);
      g.fill();
      this.blobPath(g, hl - 14, -hw + 7, 8, 5, seedBase + 970, 0.5);
      g.fill();
      g.strokeStyle = 'rgba(10, 9, 7, 0.85)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(-16, -8);
      g.lineTo(-4, 2);
      g.lineTo(6, -3);
      g.stroke();
    }
    return sprite;
  }

  private getVehicleTurretSprite(
    spec: Vehicle['spec'],
    team: Vehicle['team']
  ): { canvas: HTMLCanvasElement; ox: number; oy: number; barrelTip: number } {
    const key = `turret:${spec.id}:${team}`;
    const cached = this.vehicleSpriteCache.get(key) as
      | { canvas: HTMLCanvasElement; ox: number; oy: number; barrelTip: number }
      | undefined;
    if (cached) return cached;
    const cls = this.vehicleClass(spec);
    const barrel =
      cls === 'centauro' || cls === 'mbt' ? 54 : cls === 'artillery' ? 58 : spec.turretStyle === 'autocannon' ? 34 : 25;
    const rear = cls === 'artillery' ? 24 : cls === 'mbt' || cls === 'centauro' ? 21 : 13;
    const halfH = cls === 'artillery' ? 17 : cls === 'mbt' || cls === 'centauro' ? 15.5 : spec.turretStyle === 'autocannon' ? 11 : 8;
    const SS = 2;
    const pad = 5;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((rear + barrel + pad * 2) * SS);
    canvas.height = Math.ceil((halfH * 2 + pad * 2) * SS);
    const sprite = { canvas, ox: rear + pad, oy: halfH + pad, barrelTip: barrel };
    this.vehicleSpriteCache.set(key, sprite);
    const g = canvas.getContext('2d');
    if (!g) return sprite;
    g.scale(SS, SS);
    g.translate(sprite.ox, sprite.oy);
    const hull = spec.hullColor;
    const stripe = team === 'player' ? '#4a729c' : team === 'enemy' ? '#9c3e3a' : '#a87028';

    if (spec.turretStyle === 'tank' || spec.turretStyle === 'artillery') {
      const tw = rear + 13; // turret body length
      // Angular turret: wedge cheeks, bustle at the rear
      g.beginPath();
      g.moveTo(-rear, -halfH + 3);
      g.lineTo(-rear + 8, -halfH);
      g.lineTo(6, -halfH + 1);
      g.lineTo(14, -6);
      g.lineTo(14, 6);
      g.lineTo(6, halfH - 1);
      g.lineTo(-rear + 8, halfH);
      g.lineTo(-rear, halfH - 3);
      g.closePath();
      g.fillStyle = hull;
      g.fill();
      g.save();
      g.clip();
      g.fillStyle = this.shade(hull, 0.74);
      g.fillRect(-rear, halfH - 6, tw, 6);
      g.fillStyle = 'rgba(238, 222, 182, 0.18)';
      g.fillRect(-rear, -halfH, tw, 3);
      for (let i = 0; i < 5; i++) {
        g.fillStyle = i % 2 ? spec.accentColor : this.shade(hull, 1.14);
        g.globalAlpha = 0.45;
        this.blobPath(g, -rear + 6 + i * (tw / 5), (i % 2 ? -1 : 1) * halfH * 0.45, 6.5, 4, i * 77 + 3, 0.45);
        g.fill();
      }
      g.globalAlpha = 1;
      g.restore();
      g.strokeStyle = '#12140f';
      g.lineWidth = 1.4;
      g.stroke();
      // ERA / appliqué blocks on the cheeks (modern MBTs + Centauro)
      if (spec.id !== 'leopard1a5') {
        g.fillStyle = this.shade(hull, 0.86);
        g.strokeStyle = 'rgba(14, 15, 12, 0.5)';
        g.lineWidth = 0.7;
        for (const side of [-1, 1]) {
          for (let i = 0; i < 3; i++) {
            const bx = 2 + i * 4.2;
            const by = side < 0 ? -halfH + 2 + i * 2.6 : halfH - 6.4 - i * 2.6;
            g.fillRect(bx, by, 4, 4.4);
            g.strokeRect(bx, by, 4, 4.4);
          }
        }
      }
      // Bustle stowage rack + team stripe on the turret rear
      g.strokeStyle = 'rgba(20, 22, 18, 0.7)';
      g.lineWidth = 1;
      g.strokeRect(-rear - 1, -halfH + 4, 5, (halfH - 4) * 2);
      g.fillStyle = stripe;
      g.fillRect(-rear + 4.5, -halfH + 3, 3, (halfH - 3) * 2);
      // Commander cupola + hatch + gunner sight + smoke launchers
      g.fillStyle = this.shade(hull, 1.1);
      g.beginPath();
      g.arc(-4, -halfH * 0.42, 4.6, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(14, 15, 12, 0.65)';
      g.stroke();
      g.fillStyle = '#1d262c';
      g.beginPath();
      g.arc(-4, -halfH * 0.42, 2.2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#232a30';
      g.fillRect(6, -halfH + 3, 6, 4.4);
      g.fillStyle = 'rgba(140, 190, 210, 0.5)';
      g.fillRect(10.4, -halfH + 3.8, 1.4, 2.8);
      g.fillStyle = '#2a2c26';
      for (const side of [-1, 1]) {
        for (let i = 0; i < 3; i++) {
          g.save();
          g.translate(9, side * (halfH - 3.4));
          g.rotate(side * 0.5);
          g.fillRect(i * 2.6 - 1, -1.1, 4.6, 2.2);
          g.restore();
        }
      }
      // Main gun: mantlet, thermal sleeve segments, fume extractor, muzzle brake
      g.fillStyle = this.shade(hull, 0.9);
      g.fillRect(11, -4.6, 6, 9.2);
      g.strokeRect(11, -4.6, 6, 9.2);
      g.fillStyle = '#22241f';
      g.fillRect(15, -2.1, barrel - 15, 4.2);
      g.fillStyle = '#31332c';
      for (let bx = 20; bx < barrel - 12; bx += 8) g.fillRect(bx, -2.7, 5.4, 5.4);
      g.fillStyle = '#26281f';
      g.fillRect(barrel - 20, -3.4, 7, 6.8); // fume extractor
      g.fillStyle = '#1b1d19';
      g.fillRect(barrel - 7, -3.1, 7, 6.2); // muzzle brake
      g.fillStyle = 'rgba(200, 196, 180, 0.35)';
      g.fillRect(barrel - 5.6, -3.1, 1.3, 6.2);
      g.fillRect(barrel - 2.8, -3.1, 1.3, 6.2);
      // Coax MG
      g.fillStyle = '#171816';
      g.fillRect(13, 5.2, 13, 1.7);
    } else if (spec.turretStyle === 'autocannon') {
      g.beginPath();
      g.moveTo(-11, -halfH + 2);
      g.lineTo(4, -halfH);
      g.lineTo(11, -5);
      g.lineTo(11, 5);
      g.lineTo(4, halfH);
      g.lineTo(-11, halfH - 2);
      g.closePath();
      g.fillStyle = hull;
      g.fill();
      g.strokeStyle = '#12140f';
      g.lineWidth = 1.3;
      g.stroke();
      g.fillStyle = this.shade(hull, 0.74);
      g.fillRect(-11, halfH - 4.6, 22, 4.6);
      g.fillStyle = stripe;
      g.fillRect(-10, -halfH + 2.5, 2.8, (halfH - 2.5) * 2);
      g.fillStyle = '#232a30';
      g.fillRect(2, -halfH + 2, 5.4, 4);
      g.fillStyle = 'rgba(140, 190, 210, 0.5)';
      g.fillRect(6, -halfH + 2.8, 1.3, 2.4);
      g.fillStyle = this.shade(hull, 1.1);
      g.beginPath();
      g.arc(-4, halfH * 0.4, 3.6, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(14, 15, 12, 0.6)';
      g.stroke();
      // ATGM launcher box on the flank (Bradley TOW / Guarani-style)
      g.fillStyle = this.shade(hull, 0.84);
      g.fillRect(-6, halfH - 1.5, 13, 4.6);
      g.strokeRect(-6, halfH - 1.5, 13, 4.6);
      g.fillStyle = '#191b17';
      g.beginPath();
      g.arc(6.4, halfH + 0.8, 1.5, 0, Math.PI * 2);
      g.fill();
      // Autocannon with muzzle brake
      g.fillStyle = '#22241f';
      g.fillRect(9, -1.6, barrel - 9, 3.2);
      g.fillStyle = '#31332c';
      g.fillRect(16, -2.2, 5, 4.4);
      g.fillStyle = '#1b1d19';
      g.fillRect(barrel - 5, -2.4, 5, 4.8);
    } else {
      // Remote weapon station: armoured box, sensor ball, MG + ammo can
      g.fillStyle = this.shade(hull, 0.92);
      g.strokeStyle = '#12140f';
      g.lineWidth = 1.2;
      g.fillRect(-8, -halfH + 1, 15, (halfH - 1) * 2);
      g.strokeRect(-8, -halfH + 1, 15, (halfH - 1) * 2);
      g.fillStyle = stripe;
      g.fillRect(-8, -halfH + 1, 2.8, (halfH - 1) * 2);
      g.fillStyle = '#232a30';
      g.beginPath();
      g.arc(3, -halfH + 3.4, 2.9, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(140, 190, 210, 0.65)';
      g.beginPath();
      g.arc(4.2, -halfH + 3.4, 1.2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#5c5138';
      g.fillRect(-5, halfH - 5.4, 7, 4.6);
      g.fillStyle = '#1d1f1b';
      g.fillRect(5, -1.5, barrel - 5, 3);
      g.fillRect(barrel - 4, -2.1, 4, 4.2);
      g.fillStyle = '#31332c';
      g.fillRect(11, -2, 4.4, 4);
    }
    return sprite;
  }

  /** Rising damage smoke (+ flames when critical), drawn in local coords
   *  with origin at the fire source. Deterministic phases, no allocation. */
  private drawDamageSmokeFire(
    ctx: CanvasRenderingContext2D,
    time: number,
    seed: number,
    intensity: number,
    scale: number,
    detail: boolean
  ) {
    if (intensity <= 0.02) return;
    const puffs = detail ? 5 : 3;
    for (let i = 0; i < puffs; i++) {
      const phase = (time * (0.34 + intensity * 0.3) + this.hash01(seed + i * 37)) % 1;
      const sx = (this.hash01(seed + i * 53) - 0.5) * 10 * scale + phase * 17 * scale;
      const sy = -phase * (30 + intensity * 26) * scale;
      const r = (4 + phase * 11) * scale * (0.7 + intensity * 0.6);
      ctx.fillStyle = `rgba(46, 44, 42, ${(1 - phase) * (0.16 + intensity * 0.3)})`;
      this.blobPath(ctx, sx, sy, r, r * 0.82, seed + i * 91, 0.4);
      ctx.fill();
    }
    if (intensity > 0.52) {
      const fl = (intensity - 0.52) / 0.48;
      ctx.fillStyle = `rgba(234, 108, 24, ${0.22 * fl})`;
      ctx.beginPath();
      ctx.ellipse(0, -3 * scale, 13 * scale, 7 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      for (let i = 0; i < 3; i++) {
        const flick = 0.75 + Math.sin(time * 17 + seed + i * 2.4) * 0.25;
        const fx = (i - 1) * 5.2 * scale;
        const fh = (11 + fl * 12) * flick * scale;
        ctx.fillStyle = 'rgba(217, 92, 20, 0.88)';
        ctx.beginPath();
        ctx.moveTo(fx - 3.6 * scale, 0);
        ctx.quadraticCurveTo(fx - 1.4 * scale, -fh * 0.6, fx + Math.sin(time * 11 + i) * 2.4 * scale, -fh);
        ctx.quadraticCurveTo(fx + 2.2 * scale, -fh * 0.55, fx + 3.6 * scale, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(254, 211, 106, 0.92)';
        ctx.beginPath();
        ctx.moveTo(fx - 1.7 * scale, 0);
        ctx.quadraticCurveTo(fx, -fh * 0.42, fx + Math.sin(time * 13 + i) * 1.4 * scale, -fh * 0.62);
        ctx.quadraticCurveTo(fx + 1.4 * scale, -fh * 0.3, fx + 1.7 * scale, 0);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  private drawVehicle(
    ctx: CanvasRenderingContext2D,
    v: Vehicle,
    time: number,
    env: { wet: number; rain: number; night: number }
  ) {
    const spec = v.spec;
    const { len, wid, turretX, cls } = this.vehicleDims(spec);
    const detail = this.currentZoom >= 0.42;
    const hpRatio = Math.max(0, v.hp / spec.maxHp);
    const damageBucket = hpRatio < 0.35 ? 2 : hpRatio < 0.65 ? 1 : 0;

    // Animation state: distance phase drives wheels/tracks; turret slews
    // toward the engine's target angle instead of snapping; front wheels
    // steer with the hull's turn rate.
    let anim = this.vehicleAnim.get(v.id);
    if (!anim) {
      anim = { x: v.x, y: v.y, angle: v.angle, phase: 0, turret: v.turretAngle, steer: 0, seen: time };
      this.vehicleAnim.set(v.id, anim);
    }
    const dt = Math.min(0.1, Math.max(0, time - anim.seen));
    const moved = Math.hypot(v.x - anim.x, v.y - anim.y);
    if (moved < 60) anim.phase += moved;
    let dAng = v.angle - anim.angle;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const steerTarget = dt > 0.001 && v.isMoving ? Math.max(-0.42, Math.min(0.42, (dAng / dt) * 0.16)) : 0;
    anim.steer += (steerTarget - anim.steer) * Math.min(1, dt * 7);
    let dTur = v.turretAngle - anim.turret;
    while (dTur > Math.PI) dTur -= Math.PI * 2;
    while (dTur < -Math.PI) dTur += Math.PI * 2;
    const slew = (spec.turretStyle === 'tank' || spec.turretStyle === 'artillery' ? 1.7 : 3.4) * Math.max(dt, 1 / 60);
    anim.turret += Math.max(-slew, Math.min(slew, dTur));
    anim.x = v.x;
    anim.y = v.y;
    anim.angle = v.angle;
    anim.seen = time;
    if (this.vehicleAnim.size > 420) {
      for (const [id, a] of this.vehicleAnim) if (time - a.seen > 6) this.vehicleAnim.delete(id);
    }

    // Recoil: fireCooldown was just reset to the full period when it fired.
    const period = 1 / Math.max(0.05, spec.fireRate);
    const recoil =
      spec.turretStyle === 'tank' || spec.turretStyle === 'artillery' || spec.turretStyle === 'autocannon'
        ? Math.max(0, Math.min(1, (v.fireCooldown - (period - 0.14)) / 0.14))
        : 0;

    ctx.save();
    ctx.translate(v.x, v.y);
    if (v.selected) this.drawSelectionBrackets(ctx, len + 16, wid + 18);

    // Water: foam collar, bow wave and a widening wake astern
    if (v.inWater) {
      ctx.strokeStyle = 'rgba(190, 216, 220, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.58, wid * 0.72, v.angle, 0, Math.PI * 2);
      ctx.stroke();
      if (v.isMoving) {
        ctx.save();
        ctx.rotate(v.angle);
        for (let i = 0; i < 4; i++) {
          const ph = (time * 1.6 + i * 0.25) % 1;
          ctx.strokeStyle = `rgba(200, 226, 230, ${(1 - ph) * 0.5})`;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(-len * 0.4 - ph * 34, -wid * 0.3 - ph * 15);
          ctx.lineTo(-len * 0.52 - ph * 40, 0);
          ctx.lineTo(-len * 0.4 - ph * 34, wid * 0.3 + ph * 15);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(220, 238, 240, 0.75)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(len * 0.42, -wid * 0.34);
        ctx.quadraticCurveTo(len * 0.62, 0, len * 0.42, wid * 0.34);
        ctx.stroke();
        ctx.restore();
      }
    }

    // --- Sprite externo (Google Flow) -------------------------------------
    // Folha isométrica por direção substitui casco/torre/rodas procedurais
    // (a torre da folha é fixa no casco; o giro fino da torre só existe no
    // desenho procedural). Seleção, água, fumaça de dano, passageiros e
    // barra de HP continuam os mesmos. Sem folha: null e nada muda.
    const vehicleSprite =
      getLauncherSprite(
        v.faction,
        spec.id,
        v.angle,
        v.fireCooldown > 0.35 / Math.max(0.05, spec.fireRate)
      ) ??
      (spec.id === 'guarani' && hpRatio < 0.62
        ? getGuaraniDamageSprite(hpRatio < 0.35 ? 'fogo' : 'fumaca', v.angle) ??
          getVehicleSprite(v.faction, spec.id, v.angle)
        : getVehicleSprite(v.faction, spec.id, v.angle));
    if (vehicleSprite) {
      const bobY =
        v.isMoving && !v.inWater ? Math.sin(anim.phase * 0.55 + v.id) * 0.55 : 0;
      // Sombra de contato + projeção longa para SE (sol de noroeste)
      ctx.fillStyle = 'rgba(10, 11, 8, 0.34)';
      ctx.beginPath();
      ctx.ellipse(len * 0.16, wid * 0.34, len * 0.58, wid * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(10, 11, 8, 0.28)';
      ctx.beginPath();
      ctx.ellipse(0, wid * 0.3, len * 0.52, wid * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();
      drawSpriteFrame(ctx, vehicleSprite, 0, bobY, {
        width: (len + wid) * SPRITE_CONFIG.vehicleWidthFactor,
      });
      if (recoil > 0.45 && (spec.turretStyle === 'tank' || spec.turretStyle === 'artillery')) {
        const tipX = Math.cos(anim.turret) * len * 0.72;
        const tipY = Math.sin(anim.turret) * len * 0.4 - wid * 0.34;
        const fr = 7 + recoil * 9;
        ctx.fillStyle = 'rgba(245, 158, 11, 0.5)';
        ctx.beginPath();
        ctx.arc(tipX, tipY, fr, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.arc(tipX, tipY, fr * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      if (hpRatio < 0.62) {
        ctx.save();
        ctx.translate(v.x, v.y - 4);
        this.drawDamageSmokeFire(ctx, time, v.id * 131 + 7, (0.62 - hpRatio) / 0.62, 1, detail);
        ctx.restore();
      }
      if (v.passengerSquadIds.length > 0) {
        ctx.fillStyle = '#365e8c';
        ctx.fillRect(v.x + len * 0.28, v.y - wid * 0.5 - 15, 15, 13);
        ctx.strokeStyle = '#e5e0d0';
        ctx.lineWidth = 1;
        ctx.strokeRect(v.x + len * 0.28, v.y - wid * 0.5 - 15, 15, 13);
        ctx.fillStyle = '#f5f2e8';
        ctx.font = 'bold 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('10', v.x + len * 0.28 + 7.5, v.y - wid * 0.5 - 8.5);
      }
      if (v.hp < spec.maxHp || v.selected) {
        const color = v.team === 'player' ? '#5e88b8' : v.team === 'enemy' ? '#a84743' : '#b88b32';
        this.drawMiniBar(ctx, v.x, v.y - wid * 0.5 - 13, 40, hpRatio, color);
      }
      return;
    }

    ctx.rotate(v.angle);
    this.castShadowRect(ctx, -len * 0.5, -wid * 0.5, len, wid, cls === 'mbt' || cls === 'artillery' ? 15 : 12, v.angle, 0.46);

    // Dust / mud spray from the running gear, by surface and soil wetness
    if (v.isMoving && !v.inWater) {
      const paved = roadSurfaceAt(v.x, v.y) === 'paved';
      const wet = env.wet > 0.3;
      const count = detail ? 6 : 3;
      for (let i = 0; i < count; i++) {
        const phase = (time * (wet ? 2.6 : 1.9) + v.id * 0.37 + i / count) % 1;
        const side = i % 2 === 0 ? -1 : 1;
        const dx = -len * 0.42 - phase * (wet ? 22 : 30);
        const dy = side * (wid * 0.42 + phase * (wet ? 9 : 5)) + Math.sin(time * 7 + i * 2.1) * 1.6;
        if (wet) {
          ctx.fillStyle = `rgba(58, 42, 26, ${(1 - phase) * 0.75})`;
          ctx.beginPath();
          ctx.ellipse(dx, dy - phase * 7, 2.6 - phase, 1.8 - phase * 0.6, 0.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (!paved || phase < 0.5) {
          ctx.fillStyle = `rgba(140, 118, 86, ${(1 - phase) * (paved ? 0.14 : 0.3)})`;
          ctx.beginPath();
          ctx.arc(dx, dy, 3.4 + phase * 6, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Diesel exhaust puffs at the rear flank
      if (detail) {
        for (let i = 0; i < 2; i++) {
          const phase = (time * 2.4 + v.id * 0.21 + i * 0.5) % 1;
          ctx.fillStyle = `rgba(70, 68, 64, ${(1 - phase) * 0.3})`;
          ctx.beginPath();
          ctx.arc(-len * 0.5 - phase * 12, wid * 0.36 + phase * 3, 2 + phase * 3.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Headlight beams at dusk/night (and a whisper in heavy rain)
    const beam = Math.max(env.night, env.rain > 0.55 ? 0.35 : 0);
    if (beam > 0.04 && hpRatio > 0.05) {
      for (const side of [-1, 1]) {
        const ly = side * (wid * 0.5 - 4.6);
        const grad = ctx.createLinearGradient(len * 0.5, ly, len * 0.5 + 74, ly);
        grad.addColorStop(0, `rgba(255, 232, 160, ${0.3 * beam})`);
        grad.addColorStop(1, 'rgba(255, 232, 160, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(len * 0.5 - 2, ly - 2);
        ctx.lineTo(len * 0.5 + 74, ly - 15);
        ctx.lineTo(len * 0.5 + 74, ly + 15);
        ctx.lineTo(len * 0.5 - 2, ly + 2);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = `rgba(255, 244, 190, ${0.55 + 0.45 * beam})`;
        ctx.beginPath();
        ctx.arc(len * 0.5 - 1.6, ly, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(220, 70, 55, 0.85)';
      ctx.fillRect(-len * 0.5 - 0.6, -wid * 0.5 + 3.2, 2, 3);
      ctx.fillRect(-len * 0.5 - 0.6, wid * 0.5 - 6.2, 2, 3);
    }

    // Hull bob over rough ground
    if (v.isMoving && !v.inWater) ctx.translate(0, Math.sin(anim.phase * 0.55 + v.id) * 0.55);

    // Running gear: animated tracks or steered, tread-marked wheels
    if (spec.wheels === 0) {
      for (const side of [-1, 1]) {
        const ty = side < 0 ? -wid * 0.5 - 2.5 : wid * 0.5 - 4.5;
        ctx.fillStyle = '#191a17';
        ctx.strokeStyle = '#0c0d0b';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(-len * 0.52, ty, len * 1.04, 7, 3.4);
        ctx.fill();
        ctx.stroke();
        // Track pads scrolling with distance travelled
        ctx.fillStyle = '#34362f';
        const off = anim.phase % 5.4;
        for (let tx = -len * 0.52 - 5.4 + off; tx < len * 0.52; tx += 5.4) {
          ctx.fillRect(tx, ty + 0.8, 2.5, 5.4);
        }
        // Road wheels peeking inside the track band
        if (detail) {
          ctx.fillStyle = '#26281f';
          for (let i = 0; i < 6; i++) {
            const wx = -len * 0.4 + (i / 5) * len * 0.8;
            ctx.beginPath();
            ctx.arc(wx, ty + 3.5, 2.7, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#3d4036';
            ctx.beginPath();
            ctx.arc(wx, ty + 3.5, 1.1, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#26281f';
          }
        }
        if (damageBucket >= 2 && side > 0) {
          ctx.fillStyle = 'rgba(20, 16, 12, 0.65)';
          ctx.fillRect(-6, ty - 1, 17, 9);
        }
      }
    } else {
      const pairs = spec.wheels / 2;
      const wheelR = cls === 'pickup' ? 5.6 : 6.4;
      for (let i = 0; i < pairs; i++) {
        const wx = pairs === 1 ? 0 : -len * 0.36 + (i / (pairs - 1)) * len * 0.72;
        const isFront = i === pairs - 1;
        for (const side of [-1, 1]) {
          const wy = side * (wid * 0.5 - 1.2);
          ctx.save();
          ctx.translate(wx, wy);
          if (isFront) ctx.rotate(anim.steer);
          ctx.fillStyle = '#161716';
          ctx.strokeStyle = '#0a0b0a';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(-wheelR, -3.1, wheelR * 2, 6.2, 2.6);
          ctx.fill();
          ctx.stroke();
          // Tread marks scrolling over the tyre + hub
          ctx.fillStyle = '#33352f';
          const off = anim.phase % 4.2;
          for (let tx = -wheelR - 4.2 + off; tx < wheelR; tx += 4.2) ctx.fillRect(tx, -3.1, 1.9, 6.2);
          ctx.fillStyle = this.shade(spec.hullColor, 0.75);
          ctx.beginPath();
          ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
          ctx.fill();
          if (env.wet > 0.3) {
            ctx.fillStyle = 'rgba(74, 56, 36, 0.65)';
            ctx.beginPath();
            ctx.ellipse(0, side * 2.4, wheelR * 0.8, 1.7, 0, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }

    // Hull sprite
    const hullSprite = this.getVehicleHullSprite(spec, v.team, v.faction, damageBucket);
    ctx.drawImage(
      hullSprite.canvas,
      -hullSprite.ox,
      -hullSprite.oy,
      hullSprite.canvas.width / 2,
      hullSprite.canvas.height / 2
    );
    if (v.inWater) {
      ctx.fillStyle = 'rgba(52, 84, 92, 0.34)';
      ctx.beginPath();
      ctx.ellipse(0, 0, len * 0.52, wid * 0.56, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Whip antenna + waving faction flag (detail zoom only)
    if (detail) {
      const sway = Math.sin(time * 3.1 + v.id * 1.7) * 2.2 + (v.isMoving ? -3 : 0);
      ctx.strokeStyle = 'rgba(190, 194, 186, 0.7)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-len * 0.4, -wid * 0.36);
      ctx.quadraticCurveTo(-len * 0.52, -wid * 0.52, -len * 0.56 + sway, -wid * 0.72);
      ctx.stroke();
      const [flagA, flagB] = this.factionMarkColors(v.faction);
      const fx = -len * 0.56 + sway;
      const fy = -wid * 0.72;
      const wave = Math.sin(time * 9 + v.id * 2.3) * 1.7;
      ctx.fillStyle = flagA;
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.quadraticCurveTo(fx - 5, fy + wave, fx - 10.5, fy + 1.6 + wave * 0.6);
      ctx.lineTo(fx - 10.5, fy + 6.4 + wave * 0.6);
      ctx.quadraticCurveTo(fx - 5, fy + 5.4 + wave, fx, fy + 5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = flagB;
      ctx.fillRect(fx - 10.5, fy + 3.4 + wave * 0.6, 10.5, 1.5);
    }

    // Turret: shadow rakes SE across the deck, then the sprite slewed and
    // kicked back by recoil; muzzle flash on the big guns.
    ctx.save();
    ctx.translate(turretX, 0);
    ctx.rotate(anim.turret - v.angle);
    this.castShadowBlob(ctx, 0, 0, 13, 10, 8, v.id * 13 + 5, 0.42, anim.turret);
    ctx.translate(-recoil * (cls === 'artillery' ? 4.4 : 3.2), 0);
    if (cls === 'pickup') {
      // Pedestal heavy MG + gunner behind the sandbags
      ctx.fillStyle = '#3a3d34';
      ctx.beginPath();
      ctx.arc(-2, 0, 4.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4c5741';
      ctx.beginPath();
      ctx.arc(-5.5, 0, 3.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c9a17c';
      ctx.beginPath();
      ctx.arc(-5.5, 0, 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5c2c28';
      ctx.beginPath();
      ctx.arc(-6.2, 0, 2.5, Math.PI * 0.6, Math.PI * 1.5);
      ctx.fill();
      ctx.fillStyle = '#1d1f1b';
      ctx.fillRect(-1, -1.7, 21, 3.4);
      ctx.fillRect(17, -2.4, 4.4, 4.8);
      ctx.fillStyle = '#6f5c30';
      ctx.fillRect(-3, 3.2, 5.4, 3.6);
      ctx.strokeStyle = '#2c2e28';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-1, 0);
      ctx.lineTo(-4.4, -3);
      ctx.moveTo(-1, 0);
      ctx.lineTo(-4.4, 3);
      ctx.stroke();
    } else {
      const turret = this.getVehicleTurretSprite(spec, v.team);
      ctx.drawImage(turret.canvas, -turret.ox, -turret.oy, turret.canvas.width / 2, turret.canvas.height / 2);
      if (recoil > 0.45 && (spec.turretStyle === 'tank' || spec.turretStyle === 'artillery')) {
        const tip = turret.barrelTip + 2;
        const fr = 7 + recoil * 9;
        ctx.fillStyle = 'rgba(245, 158, 11, 0.5)';
        ctx.beginPath();
        ctx.arc(tip, 0, fr, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath();
        ctx.moveTo(tip - 3, -fr * 0.34);
        ctx.lineTo(tip + fr * 1.5, 0);
        ctx.lineTo(tip - 3, fr * 0.34);
        ctx.lineTo(tip + fr * 0.3, 0);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
    ctx.restore();

    // Damage smoke/fire rises in world space, not hull space
    if (hpRatio < 0.62) {
      ctx.save();
      ctx.translate(v.x, v.y - 4);
      this.drawDamageSmokeFire(ctx, time, v.id * 131 + 7, (0.62 - hpRatio) / 0.62, 1, detail);
      ctx.restore();
    }

    if (v.passengerSquadIds.length > 0) {
      ctx.fillStyle = '#365e8c';
      ctx.fillRect(v.x + len * 0.28, v.y - wid * 0.5 - 15, 15, 13);
      ctx.strokeStyle = '#e5e0d0';
      ctx.lineWidth = 1;
      ctx.strokeRect(v.x + len * 0.28, v.y - wid * 0.5 - 15, 15, 13);
      ctx.fillStyle = '#f5f2e8';
      ctx.font = 'bold 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('10', v.x + len * 0.28 + 7.5, v.y - wid * 0.5 - 8.5);
    }
    if (v.hp < spec.maxHp || v.selected) {
      const color = v.team === 'player' ? '#5e88b8' : v.team === 'enemy' ? '#a84743' : '#b88b32';
      this.drawMiniBar(ctx, v.x, v.y - wid * 0.5 - 13, 40, hpRatio, color);
    }
  }

  /** Burnt-out wreck left where a vehicle died: scorched hull, turret
   *  slewed askew, fire early then smouldering smoke, fading at the end. */
  private drawVehicleWreck(
    ctx: CanvasRenderingContext2D,
    wreck: { spec: Vehicle['spec']; team: Vehicle['team']; faction: Vehicle['faction']; x: number; y: number; angle: number; turretAngle: number; age: number; maxAge: number; id: number },
    time: number
  ) {
    const { len, wid, turretX, cls } = this.vehicleDims(wreck.spec);
    const fade = Math.min(1, Math.max(0, (wreck.maxAge - wreck.age) / 12));
    if (wreck.spec.id === 'guarani') {
      const wreckSprite = getGuaraniDamageSprite('destruido', wreck.angle);
      if (wreckSprite) {
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(wreck.x, wreck.y);
        ctx.fillStyle = 'rgba(22,18,14,0.55)';
        this.blobPath(ctx, 3, 4, len * 0.54, wid * 0.62, wreck.id * 17 + 3, 0.4);
        ctx.fill();
        drawSpriteFrame(ctx, wreckSprite, 0, 0, {
          width: (len + wid) * SPRITE_CONFIG.vehicleWidthFactor,
        });
        ctx.restore();
        const intensityW = wreck.age < 9 ? 0.95 : Math.max(0.16, 0.6 - wreck.age / 90);
        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(wreck.x, wreck.y - 4);
        this.drawDamageSmokeFire(ctx, time, wreck.id * 149 + 11, intensityW, 0.95, this.currentZoom >= 0.42);
        ctx.restore();
        return;
      }
    }
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.translate(wreck.x, wreck.y);
    // Scorched earth under the hull
    ctx.fillStyle = 'rgba(22, 18, 14, 0.55)';
    this.blobPath(ctx, 3, 4, len * 0.54, wid * 0.62, wreck.id * 17 + 3, 0.4);
    ctx.fill();
    ctx.rotate(wreck.angle + Math.sin(wreck.id * 3.7) * 0.06);
    this.castShadowRect(ctx, -len * 0.5, -wid * 0.5, len, wid, 9, wreck.angle, 0.4);
    // Dead running gear
    ctx.fillStyle = '#141513';
    if (wreck.spec.wheels === 0) {
      ctx.fillRect(-len * 0.52, -wid * 0.5 - 2.5, len * 1.04, 7);
      ctx.fillRect(-len * 0.52, wid * 0.5 - 4.5, len * 1.04, 7);
    } else {
      const pairs = wreck.spec.wheels / 2;
      for (let i = 0; i < pairs; i++) {
        const wx = pairs === 1 ? 0 : -len * 0.36 + (i / (pairs - 1)) * len * 0.72;
        ctx.beginPath();
        ctx.roundRect(wx - 6, -wid * 0.5 - 4.2, 12, 6.2, 2.6);
        ctx.roundRect(wx - 6, wid * 0.5 - 2, 12, 6.2, 2.6);
        ctx.fill();
      }
    }
    const hullSprite = this.getVehicleHullSprite(wreck.spec, wreck.team, wreck.faction, 2);
    ctx.drawImage(hullSprite.canvas, -hullSprite.ox, -hullSprite.oy, hullSprite.canvas.width / 2, hullSprite.canvas.height / 2);
    // Burnt-black overlay, heavier toward the engine deck
    const burn = ctx.createLinearGradient(-len * 0.5, 0, len * 0.5, 0);
    burn.addColorStop(0, 'rgba(16, 13, 10, 0.78)');
    burn.addColorStop(0.55, 'rgba(16, 13, 10, 0.55)');
    burn.addColorStop(1, 'rgba(16, 13, 10, 0.34)');
    ctx.fillStyle = burn;
    this.hullPath(ctx, len, wid, cls);
    ctx.fill();
    if (cls !== 'pickup') {
      ctx.save();
      ctx.translate(turretX, 1.5);
      ctx.rotate(wreck.turretAngle - wreck.angle + 0.55 + Math.sin(wreck.id * 5.1) * 0.3);
      const turret = this.getVehicleTurretSprite(wreck.spec, wreck.team);
      ctx.drawImage(turret.canvas, -turret.ox, -turret.oy, turret.canvas.width / 2, turret.canvas.height / 2);
      ctx.fillStyle = 'rgba(16, 13, 10, 0.6)';
      ctx.beginPath();
      ctx.ellipse(0, 0, wid * 0.4, wid * 0.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    // Fire for the first seconds, then a long smoulder
    const intensity = wreck.age < 9 ? 0.95 : Math.max(0.16, 0.6 - wreck.age / 90);
    ctx.save();
    ctx.globalAlpha = fade;
    ctx.translate(wreck.x, wreck.y - 4);
    this.drawDamageSmokeFire(ctx, time, wreck.id * 149 + 11, intensity, 0.95, this.currentZoom >= 0.42);
    ctx.restore();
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
          const len = 17 + h01(i * 13) * 4;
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
        this.castShadowBlob(g, -2, -11, 15, 11, 28, seed, 0.44);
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
        g.moveTo(-1.1, 12);
        g.lineTo(0.2, -7);
        g.lineTo(3.6, -7);
        g.lineTo(5.1, 12);
        g.closePath();
        g.fill();
        g.fillStyle = '#77552f';
        g.fillRect(-1.1, -6, 1.9, 18);
        g.fillStyle = 'rgba(30, 20, 12, 0.55)';
        g.fillRect(3.4, -5, 1.4, 17);
        g.strokeStyle = '#3d2a18';
        g.lineWidth = 2.2;
        g.beginPath();
        for (const [bx, by] of [[-10, -12], [8, -13], [-13, -3], [11, -4], [0, -17]] as const) {
          g.moveTo(1.8, -6);
          g.quadraticCurveTo(bx * 0.45, by * 0.62, bx, by - 4);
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
          [5, -5, 12, 9],
          [-8, -8, 11, 8.5],
          [7, -15, 10.5, 8],
          [-6, -18, 11, 8.5],
          [0, -12, 13, 10],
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
          const ly = -12 + Math.sin(a) * rr * 10.5;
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
        g.arc(-2, -12, 14.2, Math.PI * 0.92, Math.PI * 1.62);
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
    // Canopy stays clearly smaller than a house footprint (~66 wide).
    const s = scale * TREE_DRAW_FACTOR;
    const size = TREE_SPRITE_SIZE * s;
    ctx.drawImage(sprite, x - 52 * s, y - 58 * s, size, size);
  }

  // ---------------------------------------------------------------------------
  // Round I: projectiles, FPV drones, aircraft and war effects.
  // Tracers glow in layers (no shadowBlur), rockets trail smoke, shells read
  // as shells; aircraft bodies are cached 2x sprites per type with a matching
  // silhouette sprite for the displaced ground shadow; prop/rotor discs,
  // contrails, nav lights, banking and damage smoke stay dynamic.
  // ---------------------------------------------------------------------------
  private drawProjectile(ctx: CanvasRenderingContext2D, pr: Projectile, time: number, rainIntensity = 0) {
    ctx.save();
    const angle = Math.atan2(pr.vy, pr.vx);
    if (pr.kind === 'fpv') {
      const droneSprite = getDroneSprite(pr.team === 'rebel' ? 'rebel' : 'brasil', angle);
      if (droneSprite) {
        ctx.fillStyle = 'rgba(10,11,8,0.30)';
        ctx.beginPath();
        ctx.ellipse(pr.x + 7, pr.y + 13, 13, 5, 0, 0, Math.PI * 2);
        ctx.fill();
        drawSpriteFrame(ctx, droneSprite, pr.x, pr.y + 8, { width: 34 });
        ctx.fillStyle = pr.team === 'player' ? '#4b729c' : pr.team === 'enemy' ? '#9c413d' : '#a87028';
        ctx.beginPath();
        ctx.arc(pr.x, pr.y - 9, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        this.drawFpvBody(ctx, pr.x, pr.y, angle, time, pr.id, pr.team === 'player' ? '#4b729c' : pr.team === 'enemy' ? '#9c413d' : '#a87028', '#3b4232');
      }
      ctx.restore();
      return;
    }

    if (pr.kind === 'tracer_mg' || pr.kind === 'bullet' || pr.kind === 'sniper') {
      const tailLen = pr.kind === 'sniper' ? 30 : pr.kind === 'tracer_mg' ? 21 : 15;
      const tailX = pr.x - Math.cos(angle) * tailLen;
      const tailY = pr.y - Math.sin(angle) * tailLen;
      ctx.lineCap = 'round';
      // Outer glow bloom (brighter in rain/mist), hot mid, white core
      ctx.strokeStyle = `rgba(255, 150, 50, ${0.13 + 0.22 * rainIntensity})`;
      ctx.lineWidth = pr.kind === 'sniper' ? 6 : 5;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();
      ctx.strokeStyle = pr.team === 'player' ? 'rgba(245, 158, 11, 0.85)' : 'rgba(234, 88, 12, 0.85)';
      ctx.lineWidth = pr.kind === 'sniper' ? 2.6 : 2;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo(tailX, tailY);
      ctx.stroke();
      ctx.strokeStyle = '#fff7d6';
      ctx.lineWidth = pr.kind === 'sniper' ? 1.3 : 1;
      ctx.beginPath();
      ctx.moveTo(pr.x, pr.y);
      ctx.lineTo(pr.x - Math.cos(angle) * tailLen * 0.55, pr.y - Math.sin(angle) * tailLen * 0.55);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 240, 190, 0.95)';
      ctx.beginPath();
      ctx.arc(pr.x, pr.y, pr.kind === 'sniper' ? 1.9 : 1.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (pr.kind === 'rocket' || pr.kind === 'aa_missile') {
      // Smoke trail: puffs laid along the recent path, widening astern
      for (let i = 1; i <= 5; i++) {
        const back = i * 11;
        const px = pr.x - Math.cos(angle) * back;
        const py = pr.y - Math.sin(angle) * back + Math.sin(time * 22 + i * 1.8 + pr.id) * i * 0.55;
        ctx.fillStyle = `rgba(178, 176, 170, ${0.34 - i * 0.05})`;
        ctx.beginPath();
        ctx.arc(px, py, 2.2 + i * 1.25, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.translate(pr.x, pr.y);
      ctx.rotate(angle);
      // Exhaust flame cone, flickering
      const fl = 11 + Math.sin(time * 46 + pr.id * 3) * 3;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.55)';
      ctx.beginPath();
      ctx.moveTo(-6, -2.6);
      ctx.lineTo(-6 - fl, 0);
      ctx.lineTo(-6, 2.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.moveTo(-6, -1.4);
      ctx.lineTo(-6 - fl * 0.55, 0);
      ctx.lineTo(-6, 1.4);
      ctx.closePath();
      ctx.fill();
      // Body, warhead band, fins
      ctx.fillStyle = pr.kind === 'aa_missile' ? '#c9c4b2' : '#5c6148';
      ctx.strokeStyle = '#161814';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(4, -2.5);
      ctx.lineTo(-7, -2.5);
      ctx.lineTo(-7, 2.5);
      ctx.lineTo(4, 2.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pr.kind === 'aa_missile' ? '#b8862e' : '#9c413d';
      ctx.fillRect(1.5, -2.5, 2.6, 5);
      ctx.fillStyle = '#3c3f36';
      ctx.beginPath();
      ctx.moveTo(-7, -2.2);
      ctx.lineTo(-10.5, -5.4);
      ctx.lineTo(-8.6, -1);
      ctx.closePath();
      ctx.moveTo(-7, 2.2);
      ctx.lineTo(-10.5, 5.4);
      ctx.lineTo(-8.6, 1);
      ctx.closePath();
      ctx.fill();
    } else {
      // Shell / mortar bomb: oriented body, tracer base glow, mortar fins
      ctx.translate(pr.x, pr.y);
      ctx.rotate(angle);
      const big = pr.kind === 'mortar';
      ctx.fillStyle = 'rgba(255, 170, 60, 0.4)';
      ctx.beginPath();
      ctx.arc(-(big ? 7 : 6), 0, big ? 4.6 : 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = big ? '#4a5240' : '#3e4238';
      ctx.strokeStyle = '#141612';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(big ? 8 : 9, 0);
      ctx.quadraticCurveTo(big ? 3 : 4, big ? -3.6 : -2.9, big ? -5 : -6, big ? -2.6 : -2.4);
      ctx.lineTo(big ? -5 : -6, big ? 2.6 : 2.4);
      ctx.quadraticCurveTo(big ? 3 : 4, big ? 3.6 : 2.9, big ? 8 : 9, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#b8862e';
      ctx.fillRect(big ? 2.6 : 3.4, big ? -3.2 : -2.6, 2, big ? 6.4 : 5.2);
      if (big) {
        ctx.fillStyle = '#2e332a';
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(-5, side * 1.6);
          ctx.lineTo(-9.5, side * 5);
          ctx.lineTo(-7.4, side * 0.8);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  /** Shared FPV quadcopter body: X frame, 4 counter-rotating prop discs with
   *  visible blades, camera lens up front, warhead/battery, V antennas,
   *  blinking team LED and a displaced ground shadow. */
  private drawFpvBody(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    time: number,
    seed: number,
    accent: string,
    bodyColor: string
  ) {
    // Ground shadow, offset SE like everything else under the same sun
    ctx.save();
    ctx.translate(x + 13, y + 16);
    ctx.rotate(angle);
    ctx.fillStyle = 'rgba(10, 10, 8, 0.32)';
    ctx.strokeStyle = 'rgba(10, 10, 8, 0.32)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-8, -8);
    ctx.lineTo(8, 8);
    ctx.moveTo(-8, 8);
    ctx.lineTo(8, -8);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(0, 0, 6, 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    // Arms
    ctx.strokeStyle = '#141612';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-8, -8);
    ctx.lineTo(8, 8);
    ctx.moveTo(-8, 8);
    ctx.lineTo(8, -8);
    ctx.stroke();
    // Prop discs + blades (diagonal pairs counter-rotate)
    const motors: Array<[number, number, number]> = [
      [-8, -8, 1],
      [8, -8, -1],
      [-8, 8, -1],
      [8, 8, 1],
    ];
    for (const [mx, my, dir] of motors) {
      ctx.fillStyle = 'rgba(214, 218, 210, 0.16)';
      ctx.beginPath();
      ctx.arc(mx, my, 5.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(224, 228, 220, 0.55)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(mx, my, 5.4, 0, Math.PI * 2);
      ctx.stroke();
      const ba = time * 42 * dir + seed;
      ctx.strokeStyle = 'rgba(30, 32, 28, 0.85)';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(mx + Math.cos(ba) * 5.2, my + Math.sin(ba) * 5.2);
      ctx.lineTo(mx - Math.cos(ba) * 5.2, my - Math.sin(ba) * 5.2);
      ctx.stroke();
      ctx.fillStyle = '#22241f';
      ctx.beginPath();
      ctx.arc(mx, my, 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
    // Frame plate, battery, warhead band
    ctx.fillStyle = bodyColor;
    ctx.strokeStyle = '#101210';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-6.5, -3.6, 13, 7.2, 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#26281f';
    ctx.fillRect(-6, -2.2, 6.4, 4.4);
    ctx.fillStyle = accent;
    ctx.fillRect(1.8, -3.1, 3.4, 6.2);
    // Camera pod + lens glint at the nose
    ctx.fillStyle = '#1b1e22';
    ctx.beginPath();
    ctx.arc(7.6, 0, 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3d6a8a';
    ctx.beginPath();
    ctx.arc(8.6, 0, 1.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(230, 246, 255, 0.9)';
    ctx.beginPath();
    ctx.arc(9.2, -0.7, 0.65, 0, Math.PI * 2);
    ctx.fill();
    // V antennas astern + blinking LED
    ctx.strokeStyle = 'rgba(24, 26, 22, 0.9)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-6.5, -1.6);
    ctx.lineTo(-11, -5);
    ctx.moveTo(-6.5, 1.6);
    ctx.lineTo(-11, 5);
    ctx.stroke();
    if (Math.sin(time * 7 + seed * 2.1) > 0.25) {
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(-4.6, 0, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawFpvDrone(ctx: CanvasRenderingContext2D, drone: FpvDrone, time: number) {
    const angle = Math.atan2(drone.vy, drone.vx);
    // Terminal camera reticle / lost-signal tag
    if (drone.terminal) {
      ctx.save();
      ctx.strokeStyle = 'rgba(222, 196, 114, 0.75)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(drone.targetX, drone.targetY, 14, 0, Math.PI * 2);
      ctx.moveTo(drone.targetX - 19, drone.targetY);
      ctx.lineTo(drone.targetX - 9, drone.targetY);
      ctx.moveTo(drone.targetX + 9, drone.targetY);
      ctx.lineTo(drone.targetX + 19, drone.targetY);
      ctx.moveTo(drone.targetX, drone.targetY - 19);
      ctx.lineTo(drone.targetX, drone.targetY - 9);
      ctx.moveTo(drone.targetX, drone.targetY + 9);
      ctx.lineTo(drone.targetX, drone.targetY + 19);
      ctx.stroke();
      ctx.fillStyle = 'rgba(20, 22, 18, 0.82)';
      ctx.fillRect(drone.x - 21, drone.y - 26, 42, 11);
      ctx.fillStyle = '#e7dec0';
      ctx.font = 'bold 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('CAM FPV', drone.x, drone.y - 20);
      ctx.restore();
    } else if (drone.lostLock) {
      ctx.save();
      ctx.fillStyle = 'rgba(92, 34, 30, 0.88)';
      ctx.fillRect(drone.x - 26, drone.y - 26, 52, 11);
      ctx.fillStyle = '#f3d7d4';
      ctx.font = 'bold 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('SEM SINAL', drone.x, drone.y - 20);
      ctx.restore();
    }
    // Unstable airframe wobbles; a diving drone pitches into the target
    const wobble = drone.unstable ? Math.sin(time * 19 + drone.id * 3) * 0.16 : Math.sin(time * 6 + drone.id) * 0.03;
    // Sprite externo (folha de drones do Flow): nação = célula fpv,
    // rebelde = fpv_rebelde. Sombra no chão deslocada p/ SE como no
    // procedural; sem folha, o corpo procedural assume.
    const droneSprite = getDroneSprite(drone.faction, angle);
    if (droneSprite) {
      ctx.save();
      ctx.fillStyle = 'rgba(10, 10, 8, 0.30)';
      ctx.beginPath();
      ctx.ellipse(drone.x + 13, drone.y + 16, DRONE_SPRITE_WIDTH * 0.42, DRONE_SPRITE_WIDTH * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.translate(drone.x, drone.y);
      ctx.rotate(wobble);
      drawSpriteFrame(ctx, droneSprite, 0, 0, { width: DRONE_SPRITE_WIDTH });
      ctx.restore();
    } else {
      this.drawFpvBody(ctx, drone.x, drone.y, angle + wobble, time, drone.id, drone.accentColor, drone.color);
    }
    if (drone.hp < drone.maxHp) {
      this.drawMiniBar(ctx, drone.x, drone.y - 17, 24, drone.hp / drone.maxHp, '#b8a056');
    }
  }

  private aircraftClass(spec: RTSGameEngine['aircraft'][number]['spec']): string {
    if (spec.kind === 'heli_attack' || spec.kind === 'heli_transport') return 'heli';
    if (spec.id === 'super_tucano') return 'prop';
    if (spec.id === 'gripen') return 'delta';
    if (spec.kind === 'supply') return 'transport';
    if (spec.kind === 'radar') return 'radar';
    return 'strike';
  }

  private aircraftDims(spec: RTSGameEngine['aircraft'][number]['spec']): { len: number; span: number; cls: string } {
    const cls = this.aircraftClass(spec);
    return { ...aircraftVisualDims(cls), cls };
  }

  /** Cached aircraft body (or its all-dark silhouette for the ground shadow). */
  private getAircraftSprite(
    spec: RTSGameEngine['aircraft'][number]['spec'],
    team: string,
    silhouette: boolean
  ): { canvas: HTMLCanvasElement; ox: number; oy: number } {
    const key = `${spec.id}:${team}:${silhouette ? 'shadow' : 'body'}`;
    const cached = this.aircraftSpriteCache.get(key);
    if (cached) return cached;
    const { len, span, cls } = this.aircraftDims(spec);
    const SS = 2;
    const pad = 8;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((len + pad * 2) * SS);
    canvas.height = Math.ceil((span + pad * 2) * SS);
    const sprite = { canvas, ox: len * 0.5 + pad, oy: span * 0.5 + pad };
    this.aircraftSpriteCache.set(key, sprite);
    const g = canvas.getContext('2d');
    if (!g) return sprite;
    g.scale(SS, SS);
    g.translate(sprite.ox, sprite.oy);
    const hl = len * 0.5;
    const hs = span * 0.5;
    const base = silhouette ? '#0d0e0b' : spec.color;
    const dark = silhouette ? '#0d0e0b' : this.shade(spec.color, 0.72);
    const light = silhouette ? '#0d0e0b' : this.shade(spec.color, 1.18);
    const stripe = silhouette ? '#0d0e0b' : team === 'player' ? '#4a729c' : '#9c3e3a';
    const glass = silhouette ? '#0d0e0b' : '#22303c';
    const outline = silhouette ? 'rgba(0,0,0,0)' : '#141612';
    g.lineWidth = 1.3;
    g.strokeStyle = outline;

    const wing = (x0: number, sweep: number, chord: number, tipChord: number) => {
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(x0, side * 4);
        g.lineTo(x0 - sweep, side * hs);
        g.lineTo(x0 - sweep - tipChord, side * hs);
        g.lineTo(x0 - chord, side * 4);
        g.closePath();
        g.fillStyle = side < 0 ? light : dark;
        g.fill();
        g.stroke();
      }
    };
    const tailplane = (x0: number, reach: number, chord: number) => {
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(x0, side * 3);
        g.lineTo(x0 - chord * 0.55, side * reach);
        g.lineTo(x0 - chord, side * reach);
        g.lineTo(x0 - chord, side * 3);
        g.closePath();
        g.fillStyle = side < 0 ? light : dark;
        g.fill();
        g.stroke();
      }
    };
    const fuselage = (noseX: number, tailX: number, w: number) => {
      g.beginPath();
      g.moveTo(noseX, 0);
      g.quadraticCurveTo(noseX - len * 0.18, -w, -len * 0.08, -w);
      g.lineTo(tailX + 6, -w * 0.62);
      g.lineTo(tailX, -w * 0.4);
      g.lineTo(tailX, w * 0.4);
      g.lineTo(tailX + 6, w * 0.62);
      g.lineTo(-len * 0.08, w);
      g.quadraticCurveTo(noseX - len * 0.18, w, noseX, 0);
      g.closePath();
      g.fillStyle = base;
      g.fill();
      g.stroke();
      if (!silhouette) {
        g.fillStyle = 'rgba(238, 222, 182, 0.16)';
        g.beginPath();
        g.ellipse(len * 0.08, -w * 0.42, len * 0.3, w * 0.34, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(12, 13, 10, 0.22)';
        g.beginPath();
        g.ellipse(0, w * 0.55, len * 0.34, w * 0.4, 0, 0, Math.PI * 2);
        g.fill();
      }
    };
    const canopy = (cx: number, rx: number, ry: number) => {
      g.fillStyle = glass;
      g.beginPath();
      g.ellipse(cx, 0, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
      if (!silhouette) {
        g.fillStyle = 'rgba(190, 222, 238, 0.5)';
        g.beginPath();
        g.ellipse(cx + rx * 0.3, -ry * 0.35, rx * 0.42, ry * 0.34, -0.3, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = 'rgba(14, 16, 14, 0.7)';
        g.lineWidth = 0.9;
        g.beginPath();
        g.moveTo(cx - rx * 0.2, -ry);
        g.lineTo(cx - rx * 0.2, ry);
        g.stroke();
        g.lineWidth = 1.3;
        g.strokeStyle = outline;
      }
    };
    const roundels = (x: number, yOff: number, r: number) => {
      if (silhouette) return;
      for (const side of [-1, 1]) {
        g.fillStyle = stripe;
        g.beginPath();
        g.arc(x, side * yOff, r, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#e8e2d0';
        g.beginPath();
        g.arc(x, side * yOff, r * 0.45, 0, Math.PI * 2);
        g.fill();
      }
    };

    if (cls === 'prop') {
      // A-29 Super Tucano: straight wing, tandem canopy, underwing stores
      wing(4, 3, 15, 9);
      tailplane(-hl + 13, hs * 0.42, 10);
      fuselage(hl - 4, -hl, 7.5);
      canopy(hl * 0.34, 13, 4.6);
      g.fillStyle = dark;
      g.fillRect(hl - 9, -3.4, 6, 6.8); // engine cowling
      if (!silhouette) {
        g.fillStyle = '#3c4038';
        for (const side of [-1, 1]) {
          g.beginPath();
          g.roundRect(-3, side * hs * 0.52 - 2.6, 15, 5.2, 2.4);
          g.roundRect(-3, side * hs * 0.78 - 2.6, 13, 5.2, 2.4);
          g.fill();
        }
        g.fillStyle = stripe;
        g.fillRect(-hl + 6, -5.4, 4, 10.8);
      }
      roundels(-2, hs * 0.66, 4.4);
    } else if (cls === 'delta') {
      // F-39 Gripen: delta wing + canards, single fin, grey scheme
      wing(2, 20, 34, 7);
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(hl * 0.52, side * 4);
        g.lineTo(hl * 0.34, side * hs * 0.52);
        g.lineTo(hl * 0.24, side * hs * 0.52);
        g.lineTo(hl * 0.34, side * 4);
        g.closePath();
        g.fillStyle = side < 0 ? light : dark;
        g.fill();
        g.stroke();
      }
      fuselage(hl, -hl, 7);
      canopy(hl * 0.48, 11, 4.2);
      g.fillStyle = dark;
      g.beginPath();
      g.moveTo(-hl + 16, -2.4);
      g.lineTo(-hl + 4, -2.4);
      g.lineTo(-hl + 8, 2.4);
      g.lineTo(-hl + 16, 2.4);
      g.closePath();
      g.fill();
      if (!silhouette) {
        g.fillStyle = stripe;
        g.fillRect(-hl + 18, -5.6, 3.6, 11.2);
        g.fillStyle = '#454c52';
        for (const side of [-1, 1]) {
          g.beginPath();
          g.roundRect(-8, side * hs * 0.6 - 2.4, 16, 4.8, 2.2);
          g.fill();
        }
      }
      roundels(-6, hs * 0.62, 4);
    } else if (cls === 'strike') {
      // A-10 / Su-25 / J-16 family: swept or straight wing by id, twin tails
      const straight = spec.id === 'a10';
      wing(6, straight ? 2 : 14, straight ? 15 : 24, 9);
      tailplane(-hl + 14, hs * 0.46, 11);
      fuselage(hl, -hl, 8);
      canopy(hl * 0.44, 11.5, 4.6);
      g.fillStyle = dark;
      for (const side of [-1, 1]) {
        // Engine nacelles / tail fins
        g.beginPath();
        g.roundRect(straight ? -hl + 8 : -hl + 2, side * 7.5 - 3.4, straight ? 17 : 15, 6.8, 3);
        g.fill();
        g.stroke();
        if (!silhouette) {
          g.fillStyle = '#191b19';
          g.beginPath();
          g.arc(straight ? -hl + 9.5 : -hl + 3.5, side * 7.5, 2.5, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = dark;
        }
      }
      if (!silhouette) {
        g.fillStyle = '#3c4038';
        for (const side of [-1, 1]) {
          for (const f of [0.42, 0.64, 0.84]) {
            g.beginPath();
            g.roundRect(-2, side * hs * f - 2.4, 14, 4.8, 2.2);
            g.fill();
          }
        }
        g.fillStyle = stripe;
        g.fillRect(-hl + 20, -6, 3.8, 12);
        if (spec.id === 'a10') {
          g.fillStyle = '#2c2e2a';
          g.fillRect(hl - 4, -1.6, 7, 3.2); // GAU-8 snout
        }
      }
      roundels(0, hs * 0.55, 4.2);
    } else if (cls === 'transport' || cls === 'radar') {
      // KC-390 / C-17 / Il-76 / Y-20 and radar birds: high wing, T-tail,
      // four nacelles; radar gets the rotodome / dorsal dish.
      wing(10, 9, 19, 11);
      tailplane(-hl + 12, hs * 0.4, 10);
      fuselage(hl, -hl, 11);
      canopy(hl * 0.72, 8, 5.4);
      g.fillStyle = dark;
      for (const side of [-1, 1]) {
        for (const f of [0.34, 0.62]) {
          g.beginPath();
          g.roundRect(2, side * hs * f - 3.6, 17, 7.2, 3.4);
          g.fill();
          g.stroke();
          if (!silhouette) {
            g.fillStyle = '#191b19';
            g.beginPath();
            g.arc(17.6, side * hs * f, 2.7, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = dark;
          }
        }
      }
      if (cls === 'radar') {
        g.fillStyle = silhouette ? base : this.shade(spec.color, 1.28);
        g.beginPath();
        g.ellipse(-6, 0, 17, 13.5, 0, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        if (!silhouette) {
          g.fillStyle = stripe;
          g.beginPath();
          g.ellipse(-6, 0, 17, 3.4, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = 'rgba(238, 222, 182, 0.35)';
          g.beginPath();
          g.ellipse(-11, -5, 8, 4.4, -0.4, 0, Math.PI * 2);
          g.fill();
        }
      } else if (!silhouette) {
        g.strokeStyle = 'rgba(14, 16, 14, 0.45)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(-hl + 16, -8);
        g.lineTo(-hl + 16, 8);
        g.stroke();
        g.fillStyle = stripe;
        g.fillRect(hl * 0.3, -10.4, 4.4, 20.8);
      }
      roundels(4, hs * 0.5, 4.6);
    } else {
      // Attack helicopter: armoured fuselage, stub wings with rocket pods,
      // tail boom + fin (rotor disc itself is dynamic).
      for (const side of [-1, 1]) {
        g.beginPath();
        g.moveTo(8, side * 6);
        g.lineTo(2, side * hs);
        g.lineTo(-4, side * hs);
        g.lineTo(-4, side * 6);
        g.closePath();
        g.fillStyle = side < 0 ? light : dark;
        g.fill();
        g.stroke();
        if (!silhouette) {
          g.fillStyle = '#3c4038';
          g.beginPath();
          g.roundRect(-3, side * hs * 0.72 - 3, 13, 6, 2.8);
          g.fill();
          g.fillStyle = '#191b19';
          for (let i = 0; i < 3; i++) {
            g.beginPath();
            g.arc(9.2, side * hs * 0.72 + (i - 1) * 2, 0.85, 0, Math.PI * 2);
            g.fill();
          }
        }
      }
      // Tail boom + fin + tailplane
      g.beginPath();
      g.moveTo(-8, -3.6);
      g.lineTo(-hl, -1.8);
      g.lineTo(-hl, 1.8);
      g.lineTo(-8, 3.6);
      g.closePath();
      g.fillStyle = base;
      g.fill();
      g.stroke();
      tailplane(-hl + 12, hs * 0.52, 8);
      g.fillStyle = dark;
      g.beginPath();
      g.moveTo(-hl + 2, -7);
      g.lineTo(-hl - 1, 0);
      g.lineTo(-hl + 2, 7);
      g.lineTo(-hl + 7, 0);
      g.closePath();
      g.fill();
      g.stroke();
      // Main fuselage: stepped tandem cockpit, engine deck, chin gun
      g.beginPath();
      g.moveTo(hl, 0);
      g.quadraticCurveTo(hl - 10, -8.6, hl * 0.3, -9.4);
      g.lineTo(-12, -8);
      g.lineTo(-14, 8);
      g.lineTo(hl * 0.3, 9.4);
      g.quadraticCurveTo(hl - 10, 8.6, hl, 0);
      g.closePath();
      g.fillStyle = base;
      g.fill();
      g.stroke();
      if (!silhouette) {
        g.fillStyle = 'rgba(238, 222, 182, 0.16)';
        g.beginPath();
        g.ellipse(hl * 0.25, -4, hl * 0.42, 3.6, 0, 0, Math.PI * 2);
        g.fill();
      }
      canopy(hl * 0.62, 8.5, 4.8);
      canopy(hl * 0.3, 7.5, 4.4);
      g.fillStyle = dark;
      g.beginPath();
      g.roundRect(-10, -7.6, 15, 4.6, 2);
      g.roundRect(-10, 3, 15, 4.6, 2);
      g.fill();
      if (!silhouette) {
        g.fillStyle = '#232a30';
        g.beginPath();
        g.arc(hl - 3, 0, 3.4, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#1d1f1b';
        g.fillRect(hl - 1, -1.1, 9, 2.2);
        g.fillStyle = stripe;
        g.fillRect(-16, -3.4, 3.4, 6.8);
      }
      roundels(-2, hs * 0.5, 3.6);
    }
    return sprite;
  }

  private drawAircraft(ctx: CanvasRenderingContext2D, air: RTSGameEngine['aircraft'][number], time: number) {
    const spec = air.spec;
    const { len, span, cls } = this.aircraftDims(spec);
    const heli = cls === 'heli';
    const detail = this.currentZoom >= 0.42;

    // Banking from turn rate (renderer-side, smoothed)
    let anim = this.aircraftAnim.get(air.id);
    if (!anim) {
      anim = { angle: air.angle, bank: 0, seen: time };
      this.aircraftAnim.set(air.id, anim);
    }
    const dt = Math.min(0.1, Math.max(0, time - anim.seen));
    let dAng = air.angle - anim.angle;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    const bankTarget = dt > 0.001 ? Math.max(-0.5, Math.min(0.5, (dAng / dt) * 0.55)) : 0;
    anim.bank += (bankTarget - anim.bank) * Math.min(1, dt * 5 + 0.04);
    anim.angle = air.angle;
    anim.seen = time;
    if (this.aircraftAnim.size > 200) {
      for (const [id, a] of this.aircraftAnim) if (time - a.seen > 8) this.aircraftAnim.delete(id);
    }

    // Ground shadow: fixed-wing flies high (far SE, soft, slightly larger),
    // helicopters hug the ground (near, darker). Bank shifts it sideways.
    const shadowSprite = this.getAircraftSprite(spec, air.team, true);
    const shDist = heli ? 42 : 96;
    const shX = air.x + shDist * SHADOW_DX - Math.sin(air.angle) * anim.bank * 26;
    const shY = air.y + shDist * SHADOW_DY + Math.cos(air.angle) * anim.bank * 26;
    ctx.save();
    ctx.translate(shX, shY);
    ctx.rotate(air.angle);
    const shScale = heli ? 1.0 : 1.07;
    ctx.scale(shScale, shScale * (1 - Math.abs(anim.bank) * 0.35));
    for (let i = 0; i < 3; i++) {
      ctx.globalAlpha = heli ? 0.15 : 0.09;
      ctx.drawImage(
        shadowSprite.canvas,
        -shadowSprite.ox + i * 3.2,
        -shadowSprite.oy + i * 4.2,
        shadowSprite.canvas.width / 2,
        shadowSprite.canvas.height / 2
      );
    }
    ctx.restore();

    // Contrails / rotor wash behind the aircraft
    ctx.save();
    ctx.translate(air.x, air.y);
    ctx.rotate(air.angle);
    if (!heli && cls !== 'prop' && detail) {
      for (const side of [-1, 1]) {
        const grad = ctx.createLinearGradient(-len * 0.4, side * span * 0.3, -len * 0.4 - 92, side * span * 0.3);
        grad.addColorStop(0, 'rgba(232, 238, 240, 0.34)');
        grad.addColorStop(1, 'rgba(232, 238, 240, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(-len * 0.4, side * span * 0.3 - 1.6);
        ctx.lineTo(-len * 0.4 - 92, side * span * 0.3 - 5);
        ctx.lineTo(-len * 0.4 - 92, side * span * 0.3 + 5);
        ctx.lineTo(-len * 0.4, side * span * 0.3 + 1.6);
        ctx.closePath();
        ctx.fill();
      }
    }
    if (heli) {
      // Downwash dust ring breathing under the rotor
      const pulse = 0.5 + Math.sin(time * 9 + air.id) * 0.5;
      ctx.strokeStyle = `rgba(150, 130, 96, ${0.1 + pulse * 0.1})`;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.ellipse(10, 14, 44 + pulse * 9, 30 + pulse * 6, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Sprite externo (folha de aviões do Flow, hoje só Brasil): a arte
    // isométrica já traz o rumo (direção + espelho), então desfaz a
    // rotação do corpo procedural e desenha em tela, com a mesma
    // compressão de banking. Sombra no chão (silhueta procedural),
    // contrails, fumaça de dano e barra de HP continuam; hélice/
    // escapamento/nav lights procedurais saem (a arte já os traz e a
    // posição não bateria). Sem folha: corpo procedural, nada muda.
    const sheetSprite = getAircraftSheetSprite(air.faction, spec.id, air.angle);
    if (sheetSprite) {
      ctx.rotate(-air.angle);
      ctx.scale(1, 1 - Math.abs(anim.bank) * 0.42);
      drawSpriteFrame(ctx, sheetSprite, 0, 0, {
        width: (len + span) * AIRCRAFT_SPRITE_WIDTH_FACTOR,
      });
    } else {
      // Banking compresses the wingspan; heli bobs on its cushion
      ctx.scale(1, 1 - Math.abs(anim.bank) * 0.42);
      if (heli) ctx.translate(0, Math.sin(time * 5.2 + air.id * 2) * 1.3);
      const body = this.getAircraftSprite(spec, air.team, false);
      ctx.drawImage(body.canvas, -body.ox, -body.oy, body.canvas.width / 2, body.canvas.height / 2);
    }

    if (cls === 'prop' && !sheetSprite) {
      // Propeller disc + blades at the nose
      const px = len * 0.5 - 1;
      ctx.fillStyle = 'rgba(220, 224, 216, 0.14)';
      ctx.beginPath();
      ctx.ellipse(px, 0, 3.4, 21, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(230, 234, 226, 0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(px, 0, 3.4, 21, 0, 0, Math.PI * 2);
      ctx.stroke();
      const ba = time * 38 + air.id;
      ctx.strokeStyle = 'rgba(28, 30, 26, 0.8)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(px, Math.sin(ba) * 20);
      ctx.lineTo(px, -Math.sin(ba) * 20);
      ctx.stroke();
      ctx.fillStyle = '#22241f';
      ctx.beginPath();
      ctx.arc(px, 0, 2.6, 0, Math.PI * 2);
      ctx.fill();
    } else if (heli && !sheetSprite) {
      // Main rotor: translucent disc, blurred blade cross, hub.
      // Ka-52 gets the coaxial counter-rotating pair and no tail rotor.
      const rotorR = 46;
      ctx.fillStyle = 'rgba(218, 222, 214, 0.10)';
      ctx.beginPath();
      ctx.arc(2, 0, rotorR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(228, 232, 224, 0.4)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(2, 0, rotorR, 0, Math.PI * 2);
      ctx.stroke();
      const blades = spec.id === 'ka52' ? 2 : 1;
      for (let b = 0; b < blades; b++) {
        const dir = b === 0 ? 1 : -1;
        const ba = time * 21 * dir + air.id * 1.3 + b * 0.7;
        ctx.strokeStyle = `rgba(26, 28, 24, ${b === 0 ? 0.75 : 0.5})`;
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (let k = 0; k < 4; k++) {
          const a = ba + (k * Math.PI) / 2;
          ctx.moveTo(2, 0);
          ctx.lineTo(2 + Math.cos(a) * rotorR, Math.sin(a) * rotorR);
        }
        ctx.stroke();
      }
      ctx.fillStyle = '#22241f';
      ctx.beginPath();
      ctx.arc(2, 0, 3.6, 0, Math.PI * 2);
      ctx.fill();
      if (spec.id !== 'ka52') {
        const ta = time * 34 + air.id;
        ctx.strokeStyle = 'rgba(30, 32, 28, 0.8)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(-len * 0.5 + 1, Math.sin(ta) * 8.5);
        ctx.lineTo(-len * 0.5 + 1, -Math.sin(ta) * 8.5);
        ctx.stroke();
        ctx.fillStyle = 'rgba(218, 222, 214, 0.16)';
        ctx.beginPath();
        ctx.ellipse(-len * 0.5 + 1, 0, 2.2, 8.5, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (detail && !sheetSprite) {
      // Jet exhaust shimmer
      const fl = 8 + Math.sin(time * 40 + air.id * 3) * 2.4;
      ctx.fillStyle = 'rgba(255, 176, 92, 0.4)';
      ctx.beginPath();
      ctx.moveTo(-len * 0.5 + 2, -3);
      ctx.lineTo(-len * 0.5 - fl, 0);
      ctx.lineTo(-len * 0.5 + 2, 3);
      ctx.closePath();
      ctx.fill();
    }
    // Nav lights: red port, green starboard, white strobe
    if (detail && !sheetSprite) {
      const blink = Math.sin(time * 6 + air.id * 2.7) > 0.55;
      ctx.fillStyle = 'rgba(230, 70, 55, 0.95)';
      ctx.beginPath();
      ctx.arc(-2, -span * 0.5 + 1, 1.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(70, 220, 120, 0.95)';
      ctx.beginPath();
      ctx.arc(-2, span * 0.5 - 1, 1.9, 0, Math.PI * 2);
      ctx.fill();
      if (blink) {
        ctx.fillStyle = 'rgba(255, 255, 250, 0.95)';
        ctx.beginPath();
        ctx.arc(-len * 0.5 + 2, 0, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Damage smoke trail
    const hpRatio = air.hp / air.maxHp;
    if (hpRatio < 0.65) {
      ctx.save();
      ctx.translate(air.x - Math.cos(air.angle) * len * 0.3, air.y - Math.sin(air.angle) * len * 0.3);
      this.drawDamageSmokeFire(ctx, time, air.id * 173 + 5, (0.65 - hpRatio) / 0.65, 1.25, detail);
      ctx.restore();
    }
    if (air.hp < air.maxHp) {
      this.drawMiniBar(ctx, air.x, air.y - span * 0.5 - 12, 42, hpRatio, '#b8a056');
    }
  }

  /** Tactical smoke screens + all particles, layered by kind. LOD: far zoom
   *  drops the extra blob layers so a full battle stays cheap. */
  private drawSmokesAndParticles(
    ctx: CanvasRenderingContext2D,
    engine: RTSGameEngine,
    inView: (x: number, y: number, pad?: number) => boolean
  ) {
    const detail = this.currentZoom >= 0.42;
    for (const sm of engine.smokes) {
      if (!inView(sm.x, sm.y, sm.radius)) continue;
      const lifeT = sm.life / sm.maxLife;
      const alpha = Math.min(0.66, lifeT * 0.85);
      const seed = Math.floor(sm.x * 0.31 + sm.y * 0.17);
      const layers = detail ? 5 : 3;
      for (let i = 0; i < layers; i++) {
        const a = this.hash01(seed + i * 41) * Math.PI * 2;
        const d = this.hash01(seed + i * 67) * sm.radius * 0.45;
        const r = sm.radius * (0.52 + this.hash01(seed + i * 83) * 0.34);
        ctx.fillStyle = `rgba(${168 + i * 6}, ${170 + i * 6}, ${164 + i * 6}, ${alpha * 0.34})`;
        this.blobPath(ctx, sm.x + Math.cos(a) * d, sm.y + Math.sin(a) * d * 0.8, r, r * 0.78, seed + i * 101, 0.42);
        ctx.fill();
      }
    }

    for (const pt of engine.particles) {
      if (!inView(pt.x, pt.y, 70)) continue;
      const t = 1 - pt.life / pt.maxLife;
      const r = pt.size + (pt.endSize - pt.size) * t;
      const a = pt.alpha * (1 - t);
      const seed = Math.floor((pt.seed ?? 0.5) * 997);
      ctx.save();
      if (pt.kind === 'ring') {
        // Shockwave: double squashed ring racing outward
        ctx.strokeStyle = pt.color;
        ctx.globalAlpha = a;
        ctx.lineWidth = 2.4 * (1 - t) + 0.7;
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y, Math.max(1.5, r), Math.max(1, r * 0.62), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = a * 0.45;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y, Math.max(1.5, r * 0.72), Math.max(1, r * 0.45), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (pt.kind === 'splash') {
        // Water crown: expanding ring + droplet arcs thrown up and out
        ctx.strokeStyle = pt.color;
        ctx.globalAlpha = a;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.ellipse(pt.x, pt.y, Math.max(1.5, r), Math.max(1, r * 0.45), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#dcebee';
        const drops = detail ? 5 : 3;
        for (let i = 0; i < drops; i++) {
          const da = (i / drops) * Math.PI * 2 + seed;
          const dd = r * (0.35 + 0.4 * t);
          ctx.globalAlpha = a * (0.9 - i * 0.1);
          ctx.beginPath();
          ctx.arc(pt.x + Math.cos(da) * dd, pt.y + Math.sin(da) * dd * 0.5 - r * 0.55 * (1 - t), Math.max(0.7, r * 0.16), 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (pt.kind === 'mud' || pt.kind === 'debris') {
        // Heavy clod / concrete chip tumbling with its own ground shadow
        ctx.fillStyle = 'rgba(12, 11, 8, 0.3)';
        ctx.globalAlpha = a * 0.7;
        ctx.beginPath();
        ctx.ellipse(pt.x + 2.4, pt.y + 3.2, Math.max(0.8, r * 0.7), Math.max(0.6, r * 0.42), 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(seed + t * (pt.kind === 'debris' ? 9 : 4));
        ctx.fillStyle = pt.color;
        ctx.globalAlpha = Math.min(1, a * 1.35);
        ctx.beginPath();
        ctx.moveTo(-r * 0.8, -r * 0.4);
        ctx.lineTo(r * 0.5, -r * 0.75);
        ctx.lineTo(r * 0.85, r * 0.3);
        ctx.lineTo(-r * 0.3, r * 0.7);
        ctx.closePath();
        ctx.fill();
      } else if (pt.kind === 'spark') {
        // Muzzle / impact flash oriented along its velocity, with glow
        const ang = Math.atan2(pt.vy, pt.vx);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(ang);
        ctx.globalAlpha = Math.min(1, a * 1.2);
        ctx.fillStyle = 'rgba(245, 140, 30, 0.5)';
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(2, r * 1.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f59e0b';
        const spike = Math.max(3, r * 2.1);
        ctx.beginPath();
        ctx.moveTo(-spike * 0.4, -spike * 0.3);
        ctx.lineTo(spike, 0);
        ctx.lineTo(-spike * 0.4, spike * 0.3);
        ctx.lineTo(-spike * 0.12, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath();
        ctx.arc(spike * 0.22, 0, Math.max(1.2, r * 0.55), 0, Math.PI * 2);
        ctx.fill();
      } else if (pt.kind === 'explosion' && getExplosionSprite(Math.min(3, Math.floor(t * 4)))) {
        const exSprite = getExplosionSprite(Math.min(3, Math.floor(t * 4)))!;
        ctx.globalAlpha = Math.min(1, a * 1.6);
        drawSpriteFrame(ctx, exSprite, pt.x, pt.y + r * 0.55, { width: r * 3.1 });
      } else if (pt.kind === 'explosion') {
        // Flash core + fireball lobes + dark smoke shoulder, fastest first
        const grow = Math.min(1, t * 2.6);
        ctx.globalAlpha = a * 0.5;
        ctx.fillStyle = '#2a211a';
        this.blobPath(ctx, pt.x, pt.y - r * 0.16, r * 1.16 * grow + 2, r * 0.94 * grow + 2, seed, 0.38);
        ctx.fill();
        ctx.globalAlpha = a;
        ctx.fillStyle = pt.color;
        this.blobPath(ctx, pt.x, pt.y, r * 0.78 * grow + 1.5, r * 0.64 * grow + 1.5, seed + 31, 0.42);
        ctx.fill();
        if (t < 0.55) {
          ctx.globalAlpha = a * (1 - t * 1.4);
          ctx.fillStyle = '#fff3c4';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, Math.max(1.2, r * 0.4 * grow), 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 214, 130, 0.8)';
          ctx.lineWidth = 1.6;
          for (let i = 0; i < (detail ? 6 : 4); i++) {
            const sa = (i / 6) * Math.PI * 2 + seed * 0.37;
            ctx.beginPath();
            ctx.moveTo(pt.x + Math.cos(sa) * r * 0.5, pt.y + Math.sin(sa) * r * 0.42);
            ctx.lineTo(pt.x + Math.cos(sa) * r * 1.05, pt.y + Math.sin(sa) * r * 0.86);
            ctx.stroke();
          }
        }
      } else if (pt.kind === 'smoke') {
        // Layered smoke puff, lit on the NW shoulder
        ctx.fillStyle = pt.color;
        ctx.globalAlpha = a * 0.62;
        this.blobPath(ctx, pt.x, pt.y, Math.max(1.2, r), Math.max(1, r * 0.84), seed, 0.42);
        ctx.fill();
        if (detail) {
          ctx.globalAlpha = a * 0.4;
          ctx.fillStyle = '#8d8a84';
          this.blobPath(ctx, pt.x - r * 0.3, pt.y - r * 0.34, r * 0.55, r * 0.44, seed + 47, 0.42);
          ctx.fill();
        }
      } else if (pt.kind === 'dust') {
        ctx.fillStyle = pt.color;
        ctx.globalAlpha = a * 0.72;
        this.blobPath(ctx, pt.x, pt.y, Math.max(1.2, r), Math.max(1, r * 0.76), seed, 0.46);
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
  }


  private drawFogOfWar(ctx: CanvasRenderingContext2D, engine: RTSGameEngine) {
    const fog = engine.fogPlayer;
    const total = FOG_COLS * FOG_ROWS;
    const bufA = this.fogBufA;
    const bufB = this.fogBufB;

    for (let i = 0; i < total; i++) {
      const state = fog[i];
      bufA[i] = state === 2 ? 0 : state === 1 ? 62 : 146;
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
      data[off] = 26;
      data[off + 1] = 32;
      data[off + 2] = 25;
      data[off + 3] = bufA[i];
    }
    this.fogCtx.putImageData(this.fogImageData, 0, 0);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.fogCanvas, 0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    ctx.restore();
  }


  // Item 6: mato/arbusto com balanço de vento (mais forte na chuva).
  private drawBush(
    ctx: CanvasRenderingContext2D,
    x: number, y: number, scale: number, color: string, rot: number,
    time: number, rain: number
  ) {
    const sway = Math.sin(time * 1.6 + x * 0.021 + y * 0.013) * (0.8 + rain * 1.8) * scale;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(24, 30, 18, 0.35)';
    ctx.beginPath();
    ctx.ellipse(5 * scale, 4 * scale, 15 * scale, 6 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(rot);
    const blobs: Array<[number, number, number]> = [
      [0, 0, 13], [-9, 3, 9], [9, 3, 10], [-4, -6, 9], [6, -5, 8],
    ];
    for (let i = 0; i < blobs.length; i++) {
      const [bx, by, br] = blobs[i];
      ctx.fillStyle = i % 2 === 0 ? color : '#2a4222';
      ctx.beginPath();
      ctx.arc((bx + sway) * scale, by * scale, br * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(190, 205, 140, 0.20)';
    ctx.beginPath();
    ctx.arc((-3 + sway) * scale, -6 * scale, 6 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawRock(
    ctx: CanvasRenderingContext2D,
    x: number, y: number, scale: number, color: string, rot: number
  ) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.fillStyle = 'rgba(24, 26, 20, 0.4)';
    ctx.beginPath();
    ctx.ellipse(7 * scale, 5 * scale, 16 * scale, 7 * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(30, 30, 26, 0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const pts: Array<[number, number]> = [
      [-15, 6], [-10, -7], [1, -12], [13, -6], [16, 5], [6, 10], [-7, 10],
    ];
    pts.forEach(([px, py], i) => {
      if (i === 0) ctx.moveTo(px * scale, py * scale);
      else ctx.lineTo(px * scale, py * scale);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(235, 232, 220, 0.28)';
    ctx.beginPath();
    ctx.moveTo(-10 * scale, -7 * scale);
    ctx.lineTo(1 * scale, -12 * scale);
    ctx.lineTo(6 * scale, -2 * scale);
    ctx.lineTo(-4 * scale, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawAmbientCar(
    ctx: CanvasRenderingContext2D,
    car: { x: number; y: number; angle: number; color: string; kind: string; panicTimer: number },
    nightFactor: number
  ) {
    if (car.kind === 'moto') {
      ctx.save();
      ctx.translate(car.x, car.y);
      ctx.rotate(car.angle);
      ctx.fillStyle = 'rgba(20, 22, 16, 0.4)';
      ctx.fillRect(-9, 2, 20, 5);
      ctx.fillStyle = '#26282a';
      ctx.fillRect(-11, -2, 22, 4);
      ctx.fillStyle = car.color;
      ctx.fillRect(-4, -3.4, 9, 6.8);
      ctx.fillStyle = '#3a3f45'; // capacete
      ctx.beginPath();
      ctx.arc(1, 0, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    this.drawPropCar(ctx, car.x, car.y, car.angle, false, car.color);
    if (nightFactor > 0.25) {
      ctx.save();
      ctx.translate(car.x, car.y);
      ctx.rotate(car.angle);
      ctx.fillStyle = `rgba(255, 236, 170, ${0.16 * nightFactor})`;
      ctx.beginPath();
      ctx.moveTo(22, -7);
      ctx.lineTo(78, -20);
      ctx.lineTo(78, 20);
      ctx.lineTo(22, 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    if (car.panicTimer > 0) {
      ctx.save();
      ctx.fillStyle = 'rgba(240, 234, 210, 0.9)';
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('!', car.x, car.y - 26);
      ctx.restore();
    }
  }

  private drawAmbientAnimal(
    ctx: CanvasRenderingContext2D,
    a: { x: number; y: number; angle: number; kind: string; color: string; phase: number }
  ) {
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.fillStyle = 'rgba(24, 28, 18, 0.35)';
    ctx.beginPath();
    ctx.ellipse(4, 4, a.kind === 'cachorro' ? 9 : 17, a.kind === 'cachorro' ? 4 : 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate(a.angle);
    const bob = Math.sin(a.phase) * 0.8;
    if (a.kind === 'cachorro') {
      ctx.fillStyle = a.color;
      ctx.fillRect(-8, -3 + bob * 0.4, 15, 6);
      ctx.beginPath();
      ctx.arc(9, bob * 0.4, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = a.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-8, 0);
      ctx.lineTo(-13, -4 + Math.sin(a.phase * 1.7) * 2);
      ctx.stroke();
    } else {
      const legSwing = Math.sin(a.phase) * 3;
      ctx.strokeStyle = 'rgba(40, 34, 28, 0.8)';
      ctx.lineWidth = 2.4;
      for (const [lx, ly] of [[-10, -5], [-10, 5], [10, -5], [10, 5]] as const) {
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(lx + legSwing * (ly < 0 ? 1 : -1) * 0.5, ly * 1.25);
        ctx.stroke();
      }
      ctx.fillStyle = a.color;
      ctx.beginPath();
      ctx.ellipse(0, bob * 0.3, 16, 8.5, 0, 0, Math.PI * 2);
      ctx.fill();
      if (a.kind === 'gado') {
        ctx.fillStyle = 'rgba(240, 236, 226, 0.5)';
        ctx.beginPath();
        ctx.ellipse(-4, -2, 7, 4.5, 0.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = a.color;
      ctx.beginPath();
      ctx.ellipse(17, bob * 0.3 + (a.kind === 'gado' ? 2.5 : -1), 6, 4.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(40, 34, 28, 0.7)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-16, 0);
      ctx.lineTo(-21, 4 + Math.sin(a.phase * 0.8) * 2.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawAmbientBird(
    ctx: CanvasRenderingContext2D,
    b: { x: number; y: number; phase: number; scatter: number },
    time: number
  ) {
    const alt = 26 + b.scatter * 46;
    const flap = Math.sin(time * (9 + b.scatter * 7) + b.phase * 7) * (4.5 + b.scatter * 2.5);
    ctx.save();
    ctx.fillStyle = 'rgba(22, 26, 18, 0.28)';
    ctx.beginPath();
    ctx.ellipse(b.x + alt * 0.55, b.y + alt * 0.4, 7, 3, 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.translate(b.x, b.y - alt);
    ctx.strokeStyle = 'rgba(38, 42, 36, 0.92)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-8, flap);
    ctx.quadraticCurveTo(-3, -2.5, 0, 0);
    ctx.quadraticCurveTo(3, -2.5, 8, flap);
    ctx.stroke();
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
    ctx.scale(1.28, 1.28); // item 6: civilian at the new soldier scale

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
    // Network junctions first: a dug channel + parapet disc where ramais
    // tee into the line, so connected segments read as ONE system.
    for (const seg of engine.trenchSegments) {
      if (seg.progress < 100) continue;
      for (const otherId of seg.connectedTrenchIds) {
        if (otherId <= seg.id) continue;
        const other = engine.trenchSegments.find((t) => t.id === otherId);
        if (!other || other.progress < 100) continue;
        const cand = [
          { px: seg.x1, py: seg.y1, q: this.segClosest(seg.x1, seg.y1, other) },
          { px: seg.x2, py: seg.y2, q: this.segClosest(seg.x2, seg.y2, other) },
          { px: other.x1, py: other.y1, q: this.segClosest(other.x1, other.y1, seg) },
          { px: other.x2, py: other.y2, q: this.segClosest(other.x2, other.y2, seg) },
        ].sort((a, b) => Math.hypot(a.px - a.q.x, a.py - a.q.y) - Math.hypot(b.px - b.q.x, b.py - b.q.y))[0];
        const jx = (cand.px + cand.q.x) * 0.5;
        const jy = (cand.py + cand.q.y) * 0.5;
        if (!inView(jx, jy, 80)) continue;
        if (seg.team !== 'player' && !engine.isVisibleTo('player', jx, jy)) continue;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(72, 56, 38, 0.9)';
        ctx.lineWidth = 27;
        ctx.beginPath();
        ctx.moveTo(cand.px, cand.py);
        ctx.lineTo(cand.q.x, cand.q.y);
        ctx.stroke();
        ctx.strokeStyle = '#14100a';
        ctx.lineWidth = 16;
        ctx.beginPath();
        ctx.moveTo(cand.px, cand.py);
        ctx.lineTo(cand.q.x, cand.q.y);
        ctx.stroke();
        // Junction pit disc with sandbag lip
        ctx.fillStyle = '#171008';
        ctx.beginPath();
        ctx.ellipse(jx, jy, 15, 11, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(160, 130, 88, 0.55)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(jx, jy + 2, 15, 11, 0, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
        const junctionFlood = Math.max(seg.flood, other.flood);
        const junctionTile = getTrenchTileSprite(
          junctionFlood >= 0.45 ? 'cruzamento_alagado' : junctionFlood >= 0.12 ? 'reta_molhada' : 'cruzamento'
        );
        if (junctionTile) drawSpriteFrame(ctx, junctionTile, jx, jy + 20, { width: 92 });
        if (seg.flood > 0.05 || other.flood > 0.05) {
          ctx.fillStyle = `rgba(74, 102, 108, ${0.3 + 0.45 * Math.max(seg.flood, other.flood)})`;
          ctx.beginPath();
          ctx.ellipse(jx, jy + 2, 11, 7, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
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

  private segClosest(px: number, py: number, seg: TrenchSegment): { x: number; y: number } {
    const dx = seg.x2 - seg.x1;
    const dy = seg.y2 - seg.y1;
    const lenSq = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - seg.x1) * dx + (py - seg.y1) * dy) / lenSq));
    return { x: seg.x1 + t * dx, y: seg.y1 + t * dy };
  }

  /** Barbed-wire belt: pickets + concertina coils + crossed strands.
   *  Unfinished = staked trace with coils laid along a growing fraction;
   *  damaged = gaps where hp was torn away. Fog hides enemy belts. */
  private drawWireSegments(
    ctx: CanvasRenderingContext2D,
    engine: RTSGameEngine,
    inView: (x: number, y: number, pad?: number) => boolean
  ) {
    for (const w of engine.wireSegments) {
      const mx = (w.x1 + w.x2) * 0.5;
      const my = (w.y1 + w.y2) * 0.5;
      if (!inView(mx, my, w.length * 0.6 + 60)) continue;
      if (w.team !== 'player' && !engine.isVisibleTo('player', mx, my)) continue;
      const ux = (w.x2 - w.x1) / Math.max(1, w.length);
      const uy = (w.y2 - w.y1) / Math.max(1, w.length);
      const frac = Math.max(0, Math.min(1, w.progress / 100));
      const hpFrac = Math.max(0, Math.min(1, w.hp / w.maxHp));
      ctx.save();
      // Churned strip under the belt
      ctx.strokeStyle = 'rgba(58, 46, 32, 0.4)';
      ctx.lineWidth = 15;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(w.x1, w.y1);
      ctx.lineTo(w.x2, w.y2);
      ctx.stroke();
      const fenceSprite = frac >= 0.98 && hpFrac >= 0.85 ? getPropSprite('alambrado') : null;
      // Pickets (angled stakes), full trace from the start — só sem sprite
      if (!fenceSprite) {
      ctx.strokeStyle = '#4c3a26';
      ctx.lineWidth = 2.2;
      for (let d = 4; d <= w.length - 2; d += 26) {
        const px = w.x1 + ux * d;
        const py = w.y1 + uy * d;
        const lean = (this.trenchHash(w.id * 31 + d) - 0.5) * 5;
        ctx.beginPath();
        ctx.moveTo(px - w.normalX * 3, py - w.normalY * 3 + 3);
        ctx.lineTo(px + w.normalX * 3 + lean * ux, py + w.normalY * 3 - 7);
        ctx.stroke();
      }
      }
      // Item 1 (visual): alambrado completo e íntegro com sprite não
      // desenha estacas/espirais procedurais por baixo. Danificado volta
      // ao procedural, que mostra as falhas do arame rasgado.
      if (fenceSprite) {
        {
          const tiles = Math.max(1, Math.floor(w.length / 130));
          for (let ti = 0; ti < tiles; ti++) {
            const tt = (ti + 0.5) / tiles;
            ctx.save();
            ctx.globalAlpha = 0.9;
            drawSpriteFrame(ctx, fenceSprite, w.x1 + (w.x2 - w.x1) * tt, w.y1 + (w.y2 - w.y1) * tt + 14, { width: 118 });
            ctx.restore();
          }
        }
      }
      if (!fenceSprite && frac < 0.08) {
        // Staked trace: string line only
        ctx.strokeStyle = 'rgba(216, 200, 160, 0.75)';
        ctx.lineWidth = 0.9;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(w.x1, w.y1);
        ctx.lineTo(w.x2, w.y2);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (!fenceSprite) {
        const laid = w.length * frac;
        // Concertina coils: overlapping rings along the laid fraction,
        // with torn gaps once the belt is damaged.
        for (let d = 5; d <= laid - 3; d += 8.5) {
          const gapHash = this.trenchHash(w.id * 77 + Math.floor(d / 8.5) * 13);
          if (hpFrac < 0.85 && gapHash > hpFrac + 0.12) continue; // torn gap
          const px = w.x1 + ux * d;
          const py = w.y1 + uy * d;
          const r = 5.2 + this.trenchHash(w.id + d) * 1.6;
          ctx.strokeStyle = 'rgba(30, 32, 30, 0.55)';
          ctx.lineWidth = 1.7;
          ctx.beginPath();
          ctx.ellipse(px, py + 2.5, r, r * 0.42, Math.atan2(uy, ux), 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(196, 204, 200, 0.8)';
          ctx.lineWidth = 1.05;
          ctx.beginPath();
          ctx.ellipse(px, py, r, r * 0.62, Math.atan2(uy, ux), 0, Math.PI * 2);
          ctx.stroke();
          // Barbs glinting on the coil
          ctx.strokeStyle = 'rgba(226, 232, 228, 0.65)';
          ctx.lineWidth = 0.7;
          for (let bIdx = 0; bIdx < 3; bIdx++) {
            const ba = this.trenchHash(w.id * 3 + d + bIdx * 7) * Math.PI * 2;
            const bx = px + Math.cos(ba) * r;
            const by = py + Math.sin(ba) * r * 0.62;
            ctx.beginPath();
            ctx.moveTo(bx - 1.8, by - 1.8);
            ctx.lineTo(bx + 1.8, by + 1.8);
            ctx.moveTo(bx + 1.8, by - 1.8);
            ctx.lineTo(bx - 1.8, by + 1.8);
            ctx.stroke();
          }
        }
        // Crossed strands between pickets over the laid fraction
        ctx.strokeStyle = 'rgba(170, 178, 174, 0.5)';
        ctx.lineWidth = 0.8;
        for (let d = 4; d + 26 <= laid; d += 26) {
          const ax = w.x1 + ux * d;
          const ay = w.y1 + uy * d;
          const bx = w.x1 + ux * (d + 26);
          const by = w.y1 + uy * (d + 26);
          ctx.beginPath();
          ctx.moveTo(ax - w.normalX * 4, ay - w.normalY * 4 - 4);
          ctx.lineTo(bx + w.normalX * 4, by + w.normalY * 4 - 1);
          ctx.moveTo(ax + w.normalX * 4, ay + w.normalY * 4 - 1);
          ctx.lineTo(bx - w.normalX * 4, by - w.normalY * 4 - 4);
          ctx.stroke();
        }
      }
      ctx.restore();
      if (w.progress < 100) {
        this.drawMiniBar(ctx, mx, my + 18, Math.min(80, w.length * 0.6), frac, w.underFirePaused ? '#b85042' : '#9aa39c');
        ctx.fillStyle = 'rgba(22, 26, 20, 0.9)';
        ctx.fillRect(mx - 52, my - 30, 104, 13);
        ctx.fillStyle = '#e8dfc8';
        ctx.font = 'bold 8px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          w.activeWorkers > 0 ? `ARAME ${Math.floor(w.progress)}% · ${w.activeWorkers}` : `ARAME AGUARDANDO ${Math.floor(w.progress)}%`,
          mx,
          my - 23.5
        );
      } else if (hpFrac < 0.98) {
        this.drawMiniBar(ctx, mx, my + 18, Math.min(80, w.length * 0.6), hpFrac, w.team === 'player' ? '#5e88b8' : '#a84743');
      }
    }
  }

  /** Selected squad's route along the trench network: dashed protected
   *  path so the player sees the men will walk the ditch, not the open. */
  private drawTrenchPaths(ctx: CanvasRenderingContext2D, engine: RTSGameEngine) {
    for (const sq of engine.squads) {
      if (!sq.selected || sq.team !== 'player' || sq.trenchPath.length === 0) continue;
      ctx.save();
      ctx.strokeStyle = 'rgba(132, 204, 22, 0.75)';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([7, 6]);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(sq.x, sq.y);
      for (let i = sq.trenchPathIdx; i < sq.trenchPath.length; i++) {
        ctx.lineTo(sq.trenchPath[i].x, sq.trenchPath[i].y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      for (let i = sq.trenchPathIdx; i < sq.trenchPath.length; i++) {
        ctx.fillStyle = 'rgba(190, 242, 100, 0.9)';
        ctx.beginPath();
        ctx.arc(sq.trenchPath[i].x, sq.trenchPath[i].y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Deterministic 0..1 hash so trench irregularity is stable between frames
  private trenchHash(n: number): number {
    const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  }

  /**
   * One trench strip in local coords (length along +x, fire side = -y).
   * Depth is faked for the high camera: far (fire-side) dark earth wall
   * band with timber revetment, floor offset toward the viewer, bright
   * near lip, spoil parapet and sandbags only on the fire side. The
   * finished pit is WIDE (half-width ~11.5px, was 6.8) so a soldier
   * standing in it reads as chest-deep in a ditch, not on a sandbag
   * parapet (playtest item 3); drawSquad sinks him and paints the near
   * earth wall over his legs. Stages by progress: staked trace ->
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
    const apron = 15 + d * 7;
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
      ctx.ellipse(x, -16.5 - d * 2, r, r * 0.52, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(150, 122, 84, 0.35)';
      ctx.beginPath();
      ctx.ellipse(x - r * 0.25, -17.5 - d * 2, r * 0.55, r * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
      const rr = r * 0.62;
      ctx.fillStyle = i % 2 ? '#665136' : '#59452e';
      ctx.beginPath();
      ctx.ellipse(x + 6, 16.5, rr, rr * 0.5, 0, 0, Math.PI * 2);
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
      for (const sy of [-11, 11]) {
        ctx.beginPath(); ctx.moveTo(-hl, sy); ctx.lineTo(hl, sy); ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = '#8b683e';
      for (let x = -hl + 4; x <= hl - 2; x += 27) {
        ctx.fillRect(x - 1, -14, 2, 6);
        ctx.fillRect(x - 1, 8.5, 2, 6);
      }
      return;
    }

    // Pit: width/depth grow with progress, edges jittered (hand-dug)
    const pitHalf = 3 + 8.5 * Math.min(1, (pct - 5) / 70); // finished: 11.5px half-width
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

    // Far wall: tall DARK EARTH face (the depth cue) with timber revetment
    // installed along a growing fraction. Finished wall band ~9.5px of the
    // 23px-wide pit, strata lines darkening downward into shadow.
    if (pct > 38) {
      const frac = Math.min(1, (pct - 38) / 52);
      const wallH = 2 + 7.5 * Math.min(1, (pct - 38) / 45);
      const x0 = -hl + 3;
      const x1 = x0 + (length - 6) * frac;
      ctx.fillStyle = '#2e2114';
      ctx.fillRect(x0, -pitHalf, x1 - x0, wallH);
      ctx.fillStyle = 'rgba(122, 94, 60, 0.5)'; // lit top edge of the cut
      ctx.fillRect(x0, -pitHalf, x1 - x0, 1.4);
      ctx.fillStyle = 'rgba(8, 5, 3, 0.55)'; // shadowed foot of the wall
      ctx.fillRect(x0, -pitHalf + wallH - 2.2, x1 - x0, 2.2);
      ctx.fillStyle = 'rgba(76, 54, 33, 0.5)'; // timber revetment planks over the earth
      for (let i = 0; i < 3; i++) {
        ctx.fillRect(x0, -pitHalf + (wallH * i) / 3 + 0.8, x1 - x0, Math.max(1, wallH / 3 - 1.6));
      }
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
        ctx.fillRect(x, -0.5, 16, 2.6);
        ctx.fillRect(x + 7, 4.6, 16, 2.6);
      }
      ctx.fillStyle = '#453218'; // sparse battens under the planks
      for (let x = -hl + 16; x <= -hl + 7 + laid - 4; x += 41) ctx.fillRect(x, -1.4, 2.6, 10.4);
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
        const by = -pitHalf - 5.6 - row * 3.8;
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

    // (Rodada 3: barbed wire is a real placed belt — drawWireSegments —
    // no longer painted decoratively on every finished trench.)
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
      ctx.lineWidth = 25;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = seg.progress >= 100 ? '#14100a' : '#3a2d1f';
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      if (seg.flood > 0.05) {
        ctx.strokeStyle = `rgba(74, 102, 108, ${0.25 + 0.55 * seg.flood})`;
        ctx.lineWidth = 3 + 8 * seg.flood;
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      // Lit near lip so the stub reads as a dug channel, not a road
      ctx.strokeStyle = 'rgba(160, 130, 88, 0.5)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ex, ey + 8);
      ctx.lineTo(b.x, b.y + 8);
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

    // Tile Flow no meio do segmento pronto: seca/molhada/alagada.
    if (seg.progress >= 100) {
      const tile = getTrenchTileSprite(
        seg.flood >= 0.45 ? 'cruzamento_alagado' : seg.flood >= 0.12 ? 'reta_molhada' : 'reta'
      );
      if (tile) {
        ctx.save();
        ctx.globalAlpha = 0.92;
        drawSpriteFrame(ctx, tile, mx, my + 22, { width: 96 });
        ctx.restore();
      }
    }

    if (seg.progress < 100) {
      // Retroescavadeira da engenharia cavando no canteiro (ciclo
      // cavando -> erguendo -> despejando) enquanto ha trabalhador.
      if (seg.activeWorkers > 0) {
        const cycle = ['cavando', 'erguendo', 'despejando'] as const;
        const backhoe = getBackhoeSprite(
          cycle[Math.floor(engine.time * 0.9 + seg.id) % 3],
          angle + Math.PI
        );
        if (backhoe) drawSpriteFrame(ctx, backhoe, mx + 34, my + 26, { width: 92 });
      }
      const pct = Math.max(0, Math.min(100, seg.progress));
      this.drawMiniBar(ctx, mx, my + 24, Math.min(90, seg.length * 0.65), pct / 100, seg.underFirePaused ? '#b85042' : '#c28b30');
      ctx.fillStyle = 'rgba(22, 26, 20, 0.9)';
      ctx.fillRect(mx - 52, my - 38, 104, 13);
      ctx.fillStyle = '#e8dfc8';
      ctx.font = 'bold 8px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        seg.activeWorkers > 0 ? `CAVANDO ${Math.floor(pct)}% · ${seg.activeWorkers}` : `AGUARDANDO CAVADORES ${Math.floor(pct)}%`,
        mx,
        my - 31.5
      );
      if (seg.underFirePaused) {
        ctx.fillStyle = 'rgba(112, 34, 28, 0.9)';
        ctx.fillRect(mx - 36, my - 32, 72, 11);
        ctx.fillStyle = '#f2d9d4';
        ctx.font = 'bold 7.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('EM FOGO · PAUSADO', mx, my - 26.5);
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
      ctx.fillRect(mx - tw * 0.5, my - 38, tw, 13);
      ctx.strokeStyle = draining ? 'rgba(126, 178, 160, 0.7)' : 'rgba(127, 166, 184, 0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(mx - tw * 0.5, my - 38, tw, 13);
      ctx.fillStyle = '#dcebee';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my - 31.5);
    }
    if (seg.hp < seg.maxHp) {
      this.drawMiniBar(ctx, mx, my + 24, Math.min(84, seg.length * 0.6), seg.hp / seg.maxHp, seg.team === 'player' ? '#5e88b8' : '#a84743');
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
    ctx.ellipse(0, 0, hl + 8, 19 + 5 * f, 0, 0, Math.PI * 2);
    ctx.fill();
    for (let x = -hl + 3, i = 0; x <= hl - 3; x += 11, i++) {
      const side = i % 2 === 0 ? 1 : -1;
      ctx.fillStyle = `rgba(44, 33, 21, ${0.35 + 0.4 * f})`;
      ctx.beginPath();
      ctx.ellipse(x + (hash(i) - 0.5) * 5, side * (14 + hash(i + 40) * 5), 3.5 + hash(i + 80) * 4, 1.8 + hash(i + 120) * 1.6, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Water pools: low spots fill first (hash gate), merging as f rises.
    // Pool half-width grows toward the pit walls (pitHalf ~11.5 finished):
    // at f=1 the water surface reaches both lips of the deep ditch.
    const poolHalf = 1.5 + 9.6 * f;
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
      ctx.fillRect(-hl + 6, -6, seg.length - 12, 12);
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
      ? `${preview.kind === 'wire' ? 'Arame farpado' : 'Trincheira'} · ${preview.cost} Sup${
          preview.connectsToNetwork
            ? preview.networkSize > 1
              ? ` · liga ao sistema (${preview.networkSize} trechos)`
              : ' · ligado à trincheira'
            : preview.snappedBuildingIds.length
            ? ' (Conectada)'
            : ''
        }`
      : preview.reason || 'Traçado inválido';
    // Screen-constant label: world-sized text was unreadable at tactical zoom
    const fs = Math.max(11, Math.min(34, 13 / Math.max(0.32, this.currentZoom)));
    ctx.font = `600 ${fs}px "Plus Jakarta Sans", sans-serif`;
    const tw = ctx.measureText(label).width + fs * 1.4;
    const th = fs * 1.7;
    ctx.fillStyle = preview.valid ? 'rgba(22, 28, 20, 0.92)' : 'rgba(98, 28, 24, 0.94)';
    ctx.fillRect(mx - tw * 0.5, my - th - 12, tw, th);
    ctx.strokeStyle = preview.valid ? '#a2b57e' : '#d48d86';
    ctx.lineWidth = Math.max(1, fs / 11);
    ctx.strokeRect(mx - tw * 0.5, my - th - 12, tw, th);
    ctx.fillStyle = '#f3f1e8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx, my - th * 0.5 - 12);
    ctx.restore();
  }

  private drawPlacementGhost(ctx: CanvasRenderingContext2D, placement: PlacementState, engine: RTSGameEngine) {
    const spec = BUILDING_SPECS[placement.kind];
    const cityZone = engine.cityZones.player;
    // Screen-constant label metrics (item 5): the old 12px world text was
    // ~4px on screen at minimum zoom, so the block reason was unreadable.
    const fs = Math.max(11, Math.min(34, 13 / Math.max(0.32, this.currentZoom)));
    const lw = Math.max(1.2, fs / 9);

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
    } else if (spec.allowsFrontlinePlacement) {
      // Where fog does NOT block: city zone + ring around friendly
      // buildings (base/FOB), matching isExploredOrNearFriendlyBase.
      ctx.save();
      ctx.strokeStyle = 'rgba(164, 192, 128, 0.28)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.arc(cityZone.x, cityZone.y, cityZone.radius + 40, 0, Math.PI * 2);
      ctx.stroke();
      for (const b of engine.buildings) {
        if (b.team !== 'player') continue;
        ctx.beginPath();
        ctx.arc(b.x, b.y, Math.max(300, b.sightRange + 70), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      const hq = engine.buildings.find((b) => b.team === 'player' && b.kind === 'hq');
      if (hq && spec.buildRadiusFromHQ) {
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

    // Blocking obstacle highlighted in place, with its name on it (item 5)
    const tag = (label: string, tx: number, ty: number) => {
      ctx.save();
      ctx.font = `700 ${fs * 0.92}px "Plus Jakarta Sans", sans-serif`;
      const tw = ctx.measureText(label).width + fs * 1.2;
      const th = fs * 1.55;
      ctx.fillStyle = 'rgba(98, 28, 24, 0.95)';
      ctx.fillRect(tx - tw * 0.5, ty - th * 0.5, tw, th);
      ctx.strokeStyle = '#e0a49e';
      ctx.lineWidth = lw;
      ctx.strokeRect(tx - tw * 0.5, ty - th * 0.5, tw, th);
      ctx.fillStyle = '#f7ece8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, tx, ty + 1);
      ctx.restore();
    };
    if (placement.obstacleSegment) {
      const seg = placement.obstacleSegment;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(190, 64, 52, 0.4)';
      ctx.lineWidth = seg.width;
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(224, 120, 108, 0.9)';
      ctx.lineWidth = lw;
      ctx.setLineDash([fs * 0.7, fs * 0.5]);
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();
      ctx.restore();
      tag(seg.label, (seg.x1 + seg.x2) * 0.5, (seg.y1 + seg.y2) * 0.5);
    }
    if (placement.obstacle) {
      const ob = placement.obstacle;
      ctx.save();
      ctx.fillStyle = 'rgba(190, 64, 52, 0.34)';
      ctx.fillRect(ob.x - ob.width * 0.5, ob.y - ob.height * 0.5, ob.width, ob.height);
      ctx.strokeStyle = '#e0786c';
      ctx.lineWidth = lw * 1.4;
      ctx.setLineDash([fs * 0.7, fs * 0.45]);
      ctx.strokeRect(ob.x - ob.width * 0.5, ob.y - ob.height * 0.5, ob.width, ob.height);
      ctx.restore();
      tag(ob.label, ob.x, ob.y - ob.height * 0.5 - fs * 1.1);
    }

    ctx.save();
    ctx.translate(placement.x, placement.y);
    // Clearance ring dashed: the margin that must stay free, now visible
    const cl = placement.clearance;
    ctx.strokeStyle = placement.valid ? 'rgba(184, 196, 148, 0.75)' : 'rgba(224, 120, 108, 0.95)';
    ctx.lineWidth = lw;
    ctx.setLineDash([fs * 0.55, fs * 0.4]);
    ctx.strokeRect(
      -spec.width * 0.5 - cl,
      -spec.height * 0.5 - cl,
      spec.width + cl * 2,
      spec.height + cl * 2
    );
    ctx.setLineDash([]);
    // Desaturated khaki-olive for valid placement, muted terracotta for invalid (zero neon)
    ctx.fillStyle = placement.valid ? 'rgba(156, 172, 118, 0.26)' : 'rgba(156, 62, 54, 0.28)';
    ctx.strokeStyle = placement.valid ? '#b8c494' : '#c7645c';
    ctx.lineWidth = 2.0;
    ctx.fillRect(-spec.width * 0.5, -spec.height * 0.5, spec.width, spec.height);
    ctx.strokeRect(-spec.width * 0.5, -spec.height * 0.5, spec.width, spec.height);
    if (!placement.valid) {
      // X across the footprint so invalid reads even without the label
      ctx.strokeStyle = 'rgba(224, 120, 108, 0.85)';
      ctx.lineWidth = lw * 1.3;
      ctx.beginPath();
      ctx.moveTo(-spec.width * 0.5, -spec.height * 0.5);
      ctx.lineTo(spec.width * 0.5, spec.height * 0.5);
      ctx.moveTo(spec.width * 0.5, -spec.height * 0.5);
      ctx.lineTo(-spec.width * 0.5, spec.height * 0.5);
      ctx.stroke();
    }

    ctx.fillStyle = '#cfb158';
    ctx.fillRect(spec.width * 0.5 + 1, -7, 6, 14);

    if (!placement.valid && placement.reason) {
      ctx.font = `600 ${fs}px "Plus Jakarta Sans", sans-serif`;
      const tw = ctx.measureText(placement.reason).width + fs * 1.4;
      const th = fs * 1.7;
      const ty = -spec.height * 0.5 - cl - th - fs * 0.5;
      ctx.fillStyle = 'rgba(98, 28, 24, 0.95)';
      ctx.fillRect(-tw * 0.5, ty, tw, th);
      ctx.strokeStyle = '#d48d86';
      ctx.lineWidth = lw;
      ctx.strokeRect(-tw * 0.5, ty, tw, th);
      ctx.fillStyle = '#f5ebe6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(placement.reason, 0, ty + th * 0.5 + 1);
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
    const cell = 150;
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
        const rx = (9 + this.hash01(seed + 3) * 17) * (0.55 + 0.55 * w);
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
      // Directional daylight over the whole frame. Morning (the 08:30
      // start) is clear and pale-gold from the NW with almost no SE
      // darkening; midday is a whisper; only late afternoon turns golden
      // and lets the SE corner cool down.
      const golden = h >= 15.5 && h < 18.5 ? 1 : 0;
      const morning = h >= 6 && h < 11.5 ? 1 : 0;
      const x0 = cam.x - viewW * 0.5;
      const y0 = cam.y - viewH * 0.5;
      const lightGrad = ctx.createLinearGradient(x0, y0, x0 + viewW, y0 + viewH);
      if (golden) {
        lightGrad.addColorStop(0, 'rgba(255, 176, 92, 0.12)');
        lightGrad.addColorStop(0.5, 'rgba(255, 176, 92, 0.03)');
        lightGrad.addColorStop(1, 'rgba(44, 52, 72,  0.07)');
      } else if (morning) {
        lightGrad.addColorStop(0, 'rgba(255, 228, 170, 0.09)');
        lightGrad.addColorStop(0.55, 'rgba(255, 240, 205, 0.03)');
        lightGrad.addColorStop(1, 'rgba(120, 140, 130, 0.025)');
      } else {
        lightGrad.addColorStop(0, 'rgba(255, 240, 205, 0.045)');
        lightGrad.addColorStop(0.55, 'rgba(255, 240, 205, 0.012)');
        lightGrad.addColorStop(1, 'rgba(110, 128, 122, 0.02)');
      }
      ctx.fillStyle = lightGrad;
      ctx.fillRect(x0, y0, viewW, viewH);
      // Dust motes drifting through the light (deterministic, view-culled);
      // they vanish once the rain actually starts falling.
      if (engine.rainIntensity < 0.15) {
        ctx.fillStyle = `rgba(255, 232, 190, ${golden ? 0.16 : 0.08})`;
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
      ctx.fillStyle = `rgba(148, 164, 168, ${0.015 + 0.04 * ri})`;
      ctx.fillRect(startX, startY, viewW, viewH);
      for (let i = 0; i < 5; i++) {
        const mx =
          startX +
          ((this.hash01(i * 71 + 3) * viewW + engine.time * (14 + i * 4)) % (viewW + 420)) -
          210;
        const my = startY + this.hash01(i * 97 + 11) * viewH;
        const mist = ctx.createRadialGradient(mx, my, 10, mx, my, 230 + i * 40);
        mist.addColorStop(0, `rgba(190, 204, 206, ${0.06 * ri})`);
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
        const g = vCtx.createRadialGradient(cx, cy, r * 0.68, cx, cy, r);
        g.addColorStop(0, 'rgba(20, 20, 14, 0)');
        g.addColorStop(0.84, 'rgba(20, 20, 14, 0.05)');
        g.addColorStop(1, 'rgba(22, 20, 13, 0.12)');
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
