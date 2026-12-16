// Gerador procedural de mapa fictício: morro com ocupação densa, avenida central,
// rio com 2 pontes, ruas estreitas, mato. Centro aberto, laterais fechadas,
// spawns justos em cantos opostos, caminho livre validado com BFS.
import { Cover, CoverKind, HeightLevel, MAP_H, MAP_W, MapData, ResourceNode, SpawnPoint, SupplyRoute, TerrainKind, Tile, tileAt } from './types';

// RNG determinístico por seed (mulberry32)
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COVER_DEF: Record<CoverKind, { hp: number; coverValue: number; blocked: boolean }> = {
  muro_baixo: { hp: 120, coverValue: 0.45, blocked: true },
  carro: { hp: 80, coverValue: 0.35, blocked: true },
  container: { hp: 300, coverValue: 0.7, blocked: true },
  saco_areia: { hp: 150, coverValue: 0.55, blocked: false },
  casa: { hp: 600, coverValue: 0.85, blocked: true },
  escombros: { hp: 0, coverValue: 0.3, blocked: false },
};

export function generateMap(seed = 12345): MapData {
  const rand = rng(seed);
  const tiles: Tile[] = [];
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++)
      tiles.push({ x, y, terrain: 'grama', height: 0, cover: null, hp: 0, maxHp: 0, blocked: false, coverValue: 0 });

  const map: MapData = {
    version: 1, seed, width: 128, height: 128, tiles, covers: [],
    spawns: [
      { id: 'A', x: 10, y: 10, radius: 7 },
      { id: 'B', x: MAP_W - 11, y: MAP_H - 11, radius: 7 },
    ],
    resources: [], routes: [],
  };
  const set = (x: number, y: number, terrain: TerrainKind, height?: HeightLevel) => {
    const t = tileAt(map, x, y);
    if (t) { t.terrain = terrain; if (height !== undefined) t.height = height; }
  };
  const addCover = (x: number, y: number, kind: CoverKind) => {
    const t = tileAt(map, x, y);
    if (!t || t.cover || t.terrain === 'agua') return;
    const d = COVER_DEF[kind];
    t.cover = kind; t.hp = d.hp; t.maxHp = d.hp; t.blocked = d.blocked; t.coverValue = d.coverValue;
    map.covers.push({ x, y, kind, hp: d.hp, coverValue: d.coverValue, destructible: d.hp > 0 });
  };

  // Morro com favela no quadrante NE e outro menor no SO (laterais fechadas)
  const hill = (cx: number, cy: number, r: number) => {
    for (let y = cy - r; y <= cy + r; y++)
      for (let x = cx - r; x <= cx + r; x++) {
        const d = Math.hypot(x - cx, y - cy) / r;
        if (d > 1) continue;
        const h: HeightLevel = d < 0.38 ? 2 : d < 0.72 ? 1 : 0;
        set(x, y, h === 2 ? 'concreto' : 'terra', h);
      }
  };
  hill(98, 28, 26);
  hill(28, 100, 22);

  // Rio vertical ondulado no centro-leste, com 2 pontes (gargalos)
  const riverX = (y: number) => 72 + Math.round(Math.sin(y / 14) * 4);
  const bridges = [34, 92];
  for (let y = 0; y < MAP_H; y++)
    for (let dx = -1; dx <= 1; dx++) set(riverX(y) + dx, y, 'agua');
  for (const by of bridges)
    for (let y = by - 2; y <= by + 2; y++)
      for (let dx = -3; dx <= 3; dx++) set(riverX(y) + dx, y, 'ponte', 0);

  // Avenida central horizontal larga + ruas estreitas da favela
  for (let x = 0; x < MAP_W; x++)
    for (let dy = -2; dy <= 2; dy++) if (tileAt(map, x, 64 + dy)?.terrain !== 'agua') set(x, 64 + dy, 'asfalto', 0);
  for (let i = 0; i < 26; i++) { // becos
    const vertical = rand() > 0.5;
    const sx = 78 + Math.floor(rand() * 42), sy = 8 + Math.floor(rand() * 42);
    const len = 6 + Math.floor(rand() * 14);
    for (let k = 0; k < len; k++) set(vertical ? sx : sx + k, vertical ? sy + k : sy, 'concreto');
  }
  // Área de mato no NO e SE
  for (let i = 0; i < 900; i++) {
    const zone = rand() > 0.5 ? [4 + rand() * 40, 34 + rand() * 26] : [86 + rand() * 38, 104 + rand() * 20];
    set(Math.floor(zone[0]), Math.floor(zone[1]), 'mato');
  }
  // Terra batida perto dos spawns
  for (const s of map.spawns)
    for (let y = s.y - s.radius; y <= s.y + s.radius; y++)
      for (let x = s.x - s.radius; x <= s.x + s.radius; x++)
        if (Math.hypot(x - s.x, y - s.y) <= s.radius) set(x, y, 'terra', 0);

  // Casas destrutíveis em grupos perto de ruas (favela no morro + centro)
  const houseGroup = (cx: number, cy: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const x = cx + Math.floor(rand() * 7) - 3, y = cy + Math.floor(rand() * 7) - 3;
      if (Math.abs(y - 64) > 4) addCover(x, y, 'casa');
    }
  };
  for (let i = 0; i < 14; i++) houseGroup(86 + Math.floor(rand() * 30), 12 + Math.floor(rand() * 32), 5);
  for (let i = 0; i < 8; i++) houseGroup(16 + Math.floor(rand() * 24), 88 + Math.floor(rand() * 26), 4);
  for (let i = 0; i < 6; i++) houseGroup(44 + Math.floor(rand() * 20), 48 + Math.floor(rand() * 8), 3);
  for (let i = 0; i < 6; i++) houseGroup(44 + Math.floor(rand() * 20), 74 + Math.floor(rand() * 8), 3);

  // Coberturas soltas: centro aberto = poucas; laterais fechadas = muitas
  const scatter = (kind: CoverKind, n: number, lateral: boolean) => {
    for (let i = 0; i < n; i++) {
      const x = lateral ? (rand() > 0.5 ? Math.floor(rand() * 34) : 94 + Math.floor(rand() * 34)) : 40 + Math.floor(rand() * 48);
      const y = Math.floor(rand() * MAP_H);
      if (Math.abs(y - 64) > 3) addCover(x, y, kind);
    }
  };
  scatter('container', 46, true);
  scatter('muro_baixo', 70, true);
  scatter('carro', 40, false);
  scatter('saco_areia', 36, false);
  // Saco de areia guardando as pontes
  for (const by of bridges) { addCover(riverX(by) - 5, by - 3, 'saco_areia'); addCover(riverX(by) + 5, by + 3, 'saco_areia'); }

  // 6 recursos simétricos (justiça entre spawns)
  const kinds: ResourceNode['kind'][] = ['supply', 'alimento', 'combustivel'];
  const spots: [number, number][] = [[30, 30], [52, 64], [64, 44]];
  spots.forEach(([x, y], i) => {
    map.resources.push({ id: i * 2, x, y, kind: kinds[i], amount: 600 });
    map.resources.push({ id: i * 2 + 1, x: MAP_W - 1 - x, y: MAP_H - 1 - y, kind: kinds[i], amount: 600 });
  });

  // Rotas de suprimento spawn -> centro, com gargalos nas pontes
  map.routes = map.spawns.map((s, i) => {
    const path = bfsPath(map, s.x, s.y, 64, 64) ?? [];
    return {
      id: i, from: { x: s.x, y: s.y }, to: { x: 64, y: 64 }, path,
      chokepoints: path.filter((p) => tileAt(map, p.x, p.y)?.terrain === 'ponte'),
    } satisfies SupplyRoute;
  });

  // Validação: caminho livre entre bases; se falhar, limpa a avenida até abrir
  if (!bfsPath(map, map.spawns[0].x, map.spawns[0].y, map.spawns[1].x, map.spawns[1].y)) {
    for (let x = 0; x < MAP_W; x++)
      for (let dy = -2; dy <= 2; dy++) {
        const t = tileAt(map, x, 64 + dy);
        if (t && t.terrain !== 'agua') { t.cover = null; t.blocked = false; t.coverValue = 0; }
      }
  }
  return map;
}

export function bfsPath(map: MapData, sx: number, sy: number, tx: number, ty: number) {
  const key = (x: number, y: number) => y * map.width + x;
  const prev = new Map<number, number>();
  const queue = [key(sx, sy)];
  prev.set(key(sx, sy), -1);
  while (queue.length) {
    const cur = queue.shift()!;
    const cx = cur % map.width, cy = Math.floor(cur / map.width);
    if (cx === tx && cy === ty) {
      const path: { x: number; y: number }[] = [];
      for (let k = cur; k !== -1; k = prev.get(k)!) path.push({ x: k % map.width, y: Math.floor(k / map.width) });
      return path.reverse();
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + dx, ny = cy + dy, t = tileAt(map, nx, ny);
      if (!t || t.blocked || t.terrain === 'agua' || prev.has(key(nx, ny))) continue;
      prev.set(key(nx, ny), cur);
      queue.push(key(nx, ny));
    }
  }
  return null;
}

// Dano em tile destrutível: vira escombros e libera a colisão.
export function damageTile(map: MapData, x: number, y: number, dmg: number): boolean {
  const t = tileAt(map, x, y);
  if (!t || !t.cover || t.maxHp <= 0) return false;
  t.hp -= dmg;
  if (t.hp > 0) return false;
  t.cover = 'escombros';
  t.hp = 0; t.maxHp = 0;
  t.blocked = COVER_DEF.escombros.blocked;
  t.coverValue = COVER_DEF.escombros.coverValue;
  const c = map.covers.find((c) => c.x === x && c.y === y);
  if (c) { c.kind = 'escombros'; c.hp = 0; c.coverValue = t.coverValue; c.destructible = false; }
  return true;
}
