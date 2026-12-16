// Mapa isométrico 128x128 serializável em JSON, com seed.
// Motor próprio: TypeScript puro, sem biblioteca de engine.

export type TerrainKind = 'terra' | 'asfalto' | 'grama' | 'concreto' | 'agua' | 'mato' | 'ponte';
export type CoverKind = 'muro_baixo' | 'carro' | 'container' | 'saco_areia' | 'casa' | 'escombros';
export type HeightLevel = 0 | 1 | 2; // 3 níveis: planície, encosta, topo do morro

export interface Tile {
  x: number;
  y: number;
  terrain: TerrainKind;
  height: HeightLevel;
  cover: CoverKind | null;
  hp: number; // 0 = indestrutível ou sem cobertura
  maxHp: number;
  blocked: boolean; // colisão atual (atualizada ao destruir)
  coverValue: number; // 0..1 proteção para quem está atrás
}

export interface Cover {
  x: number;
  y: number;
  kind: CoverKind;
  hp: number;
  coverValue: number;
  destructible: boolean;
}

export interface SpawnPoint {
  id: 'A' | 'B';
  x: number;
  y: number;
  radius: number;
}

export interface ResourceNode {
  id: number;
  x: number;
  y: number;
  kind: 'supply' | 'alimento' | 'combustivel';
  amount: number;
}

export interface SupplyRoute {
  id: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
  path: { x: number; y: number }[]; // caminho BFS tile a tile
  chokepoints: { x: number; y: number }[]; // gargalos da rota
}

export interface MapData {
  version: 1;
  seed: number;
  width: 128;
  height: 128;
  tiles: Tile[]; // row-major: tiles[y * width + x]
  covers: Cover[];
  spawns: [SpawnPoint, SpawnPoint];
  resources: ResourceNode[]; // 6
  routes: SupplyRoute[];
}

export const MAP_W = 128;
export const MAP_H = 128;
export const tileAt = (m: MapData, x: number, y: number): Tile | undefined =>
  x < 0 || y < 0 || x >= m.width || y >= m.height ? undefined : m.tiles[y * m.width + x];
