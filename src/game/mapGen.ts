import {
  CapturePoint,
  Civilian,
  FarmSite,
  PropItem,
  UrbanBuilding,
  UrbanBuildingKind,
} from './types';
import { ROAD_WIDTH } from './scale';

export const WORLD_WIDTH = 4800;
export const WORLD_HEIGHT = 2800;

export const RIVER_BASE_X = 1650; // River runs between West city and Central Neutral city
export const RIVER_WIDTH = 145;

export const BRIDGES = [
  { x: 1650, y: 780, width: 220, height: 78 },
  { x: 1650, y: 1920, width: 220, height: 78 },
];

// Item 6 (playtest): roads narrowed so an avenue (54-58) reads narrower
// than a house block (66+) and a dirt track (36) fits one vehicle. Width is
// the single source of truth: rendering, roadSurfaceAt (mud speed),
// isOnRoad (placement/mapGen margins) all read it, so visual and logical
// widths stay coherent. No road pathfinding exists to retune.
export const MAIN_ROADS: Array<{ x1: number; y1: number; x2: number; y2: number; width: number; paved: boolean }> = [
  // West base to North bridge to Center City to East base
  { x1: 420, y1: 1400, x2: 960, y2: 780, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 960, y1: 780, x2: 2400, y2: 780, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 2400, y1: 780, x2: 3920, y2: 1400, width: ROAD_WIDTH.avenue, paved: true },
  // West base to South bridge to Center City to East base
  { x1: 420, y1: 1400, x2: 960, y2: 1920, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 960, y1: 1920, x2: 2400, y2: 1920, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 2400, y1: 1920, x2: 3920, y2: 1400, width: ROAD_WIDTH.avenue, paved: true },
  // West & East starting mini-city cross streets
  { x1: 240, y1: 1120, x2: 860, y2: 1120, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 240, y1: 1680, x2: 860, y2: 1680, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 3900, y1: 1120, x2: 4520, y2: 1120, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 3900, y1: 1680, x2: 4520, y2: 1680, width: ROAD_WIDTH.localStreet, paved: true },
  // Central Avenue North-South through Neutral City (A -> B -> C)
  { x1: 2400, y1: 540, x2: 2400, y2: 2260, width: ROAD_WIDTH.centralAvenue, paved: true },
  // Cross avenue through B
  { x1: 1960, y1: 1400, x2: 3200, y2: 1400, width: ROAD_WIDTH.crossAvenue, paved: true },
  // Dirt roads to farms
  { x1: 520, y1: 1400, x2: 780, y2: 430, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 4240, y1: 1400, x2: 3960, y2: 2340, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 2400, y1: 2260, x2: 2400, y2: 2510, width: ROAD_WIDTH.dirt, paved: false },
];

export function getRiverCenterX(y: number): number {
  return RIVER_BASE_X + Math.sin(y * 0.0028) * 115 + Math.cos(y * 0.0062) * 35;
}

export function isOnBridge(x: number, y: number): boolean {
  for (const b of BRIDGES) {
    const cx = getRiverCenterX(b.y);
    if (Math.abs(x - cx) <= b.width * 0.55 && Math.abs(y - b.y) <= b.height * 0.52) {
      return true;
    }
  }
  return false;
}

export function isPointInRiver(x: number, y: number): boolean {
  if (isOnBridge(x, y)) return false;
  const rx = getRiverCenterX(y);
  return Math.abs(x - rx) <= RIVER_WIDTH * 0.5;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function isOnRoad(x: number, y: number, extraMargin = 0): boolean {
  for (const r of MAIN_ROADS) {
    if (distToSegment(x, y, r.x1, r.y1, r.x2, r.y2) <= r.width * 0.5 + extraMargin) {
      return true;
    }
  }
  return false;
}

/** Closest road segment to a point, with the closest point on it. Used by
 *  placement validation to name/highlight the exact road blocking a build. */
export function nearestRoad(
  x: number,
  y: number
): { road: (typeof MAIN_ROADS)[number]; dist: number; cx: number; cy: number } {
  let best: { road: (typeof MAIN_ROADS)[number]; dist: number; cx: number; cy: number } | null =
    null;
  for (const r of MAIN_ROADS) {
    const dx = r.x2 - r.x1;
    const dy = r.y2 - r.y1;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((x - r.x1) * dx + (y - r.y1) * dy) / lenSq));
    const cx = r.x1 + t * dx;
    const cy = r.y1 + t * dy;
    const dist = Math.hypot(x - cx, y - cy);
    if (!best || dist < best.dist) best = { road: r, dist, cx, cy };
  }
  return best!;
}

/** Surface under a point for rain/mud movement: paved holds up, dirt turns
 *  to mud, open ground is in between. Null = off-road terrain. */
export function roadSurfaceAt(x: number, y: number): 'paved' | 'dirt' | null {
  let dirt = false;
  for (const r of MAIN_ROADS) {
    if (distToSegment(x, y, r.x1, r.y1, r.x2, r.y2) <= r.width * 0.5) {
      if (r.paved) return 'paved';
      dirt = true;
    }
  }
  return dirt ? 'dirt' : null;
}

const HOUSE_COLORS = ['#c4a85c', '#5e84a3', '#c8c3b6', '#698f70', '#b5745a'];

export const CITY_ZONE_RADIUS = 580;

export interface GeneratedMapData {
  urbanBuildings: UrbanBuilding[];
  farms: FarmSite[];
  capturePoints: CapturePoint[];
  props: PropItem[];
  civilians: Civilian[];
  westBase: { x: number; y: number };
  eastBase: { x: number; y: number };
  westCityHouseCount: number;
  eastCityHouseCount: number;
}

export function generateBrazilianMap(playerSide: 'west' | 'east'): GeneratedMapData {
  const westBase = { x: 500, y: 1400 };
  const eastBase = { x: 4260, y: 1400 };

  const capturePoints: CapturePoint[] = [
    { id: 'A', name: 'Ponto A · Praça Norte', x: 2400, y: 780, radius: 165, owner: 'rebel', capturingTeam: null, progress: 0 },
    { id: 'B', name: 'Ponto B · Mercado Central', x: 2400, y: 1400, radius: 185, owner: 'rebel', capturingTeam: null, progress: 0 },
    { id: 'C', name: 'Ponto C · Distrito Sul', x: 2400, y: 1940, radius: 165, owner: 'rebel', capturingTeam: null, progress: 0 },
  ];

  const farms: FarmSite[] = [
    {
      id: 1,
      name: 'Fazenda Boa Esperança (Oeste)',
      x: 780,
      y: 380,
      width: 340,
      height: 220,
      ownerTeam: playerSide === 'west' ? 'player' : 'enemy',
      harvester: { x: 740, y: 360, angle: 0, progress: 0, storedFood: 12, phase: 0 },
      truck: {
        x: 790,
        y: 440,
        angle: Math.PI / 2,
        state: 'at_farm',
        cargo: 0,
        maxCargo: 45,
        hp: 340,
        maxHp: 340,
        respawnTimer: 0,
      },
    },
    {
      id: 2,
      name: 'Fazenda São Jorge (Leste)',
      x: 3980,
      y: 2360,
      width: 340,
      height: 220,
      ownerTeam: playerSide === 'east' ? 'player' : 'enemy',
      harvester: { x: 3940, y: 2340, angle: 0, progress: 0, storedFood: 12, phase: 0 },
      truck: {
        x: 3990,
        y: 2410,
        angle: -Math.PI / 2,
        state: 'at_farm',
        cargo: 0,
        maxCargo: 45,
        hp: 340,
        maxHp: 340,
        respawnTimer: 0,
      },
    },
    {
      id: 3,
      name: 'Fazenda Vale Verde (Central)',
      x: 2400,
      y: 2530,
      width: 360,
      height: 210,
      ownerTeam: 'neutral',
      harvester: { x: 2350, y: 2510, angle: 0, progress: 0, storedFood: 10, phase: 0 },
      truck: {
        x: 2420,
        y: 2575,
        angle: 0,
        state: 'at_farm',
        cargo: 0,
        maxCargo: 50,
        hp: 340,
        maxHp: 340,
        respawnTimer: 0,
      },
    },
  ];

  const urbanBuildings: UrbanBuilding[] = [];
  let nextId = 1;

  const canPlaceUrban = (x: number, y: number, w: number, h: number): boolean => {
    if (isPointInRiver(x, y) || isOnRoad(x, y, 36)) return false;
    for (const cp of capturePoints) {
      if (Math.hypot(x - cp.x, y - cp.y) < 115) return false;
    }
    for (const b of urbanBuildings) {
      if (
        Math.abs(x - b.x) < (w + b.width) * 0.5 + 24 &&
        Math.abs(y - b.y) < (h + b.height) * 0.5 + 24
      ) {
        return false;
      }
    }
    return true;
  };

  const addUrban = (
    kind: UrbanBuildingKind,
    x: number,
    y: number,
    w: number,
    h: number,
    wallColor?: string,
    ownerTeam: UrbanBuilding['ownerTeam'] = 'neutral'
  ) => {
    const maxHpMap: Record<UrbanBuildingKind, number> = {
      casa: 480,
      apartamento: 900,
      mercado: 820,
      escola: 860,
      posto_saude: 760,
      igreja: 780,
      praca: 9999,
    };
    urbanBuildings.push({
      id: nextId++,
      kind,
      x,
      y,
      width: w,
      height: h,
      rotation: 0,
      wallColor: wallColor ?? HOUSE_COLORS[nextId % HOUSE_COLORS.length],
      roofColor: kind === 'apartamento' ? '#585c63' : kind === 'mercado' ? '#4f6d82' : '#964933',
      hp: maxHpMap[kind],
      maxHp: maxHpMap[kind],
      damageState: 'inteiro',
      garrisonSquadIds: [],
      ownerTeam,
    });
  };

  // Starting Mini-Cities around West & East HQs (13 houses/apartments/services each, leaving inner build pad & roads clear)
  const westOwner: UrbanBuilding['ownerTeam'] = playerSide === 'west' ? 'player' : 'enemy';
  const eastOwner: UrbanBuilding['ownerTeam'] = playerSide === 'east' ? 'player' : 'enemy';

  const cityRoleCycle: Array<{ kind: UrbanBuildingKind; w: number; h: number }> = [
    { kind: 'casa', w: 66, h: 52 },
    { kind: 'casa', w: 68, h: 54 },
    { kind: 'apartamento', w: 86, h: 64 },
    { kind: 'casa', w: 64, h: 52 },
    { kind: 'mercado', w: 84, h: 58 },
    { kind: 'casa', w: 66, h: 52 },
    { kind: 'casa', w: 66, h: 52 },
    { kind: 'apartamento', w: 86, h: 64 },
    { kind: 'casa', w: 66, h: 52 },
    { kind: 'posto_saude', w: 82, h: 58 },
    { kind: 'casa', w: 68, h: 54 },
    { kind: 'casa', w: 66, h: 52 },
    { kind: 'igreja', w: 74, h: 78 },
  ];

  const placeMiniCity = (baseX: number, baseY: number, owner: UrbanBuilding['ownerTeam']): number => {
    // Balanced North + Flanks + South residential blocks around HQ
    const offsets: Array<[number, number]> = [
      [-230, -420], [-120, -420], [10, -420], [140, -420], [260, -420],
      [-340, -230], [320, -230],
      [-340, -135], [-230, -135], [220, -135], [320, -135],
      [-340, 145], [320, 145],
      [-340, 240], [-230, 240], [220, 240], [320, 240],
      [-230, 390], [-110, 390], [20, 390], [150, 390], [270, 390],
      [-230, 480], [30, 480], [260, 480],
    ];
    let count = 0;
    for (const [dx, dy] of offsets) {
      if (count >= 13) break;
      const spec = cityRoleCycle[count % cityRoleCycle.length];
      const lx = baseX + dx;
      const ly = baseY + dy;
      if (canPlaceUrban(lx, ly, spec.w, spec.h)) {
        addUrban(spec.kind, lx, ly, spec.w, spec.h, undefined, owner);
        count++;
      }
    }
    return count;
  };

  const westCityHouseCount = placeMiniCity(westBase.x, westBase.y, westOwner);
  const eastCityHouseCount = placeMiniCity(eastBase.x, eastBase.y, eastOwner);

  // Landmarks in the Neutral Central City
  addUrban('mercado', 2240, 1265, 118, 76, '#c8c3b6');
  addUrban('escola', 2560, 1260, 124, 78, '#cbc6b8');
  addUrban('posto_saude', 2245, 1545, 102, 70, '#d2d0c8');
  addUrban('igreja', 2555, 1555, 86, 106, '#cbc6ba');
  addUrban('praca', 2400, 780, 130, 130, '#8d9986');

  // Procedural residential & apartment blocks in central city (between X: 1940..3040, Y: 540..2200)
  const rngSeed = 20261215;
  let s = rngSeed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let attempt = 0; attempt < 150 && urbanBuildings.length < 62; attempt++) {
    const cx = 1960 + rand() * 1080;
    const cy = 540 + rand() * 1640;
    const isApt = rand() < 0.28;
    const w = isApt ? 94 : 62 + Math.floor(rand() * 14);
    const h = isApt ? 74 : 52 + Math.floor(rand() * 12);
    if (canPlaceUrban(cx, cy, w, h)) {
      addUrban(isApt ? 'apartamento' : 'casa', cx, cy, w, h);
    }
  }

  // Some peripheral houses near West and East approaches
  const flankClusters = [
    { cx: 1120, cy: 960 },
    { cx: 1140, cy: 1750 },
    { cx: 3660, cy: 960 },
    { cx: 3640, cy: 1750 },
  ];
  for (const fc of flankClusters) {
    for (let i = 0; i < 3; i++) {
      const x = fc.cx + (rand() - 0.5) * 240;
      const y = fc.cy + (rand() - 0.5) * 200;
      if (canPlaceUrban(x, y, 66, 54)) {
        addUrban(i === 0 ? 'apartamento' : 'casa', x, y, i === 0 ? 88 : 64, i === 0 ? 68 : 52);
      }
    }
  }

  // Props (trees, palms, street lamps, rebel barricades, parked cars, crates, fences)
  const props: PropItem[] = [];
  let propId = 1;

  const isInsideUrban = (x: number, y: number, pad = 16) =>
    urbanBuildings.some((b) => Math.abs(x - b.x) < b.width * 0.5 + pad && Math.abs(y - b.y) < b.height * 0.5 + pad);

  const isInsideFarm = (x: number, y: number, pad = 18) =>
    farms.some((f) => Math.abs(x - f.x) < f.width * 0.5 + pad && Math.abs(y - f.y) < f.height * 0.5 + pad);

  // 1. Natural tree groves & river-edge palms
  const groveCenters: Array<{ x: number; y: number; count: number; palmChance: number }> = [];
  for (let i = 0; i < 36; i++) {
    const gx = 160 + rand() * (WORLD_WIDTH - 320);
    const gy = 140 + rand() * (WORLD_HEIGHT - 280);
    if (isPointInRiver(gx, gy) || isOnRoad(gx, gy, 55)) continue;
    if (Math.hypot(gx - westBase.x, gy - westBase.y) < 430) continue;
    if (Math.hypot(gx - eastBase.x, gy - eastBase.y) < 430) continue;
    if (isInsideFarm(gx, gy, 35) || isInsideUrban(gx, gy, 40)) continue;
    groveCenters.push({
      x: gx,
      y: gy,
      count: 4 + Math.floor(rand() * 5),
      palmChance: Math.abs(gx - getRiverCenterX(gy)) < 260 ? 0.55 : 0.22,
    });
  }
  for (const g of groveCenters) {
    for (let k = 0; k < g.count; k++) {
      const a = rand() * Math.PI * 2;
      const d = 14 + rand() * 88;
      const px = g.x + Math.cos(a) * d;
      const py = g.y + Math.sin(a) * d;
      if (px < 80 || px > WORLD_WIDTH - 80 || py < 80 || py > WORLD_HEIGHT - 80) continue;
      if (isPointInRiver(px, py) || isOnRoad(px, py, 32)) continue;
      if (Math.hypot(px - westBase.x, py - westBase.y) < 400) continue;
      if (Math.hypot(px - eastBase.x, py - eastBase.y) < 400) continue;
      if (isInsideFarm(px, py, 24) || isInsideUrban(px, py, 24)) continue;

      props.push({
        id: propId++,
        kind: rand() < g.palmChance ? 'palm' : 'tree',
        x: px,
        y: py,
        rotation: rand() * Math.PI * 2,
        scale: 0.78 + rand() * 0.52,
        color: rand() < 0.5 ? '#2d4723' : '#38542a',
      });
    }
  }

  // 2. Street utility poles / lamps neatly lining paved roads & central city avenues
  for (const r of MAIN_ROADS) {
    if (!r.paved) continue;
    const dx = r.x2 - r.x1;
    const dy = r.y2 - r.y1;
    const len = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const nx = -dy / Math.max(1, len);
    const ny = dx / Math.max(1, len);
    const steps = Math.floor(len / 230);
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      const side = k % 2 === 0 ? 1 : -1;
      const lx = r.x1 + dx * t + nx * (r.width * 0.5 + 14) * side;
      const ly = r.y1 + dy * t + ny * (r.width * 0.5 + 14) * side;
      if (isPointInRiver(lx, ly) || isInsideUrban(lx, ly, 8)) continue;
      props.push({
        id: propId++,
        kind: 'lamp',
        x: lx,
        y: ly,
        rotation: angle + (side === 1 ? Math.PI / 2 : -Math.PI / 2),
        scale: 1,
        color: '#4f524c',
      });
    }
  }

  // 3. Rebel barricades on central city approaches
  const barricadeSpots = [
    { x: 2040, y: 780, rot: Math.PI / 2 },
    { x: 2040, y: 1920, rot: Math.PI / 2 },
    { x: 2780, y: 780, rot: Math.PI / 2 },
    { x: 2780, y: 1920, rot: Math.PI / 2 },
    { x: 2400, y: 1090, rot: 0 },
    { x: 2400, y: 1690, rot: 0 },
  ];
  for (const bs of barricadeSpots) {
    props.push({
      id: propId++,
      kind: 'barricade',
      x: bs.x,
      y: bs.y,
      rotation: bs.rot,
      scale: 1,
      color: '#3f3f46',
    });
    props.push({
      id: propId++,
      kind: 'crates',
      x: bs.x + (bs.rot === 0 ? 44 : 16),
      y: bs.y + (bs.rot === 0 ? 18 : 44),
      rotation: bs.rot,
      scale: 1,
      color: '#6e5739',
    });
  }

  // 4. Parked & wrecked civilian cars aligned alongside city streets & urban blocks
  const carColors = ['#8c8f88', '#68747c', '#7c3c36', '#4a5c6e', '#947846', '#9e9b90'];
  let carCount = 0;
  for (const r of MAIN_ROADS) {
    if (!r.paved) continue;
    const dx = r.x2 - r.x1;
    const dy = r.y2 - r.y1;
    const len = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const nx = -dy / Math.max(1, len);
    const ny = dx / Math.max(1, len);
    const numSpots = Math.min(4, Math.floor(len / 340));
    for (let k = 1; k <= numSpots && carCount < 20; k++) {
      const t = (k + rand() * 0.35) / (numSpots + 1);
      const side = rand() < 0.5 ? 1 : -1;
      const cx = r.x1 + dx * t + nx * (r.width * 0.5 + 16) * side;
      const cy = r.y1 + dy * t + ny * (r.width * 0.5 + 16) * side;
      if (cx < 900 || cx > 3900) continue;
      if (isPointInRiver(cx, cy) || isOnBridge(cx, cy) || isInsideUrban(cx, cy, 14)) continue;
      props.push({
        id: propId++,
        kind: rand() < 0.28 ? 'car_wreck' : 'car',
        x: cx,
        y: cy,
        rotation: angle + (rand() - 0.5) * 0.14,
        scale: 1,
        color: carColors[carCount % carColors.length],
      });
      carCount++;
    }
  }

  // 5. Crates & Fences near urban landmarks, houses & farms
  for (const ub of urbanBuildings) {
    if (ub.kind === 'praca') continue;
    if (ub.kind === 'mercado' || ub.kind === 'escola' || ub.kind === 'posto_saude') {
      props.push({
        id: propId++,
        kind: 'crates',
        x: ub.x + ub.width * 0.5 + 14,
        y: ub.y + 8,
        rotation: 0.15,
        scale: 1,
        color: '#6b5638',
      });
    } else if (ub.kind === 'casa' && rand() < 0.55) {
      props.push({
        id: propId++,
        kind: 'fence',
        x: ub.x,
        y: ub.y + ub.height * 0.5 + 11,
        rotation: 0,
        scale: ub.width * 0.85,
        color: '#5c4630',
      });
    }
  }

  for (const f of farms) {
    props.push({
      id: propId++,
      kind: 'fence',
      x: f.x,
      y: f.y - f.height * 0.5 - 6,
      rotation: 0,
      scale: f.width * 0.8,
      color: '#5a442d',
    });
    props.push({
      id: propId++,
      kind: 'crates',
      x: f.x + f.width * 0.28 - 22,
      y: f.y + f.height * 0.12 + 48,
      rotation: 0,
      scale: 1,
      color: '#735a38',
    });
  }

  // Civilians patrolling, working near markets/farms/houses, and ready to flee combat
  const civilians: Civilian[] = [];
  const shirtPalette = ['#c9c5ba', '#b89a56', '#5e7e99', '#9c5a4d', '#5c8266', '#9ca39e'];
  const workSpots: Array<{ x: number; y: number }> = [
    ...farms.map((f) => ({ x: f.x + 30, y: f.y + 20 })),
    ...urbanBuildings
      .filter((ub) => ub.kind === 'mercado' || ub.kind === 'posto_saude' || ub.kind === 'casa')
      .slice(0, 14)
      .map((ub) => ({ x: ub.x + ub.width * 0.5 + 14, y: ub.y + 10 })),
  ];

  for (let i = 0; i < 30; i++) {
    const isWestCiv = i < 4;
    const isEastCiv = i >= 4 && i < 8;
    const hx = isWestCiv
      ? westBase.x + (rand() - 0.5) * 420
      : isEastCiv
      ? eastBase.x + (rand() - 0.5) * 420
      : 2120 + rand() * 580;
    const hy = isWestCiv || isEastCiv
      ? 1100 + rand() * 600
      : 760 + rand() * 1200;
    const ws = workSpots[i % Math.max(1, workSpots.length)] ?? { x: hx, y: hy };
    const startWorking = i % 3 === 0;
    civilians.push({
      id: i + 1,
      x: startWorking ? ws.x : hx,
      y: startWorking ? ws.y : hy,
      targetX: hx + (rand() - 0.5) * 160,
      targetY: hy + (rand() - 0.5) * 160,
      workX: ws.x,
      workY: ws.y,
      homeX: hx,
      homeY: hy,
      activity: startWorking ? 'working' : 'patrolling',
      workTimer: startWorking ? 6 + rand() * 8 : 0,
      animPhase: rand() * Math.PI * 2,
      shirtColor: shirtPalette[i % shirtPalette.length],
      speed: 22 + rand() * 10,
      panic: false,
    });
  }

  return {
    urbanBuildings,
    farms,
    capturePoints,
    props,
    civilians,
    westBase,
    eastBase,
    westCityHouseCount,
    eastCityHouseCount,
  };
}
