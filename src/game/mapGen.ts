import {
  CapturePoint,
  Civilian,
  FarmSite,
  PropItem,
  TacticalZone,
  UrbanBuilding,
  UrbanBuildingKind,
} from './types';
import { BUILDING_FOOTPRINT_SCALE, ROAD_WIDTH } from './scale';

// Rodada P (David 22:49): mapa maior com respiro entre cidades/pontos.
// Coordenadas autorais antigas foram expandidas x1,40 / y1,35; larguras de
// via e balística não mudam (scale.ts), só o espaço entre as coisas.
//
// Item 6 (David 15/12 23:54): respiro de novo, sem quebrar nada que já
// funciona. Todo o layout continua autorado no espaço antigo (6720x3780) e
// é projetado uma única vez por EXPAND_X/EXPAND_Y: posições das bases, rio,
// pontes, estradas e de cada entidade gerada são multiplicadas; tamanhos
// (prédio, fazenda, largura de via, alcance, escala do boneco) NÃO mudam.
// O que cresce é a distância entre base, cidade central, pontos e flancos —
// a marcha, a linha de suprimento e o flanco ficam mais longos e legíveis,
// e sobra chão para colina, mata e gargalo sem apertar a cidade.
export const MAP_EXPANSION_X = 1.4;
export const MAP_EXPANSION_Y = 1.35;
export const EXPAND_X = 1.22;
export const EXPAND_Y = 1.18;
export const WORLD_WIDTH = Math.round(6720 * EXPAND_X); // 8198
export const WORLD_HEIGHT = Math.round(3780 * EXPAND_Y); // 4460
/** Authored-space -> world-space projection (positions only, never sizes). */
export const sx = (x: number) => Math.round(x * EXPAND_X);
export const sy = (y: number) => Math.round(y * EXPAND_Y);
export const WEST_BASE = { x: sx(700), y: sy(1890) };
export const EAST_BASE = { x: sx(5964), y: sy(1890) };

export const RIVER_BASE_X = sx(2310); // River runs between West city and Central Neutral city
export const RIVER_WIDTH = 195;

// Item 6: duas pontes estreitas novas (norte e sul) viram os gargalos dos
// flancos — um veículo por vez, infantaria espremida, emboscada natural.
// As duas pontes largas originais seguem sendo a rota rápida e exposta.
export const BRIDGES = [
  { x: sx(2310), y: sy(1053), width: 310, height: 92 },
  { x: sx(2310), y: sy(2592), width: 310, height: 92 },
  { x: sx(2310), y: sy(560), width: 210, height: 58 },
  { x: sx(2310), y: sy(3290), width: 210, height: 58 },
];

const AUTHORED_ROADS: Array<{ x1: number; y1: number; x2: number; y2: number; width: number; paved: boolean }> = [
  { x1: 588, y1: 1890, x2: 1344, y2: 1053, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 1344, y1: 1053, x2: 3360, y2: 1053, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 3360, y1: 1053, x2: 5488, y2: 1890, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 588, y1: 1890, x2: 1344, y2: 2592, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 1344, y1: 2592, x2: 3360, y2: 2592, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 3360, y1: 2592, x2: 5488, y2: 1890, width: ROAD_WIDTH.avenue, paved: true },
  { x1: 336, y1: 1512, x2: 1204, y2: 1512, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 336, y1: 2268, x2: 1204, y2: 2268, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 5460, y1: 1512, x2: 6328, y2: 1512, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 5460, y1: 2268, x2: 6328, y2: 2268, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 3360, y1: 729, x2: 3360, y2: 3051, width: ROAD_WIDTH.centralAvenue, paved: true },
  { x1: 2744, y1: 1890, x2: 4480, y2: 1890, width: ROAD_WIDTH.crossAvenue, paved: true },
  { x1: 728, y1: 1890, x2: 1092, y2: 580, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 5936, y1: 1890, x2: 5544, y2: 3159, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 3360, y1: 3051, x2: 3360, y2: 3388, width: ROAD_WIDTH.dirt, paved: false },
  // Item 6 — flanco norte: picada de terra pela Ponte Velha (estreita),
  // contornando a cidade pela Colina do Mirante. Lenta na lama, fora da
  // avenida: rota de flanco/emboscada, não a rota rápida.
  { x1: 760, y1: 1420, x2: 1500, y2: 640, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 1500, y1: 640, x2: 2310, y2: 560, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 2310, y1: 560, x2: 3360, y2: 600, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 3360, y1: 600, x2: 4700, y2: 620, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 4700, y1: 620, x2: 5900, y2: 1420, width: ROAD_WIDTH.dirt, paved: false },
  // Item 6 — flanco sul: picada pelo Vau Sul (ponte estreita), passando
  // pela Mata do Flanco e pela fazenda central. Corta a logística de quem
  // só olha para a avenida sul.
  { x1: 760, y1: 2380, x2: 1500, y2: 3180, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 1500, y1: 3180, x2: 2310, y2: 3290, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 2310, y1: 3290, x2: 3360, y2: 3260, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 3360, y1: 3260, x2: 4750, y2: 3220, width: ROAD_WIDTH.dirt, paved: false },
  { x1: 4750, y1: 3220, x2: 5900, y2: 2380, width: ROAD_WIDTH.dirt, paved: false },
  // Item 6 — ruas estreitas da cidade central: atalho de infantaria entre
  // A-B e B-C fora da avenida central; a guarnição ao redor manda na rua.
  { x1: 3050, y1: 1053, x2: 3050, y2: 1890, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 3680, y1: 1890, x2: 3680, y2: 2619, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 3050, y1: 1470, x2: 3680, y2: 1470, width: ROAD_WIDTH.localStreet, paved: true },
  { x1: 3050, y1: 2260, x2: 3680, y2: 2260, width: ROAD_WIDTH.localStreet, paved: true },
];

export const MAIN_ROADS: Array<{ x1: number; y1: number; x2: number; y2: number; width: number; paved: boolean }> =
  AUTHORED_ROADS.map((r) => ({ x1: sx(r.x1), y1: sy(r.y1), x2: sx(r.x2), y2: sy(r.y2), width: r.width, paved: r.paved }));

/** Item 6: terreno tático nomeado. Não é ponto de captura nem rende renda —
 *  é chão que muda a decisão: altura que atira melhor, gargalo que segura
 *  coluna, mata que esconde emboscada, encruzilhada que corta comboio. */
export const TACTICAL_ZONES: TacticalZone[] = [
  { id: 'mirante', name: 'Colina do Mirante', kind: 'colina', x: sx(3360), y: sy(430), radius: 330, note: 'Altura sobre o flanco norte: quem atira daqui acerta mais forte.' },
  { id: 'ponte_velha', name: 'Ponte Velha', kind: 'ponte_estreita', x: sx(2310), y: sy(560), radius: 190, note: 'Gargalo norte: um veículo por vez.' },
  { id: 'vau_sul', name: 'Vau Sul', kind: 'ponte_estreita', x: sx(2310), y: sy(3290), radius: 190, note: 'Gargalo sul: um veículo por vez.' },
  { id: 'mata_flanco', name: 'Mata do Flanco', kind: 'mata', x: sx(4350), y: sy(3150), radius: 360, note: 'Mata fechada sobre a picada sul: emboscada e corte de comboio.' },
  { id: 'mata_rio', name: 'Mata do Rio', kind: 'mata', x: sx(1850), y: sy(1500), radius: 330, note: 'Mata na margem oeste do rio, entre as duas pontes largas.' },
  { id: 'encruzilhada', name: 'Encruzilhada da Logística', kind: 'encruzilhada', x: sx(4480), y: sy(1890), radius: 240, note: 'Onde a avenida cruza a saída leste: sentar aqui corta suprimento.' },
  { id: 'beco_mercado', name: 'Beco do Mercado', kind: 'rua_estreita', x: sx(3050), y: sy(1470), radius: 200, note: 'Rua estreita entre A e B: infantaria passa, blindado sofre.' },
  { id: 'morro_sul', name: 'Morro do Sul', kind: 'colina', x: sx(1800), y: sy(3050), radius: 310, note: 'Altura sobre a picada sul e o Vau.' },
];

/** Item 6: altura analítica do terreno (0 planície .. 1 topo). Colinas são
 *  gaussianas nos pontos nomeados + ombros menores; cidade, bases e rio
 *  ficam planos. O motor usa isto no dano (atirar de cima rende mais,
 *  atirar morro acima rende menos) e o render desenha pedra/mato no topo
 *  para a altura ser legível na tela. Barato: 6 gaussianas por consulta. */
const HILLS: Array<{ x: number; y: number; r: number; h: number }> = [
  { x: sx(3360), y: sy(430), r: 420, h: 1 },
  { x: sx(1800), y: sy(3050), r: 390, h: 0.9 },
  { x: sx(5050), y: sy(760), r: 430, h: 0.8 },
  { x: sx(1500), y: sy(900), r: 380, h: 0.65 },
  { x: sx(5200), y: sy(2950), r: 400, h: 0.7 },
  { x: sx(4350), y: sy(3150), r: 460, h: 0.45 },
];
export function elevationAt(x: number, y: number): number {
  let e = 0;
  for (const hill of HILLS) {
    const dx = x - hill.x;
    const dy = y - hill.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > hill.r * hill.r * 4) continue;
    e = Math.max(e, hill.h * Math.exp(-d2 / (hill.r * hill.r)));
  }
  return Math.min(1, e);
}

export function getRiverCenterX(y: number): number {
  return RIVER_BASE_X + (Math.sin((y / EXPAND_Y) * 0.0028) * 115 + Math.cos((y / EXPAND_Y) * 0.0062) * 35) * EXPAND_X;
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

/** Generation runs in authored space; these mirror isOnRoad/isPointInRiver
 *  there so placement checks stay coherent before the EXPAND projection. */
const AUTHORED_BRIDGES = [
  { x: 2310, y: 1053, width: 310, height: 92 },
  { x: 2310, y: 2592, width: 310, height: 92 },
  { x: 2310, y: 560, width: 210, height: 58 },
  { x: 2310, y: 3290, width: 210, height: 58 },
];
function authoredRiverX(y: number): number {
  return 2310 + Math.sin(y * 0.0028) * 115 + Math.cos(y * 0.0062) * 35;
}
function isInRiverAuthored(x: number, y: number): boolean {
  for (const b of AUTHORED_BRIDGES) {
    if (Math.abs(x - authoredRiverX(b.y)) <= b.width * 0.55 && Math.abs(y - b.y) <= b.height * 0.52) return false;
  }
  return Math.abs(x - authoredRiverX(y)) <= RIVER_WIDTH * 0.5;
}
function isOnRoadAuthored(x: number, y: number, extraMargin = 0): boolean {
  for (const r of AUTHORED_ROADS) {
    if (distToSegment(x, y, r.x1, r.y1, r.x2, r.y2) <= r.width * 0.5 + extraMargin) return true;
  }
  return false;
}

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

/** Rodada 2: road route between two points over the MAIN_ROADS graph.
 *  Convoys drive the avenue/dirt network (crossing the river on a bridge)
 *  instead of cutting cross-country, so the supply line is a physical,
 *  predictable road an enemy can sit on and an escort can cover. Only the
 *  first/last leg is off-road (hub/FOB/farm apron to the nearest road).
 *  Dijkstra over road endpoints plus the entry/exit projection points;
 *  paved kilometres cost less than dirt, off-road legs cost most, and a
 *  leg that would ford the river is rejected outright. */
export function roadRoute(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): Array<{ x: number; y: number }> {
  const legCrossesRiver = (x1: number, y1: number, x2: number, y2: number): boolean => {
    const steps = Math.max(2, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 45));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (isPointInRiver(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return true;
    }
    return false;
  };

  interface Node { x: number; y: number }
  const nodes: Node[] = [];
  const nodeIndex = new Map<string, number>();
  const addNode = (x: number, y: number): number => {
    const key = `${Math.round(x)},${Math.round(y)}`;
    const hit = nodeIndex.get(key);
    if (hit !== undefined) return hit;
    nodes.push({ x, y });
    nodeIndex.set(key, nodes.length - 1);
    return nodes.length - 1;
  };
  const adj: Array<Array<{ to: number; cost: number }>> = [];
  const addEdge = (a: number, b: number, cost: number) => {
    (adj[a] ??= []).push({ to: b, cost });
    (adj[b] ??= []).push({ to: a, cost });
  };

  const roadEnds: Array<{ a: number; b: number; paved: boolean }> = [];
  for (const r of MAIN_ROADS) {
    const a = addNode(r.x1, r.y1);
    const b = addNode(r.x2, r.y2);
    roadEnds.push({ a, b, paved: r.paved });
    addEdge(a, b, Math.hypot(r.x2 - r.x1, r.y2 - r.y1) * (r.paved ? 1 : 1.3));
  }

  // Virtual entry/exit: projection of each endpoint onto every road whose
  // off-road leg does not ford the river.
  const attach = (px: number, py: number): number => {
    const self = addNode(px, py);
    MAIN_ROADS.forEach((r, ri) => {
      const dx = r.x2 - r.x1;
      const dy = r.y2 - r.y1;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - r.x1) * dx + (py - r.y1) * dy) / lenSq));
      const cx = r.x1 + t * dx;
      const cy = r.y1 + t * dy;
      if (legCrossesRiver(px, py, cx, cy)) return;
      const proj = addNode(cx, cy);
      addEdge(self, proj, Math.hypot(px - cx, py - cy) * 1.7 + 30);
      const { a, b, paved } = roadEnds[ri];
      const w = paved ? 1 : 1.3;
      addEdge(proj, a, Math.hypot(cx - nodes[a].x, cy - nodes[a].y) * w);
      addEdge(proj, b, Math.hypot(cx - nodes[b].x, cy - nodes[b].y) * w);
    });
    return self;
  };
  const start = attach(fromX, fromY);
  const goal = attach(toX, toY);
  // Same-road shortcut: entry and exit projections on one segment connect
  // directly (Dijkstra finds it via the shared projection nodes/ends, but
  // a short hop should not detour to a junction and back).
  if (!legCrossesRiver(fromX, fromY, toX, toY)) {
    addEdge(start, goal, Math.hypot(toX - fromX, toY - fromY) * 1.7 + 60);
  }

  const dist = new Array(nodes.length).fill(Infinity);
  const prev = new Array(nodes.length).fill(-1);
  const done = new Array(nodes.length).fill(false);
  dist[start] = 0;
  for (;;) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
    }
    if (u === -1 || u === goal) break;
    done[u] = true;
    for (const e of adj[u] ?? []) {
      const nd = dist[u] + e.cost;
      if (nd < dist[e.to]) { dist[e.to] = nd; prev[e.to] = u; }
    }
  }
  if (!isFinite(dist[goal])) return [{ x: fromX, y: fromY }, { x: toX, y: toY }];
  const path: Array<{ x: number; y: number }> = [];
  for (let u = goal; u !== -1; u = prev[u]) path.push({ x: nodes[u].x, y: nodes[u].y });
  path.reverse();
  // Drop near-duplicate / collinear waypoints so the truck drives clean legs.
  const clean: Array<{ x: number; y: number }> = [];
  for (const pt of path) {
    const last = clean[clean.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 24) clean.push(pt);
  }
  if (clean.length === 0 || Math.hypot(clean[clean.length - 1].x - toX, clean[clean.length - 1].y - toY) > 1) {
    clean.push({ x: toX, y: toY });
  }
  return clean;
}

/** Sample points along a route polyline (~every `step` units), used to
 *  test who is sitting on the supply line. */
export function routeSamples(
  route: Array<{ x: number; y: number }>,
  step = 110
): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 0; i + 1 < route.length; i++) {
    const a = route[i];
    const b = route[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.floor(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  if (route.length > 0) out.push(route[route.length - 1]);
  return out;
}

const HOUSE_COLORS = ['#c4a85c', '#5e84a3', '#c8c3b6', '#698f70', '#b5745a'];

export const CITY_ZONE_RADIUS = 800;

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
  const westBase = { x: 700, y: 1890 }; // authored space; projected at return
  const eastBase = { x: 5964, y: 1890 };

  const capturePoints: CapturePoint[] = [
    { id: 'A', name: 'Ponto A · Praça Norte', x: 3360, y: 1053, radius: 214, owner: 'rebel', capturingTeam: null, progress: 0 },
    { id: 'B', name: 'Ponto B · Mercado Central', x: 3360, y: 1890, radius: 240, owner: 'rebel', capturingTeam: null, progress: 0 },
    { id: 'C', name: 'Ponto C · Distrito Sul', x: 3360, y: 2619, radius: 214, owner: 'rebel', capturingTeam: null, progress: 0 },
  ];

  const farms: FarmSite[] = [
    {
      id: 1,
      name: 'Fazenda Boa Esperança (Oeste)',
      x: 1092,
      y: 513,
      width: 442,
      height: 286,
      ownerTeam: playerSide === 'west' ? 'player' : 'enemy',
      harvester: { x: 1036, y: 486, angle: 0, progress: 0, storedFood: 12, phase: 0 },
      truck: {
        x: 1106,
        y: 594,
        angle: Math.PI / 2,
        state: 'at_farm',
        cargo: 0,
        maxCargo: 45,
        hp: 340,
        maxHp: 340,
        respawnTimer: 0,
        route: [],
        routeIdx: 0,
        held: false,
        blockX: null,
        blockY: null,
        escortPower: 0,
        interdictPower: 0,
        underAttackTimer: 0,
        lastHp: 340,
        attackWarnCooldown: 0,
        heldWarned: false,
      },
    },
    {
      id: 2,
      name: 'Fazenda São Jorge (Leste)',
      x: 5572,
      y: 3186,
      width: 442,
      height: 286,
      ownerTeam: playerSide === 'east' ? 'player' : 'enemy',
      harvester: { x: 5516, y: 3159, angle: 0, progress: 0, storedFood: 12, phase: 0 },
      truck: {
        x: 5586,
        y: 3254,
        angle: -Math.PI / 2,
        state: 'at_farm',
        cargo: 0,
        maxCargo: 45,
        hp: 340,
        maxHp: 340,
        respawnTimer: 0,
        route: [],
        routeIdx: 0,
        held: false,
        blockX: null,
        blockY: null,
        escortPower: 0,
        interdictPower: 0,
        underAttackTimer: 0,
        lastHp: 340,
        attackWarnCooldown: 0,
        heldWarned: false,
      },
    },
    {
      id: 3,
      name: 'Fazenda Vale Verde (Central)',
      x: 3360,
      y: 3416,
      width: 468,
      height: 273,
      ownerTeam: 'neutral',
      harvester: { x: 3290, y: 3388, angle: 0, progress: 0, storedFood: 10, phase: 0 },
      truck: {
        x: 3388,
        y: 3476,
        angle: 0,
        state: 'at_farm',
        cargo: 0,
        maxCargo: 50,
        hp: 340,
        maxHp: 340,
        respawnTimer: 0,
        route: [],
        routeIdx: 0,
        held: false,
        blockX: null,
        blockY: null,
        escortPower: 0,
        interdictPower: 0,
        underAttackTimer: 0,
        lastHp: 340,
        attackWarnCooldown: 0,
        heldWarned: false,
      },
    },
  ];

  const urbanBuildings: UrbanBuilding[] = [];
  let nextId = 1;

  const canPlaceUrban = (x: number, y: number, w: number, h: number): boolean => {
    if (isInRiverAuthored(x, y) || isOnRoadAuthored(x, y, 46)) return false;
    for (const cp of capturePoints) {
      if (Math.hypot(x - cp.x, y - cp.y) < 155) return false;
    }
    for (const b of urbanBuildings) {
      if (
        Math.abs(x - b.x) < (w * BUILDING_FOOTPRINT_SCALE + b.width) * 0.5 + 42 &&
        Math.abs(y - b.y) < (h * BUILDING_FOOTPRINT_SCALE + b.height) * 0.5 + 42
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
      width: Math.round(w * BUILDING_FOOTPRINT_SCALE),
      height: Math.round(h * BUILDING_FOOTPRINT_SCALE),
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
      [-356, -630], [-186, -630], [16, -630], [217, -630], [403, -630],
      [-527, -345], [496, -345],
      [-527, -202], [-356, -202], [341, -202], [496, -202],
      [-527, 218], [496, 218],
      [-527, 360], [-356, 360], [341, 360], [496, 360],
      [-356, 585], [-170, 585], [31, 585], [232, 585], [418, 585],
      [-356, 720], [46, 720], [403, 720],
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
  addUrban('mercado', 3136, 1708, 118, 76, '#c8c3b6');
  addUrban('escola', 3584, 1701, 124, 78, '#cbc6b8');
  addUrban('posto_saude', 3143, 2086, 102, 70, '#d2d0c8');
  addUrban('igreja', 3577, 2099, 86, 106, '#cbc6ba');
  addUrban('praca', 3360, 1053, 130, 130, '#8d9986');

  // Procedural residential & apartment blocks in central city (between X: 1940..3040, Y: 540..2200)
  const rngSeed = 20261215;
  let s = rngSeed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  for (let attempt = 0; attempt < 260 && urbanBuildings.length < 74; attempt++) {
    const cx = 2744 + rand() * 1512;
    const cy = 729 + rand() * 2214;
    const isApt = rand() < 0.28;
    const w = isApt ? 94 : 62 + Math.floor(rand() * 14);
    const h = isApt ? 74 : 52 + Math.floor(rand() * 12);
    if (canPlaceUrban(cx, cy, w, h)) {
      addUrban(isApt ? 'apartamento' : 'casa', cx, cy, w, h);
    }
  }

  // Some peripheral houses near West and East approaches
  const flankClusters = [
    { cx: 1568, cy: 1296 },
    { cx: 1596, cy: 2362 },
    { cx: 5124, cy: 1296 },
    { cx: 5096, cy: 2362 },
  ];
  for (const fc of flankClusters) {
    for (let i = 0; i < 3; i++) {
      const x = fc.cx + (rand() - 0.5) * 360;
      const y = fc.cy + (rand() - 0.5) * 300;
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
  for (let i = 0; i < 54; i++) {
    const gx = 160 + rand() * (6720 - 320);
    const gy = 140 + rand() * (3780 - 280);
    if (isInRiverAuthored(gx, gy) || isOnRoadAuthored(gx, gy, 55)) continue;
    if (Math.hypot(gx - westBase.x, gy - westBase.y) < 620) continue;
    if (Math.hypot(gx - eastBase.x, gy - eastBase.y) < 620) continue;
    if (isInsideFarm(gx, gy, 35) || isInsideUrban(gx, gy, 40)) continue;
    groveCenters.push({
      x: gx,
      y: gy,
      count: 4 + Math.floor(rand() * 5),
      palmChance: Math.abs(gx - authoredRiverX(gy)) < 360 ? 0.55 : 0.22,
    });
  }
  for (const g of groveCenters) {
    for (let k = 0; k < g.count; k++) {
      const a = rand() * Math.PI * 2;
      const d = 14 + rand() * 88;
      const px = g.x + Math.cos(a) * d;
      const py = g.y + Math.sin(a) * d;
      if (px < 80 || px > 6720 - 80 || py < 80 || py > 3780 - 80) continue;
      if (isInRiverAuthored(px, py) || isOnRoadAuthored(px, py, 32)) continue;
      if (Math.hypot(px - westBase.x, py - westBase.y) < 580) continue;
      if (Math.hypot(px - eastBase.x, py - eastBase.y) < 580) continue;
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
  for (const r of AUTHORED_ROADS) {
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
      if (isInRiverAuthored(lx, ly) || isInsideUrban(lx, ly, 8)) continue;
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
    { x: 2856, y: 1053, rot: Math.PI / 2 },
    { x: 2856, y: 2592, rot: Math.PI / 2 },
    { x: 3892, y: 1053, rot: Math.PI / 2 },
    { x: 3892, y: 2592, rot: Math.PI / 2 },
    { x: 3360, y: 1472, rot: 0 },
    { x: 3360, y: 2282, rot: 0 },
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
  for (const r of AUTHORED_ROADS) {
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
      if (cx < 1260 || cx > 5460) continue;
      if (isInRiverAuthored(cx, cy) || AUTHORED_BRIDGES.some((b) => Math.abs(cx - authoredRiverX(b.y)) <= b.width * 0.55 && Math.abs(cy - b.y) <= b.height * 0.52) || isInsideUrban(cx, cy, 14)) continue;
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

  // 6. Item 6 — vegetação viva e pedra com consequência: arbusto/mato
  // fechado nas matas nomeadas e ao longo das picadas (cobertura leve e
  // esconderijo de emboscada no motor), pedra nos topos das colinas
  // (cobertura dura onde a altura já rende). Variação por escala/cor;
  // o balanço com o vento é do render, barato e só no que está na tela.
  const bushColors = ['#2e4a26', '#3a5a2c', '#466636', '#55703a'];
  const bushClusters = [
    { cx: 4350, cy: 3150, n: 46, spread: 340 }, // Mata do Flanco
    { cx: 1850, cy: 1500, n: 40, spread: 310 }, // Mata do Rio
    { cx: 3360, cy: 430, n: 26, spread: 300 }, // ombros do Mirante
    { cx: 1800, cy: 3050, n: 24, spread: 280 }, // Morro do Sul
    { cx: 1500, cy: 640, n: 18, spread: 240 },
    { cx: 4750, cy: 3220, n: 18, spread: 240 },
    { cx: 5050, cy: 760, n: 20, spread: 280 },
    { cx: 5200, cy: 2950, n: 20, spread: 280 },
  ];
  for (const cl of bushClusters) {
    for (let k = 0; k < cl.n; k++) {
      const a = rand() * Math.PI * 2;
      const d = Math.sqrt(rand()) * cl.spread;
      const px = cl.cx + Math.cos(a) * d;
      const py = cl.cy + Math.sin(a) * d * 0.82;
      if (px < 70 || px > 6650 || py < 70 || py > 3710) continue;
      if (isInRiverAuthored(px, py) || isOnRoadAuthored(px, py, 20)) continue;
      if (isInsideUrban(px, py, 18) || isInsideFarm(px, py, 16)) continue;
      props.push({
        id: propId++,
        kind: 'bush',
        x: px, y: py,
        rotation: rand() * Math.PI * 2,
        scale: 0.7 + rand() * 0.9,
        color: bushColors[Math.floor(rand() * bushColors.length)],
      });
    }
  }
  // Mato ralo espalhado pelo campo aberto (não é cobertura, é vida).
  for (let k = 0; k < 130; k++) {
    const px = 120 + rand() * 6480;
    const py = 110 + rand() * 3560;
    if (isInRiverAuthored(px, py) || isOnRoadAuthored(px, py, 16)) continue;
    if (isInsideUrban(px, py, 14) || isInsideFarm(px, py, 12)) continue;
    if (Math.hypot(px - westBase.x, py - westBase.y) < 480) continue;
    if (Math.hypot(px - eastBase.x, py - eastBase.y) < 480) continue;
    props.push({
      id: propId++, kind: 'bush', x: px, y: py,
      rotation: rand() * Math.PI * 2,
      scale: 0.45 + rand() * 0.55,
      color: bushColors[Math.floor(rand() * bushColors.length)],
    });
  }
  const rockSpots = [
    { cx: 3360, cy: 430 }, { cx: 1800, cy: 3050 },
    { cx: 5050, cy: 760 }, { cx: 5200, cy: 2950 },
    { cx: 2310, cy: 560 }, { cx: 2310, cy: 3290 },
  ];
  for (const rs of rockSpots) {
    for (let k = 0; k < 9; k++) {
      const a = rand() * Math.PI * 2;
      const d = 40 + rand() * 210;
      const px = rs.cx + Math.cos(a) * d;
      const py = rs.cy + Math.sin(a) * d * 0.8;
      if (isInRiverAuthored(px, py) || isOnRoadAuthored(px, py, 24)) continue;
      if (isInsideUrban(px, py, 16)) continue;
      props.push({
        id: propId++, kind: 'rock', x: px, y: py,
        rotation: rand() * Math.PI * 2,
        scale: 0.7 + rand() * 1.1,
        color: rand() < 0.5 ? '#6d6a61' : '#7d786c',
      });
    }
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

  for (let i = 0; i < 44; i++) {
    const isWestCiv = i < 6;
    const isEastCiv = i >= 6 && i < 12;
    const hx = isWestCiv
      ? westBase.x + (rand() - 0.5) * 620
      : isEastCiv
      ? eastBase.x + (rand() - 0.5) * 620
      : 2968 + rand() * 820;
    const hy = isWestCiv || isEastCiv
      ? 1485 + rand() * 820
      : 1026 + rand() * 1620;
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
      role: (['morador', 'feirante', 'agricultor', 'estudante', 'entregador'] as const)[i % 5],
    });
  }

  // Item 6 projection: authored positions -> world positions. Sizes,
  // footprints and radii stay as authored (scale.ts owns sizes); only the
  // ground between things grew. Capture radius grows a touch so the point
  // still reads at the new spacing.
  for (const ub of urbanBuildings) { ub.x = sx(ub.x); ub.y = sy(ub.y); }
  for (const f of farms) {
    f.x = sx(f.x); f.y = sy(f.y);
    f.harvester.x = sx(f.harvester.x); f.harvester.y = sy(f.harvester.y);
    f.truck.x = sx(f.truck.x); f.truck.y = sy(f.truck.y);
  }
  for (const cp of capturePoints) { cp.x = sx(cp.x); cp.y = sy(cp.y); cp.radius = Math.round(cp.radius * 1.12); }
  for (const pr of props) { pr.x = sx(pr.x); pr.y = sy(pr.y); }
  for (const c of civilians) {
    c.x = sx(c.x); c.y = sy(c.y);
    c.targetX = sx(c.targetX); c.targetY = sy(c.targetY);
    c.workX = sx(c.workX); c.workY = sy(c.workY);
    c.homeX = sx(c.homeX); c.homeY = sy(c.homeY);
  }

  return {
    urbanBuildings,
    farms,
    capturePoints,
    props,
    civilians,
    westBase: { x: sx(westBase.x), y: sy(westBase.y) },
    eastBase: { x: sx(eastBase.x), y: sy(eastBase.y) },
    westCityHouseCount,
    eastCityHouseCount,
  };
}
