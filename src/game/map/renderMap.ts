// Render isométrico em Canvas 2D: projeção, câmera pan/zoom,
// só tiles visíveis, terreno em cache OffscreenCanvas.
// Por enquanto retângulos/losangos coloridos no lugar de sprites.
import { MapData, Tile, tileAt } from './types';

export const TILE_W = 64;
export const TILE_H = 32;

export interface Camera { x: number; y: number; zoom: number }

export const tileToScreen = (tx: number, ty: number, cam: Camera) => ({
  x: ((tx - ty) * TILE_W) / 2 * cam.zoom + cam.x,
  y: ((tx + ty) * TILE_H) / 2 * cam.zoom + cam.y,
});

export const screenToTile = (sx: number, sy: number, cam: Camera) => {
  const px = (sx - cam.x) / cam.zoom, py = (sy - cam.y) / cam.zoom;
  return {
    x: Math.floor(py / TILE_H + px / TILE_W),
    y: Math.floor(py / TILE_H - px / TILE_W),
  };
};

const TERRAIN_COLOR: Record<Tile['terrain'], string> = {
  terra: '#8a6b45', asfalto: '#3c3f44', grama: '#5d7a3a', concreto: '#9a9a94',
  agua: '#2e5f7a', mato: '#3d5c2e', ponte: '#7a6a55',
};
const COVER_COLOR: Record<NonNullable<Tile['cover']>, string> = {
  muro_baixo: '#b0a696', carro: '#a03c30', container: '#30608a',
  saco_areia: '#c2b280', casa: '#c47b4a', escombros: '#6e625a',
};

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
function diamond(ctx: Ctx, cx: number, cy: number, w: number, h: number, fill: string) {
  ctx.beginPath();
  ctx.moveTo(cx, cy - h / 2); ctx.lineTo(cx + w / 2, cy);
  ctx.lineTo(cx, cy + h / 2); ctx.lineTo(cx - w / 2, cy);
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
}

function drawTile(ctx: Ctx, t: Tile, cam: Camera, terrainOnly: boolean) {
  const p = tileToScreen(t.x, t.y, cam);
  const lift = t.height * 10 * cam.zoom;
  diamond(ctx, p.x, p.y - lift, TILE_W * cam.zoom, TILE_H * cam.zoom, TERRAIN_COLOR[t.terrain]);
  if (terrainOnly || !t.cover) return;
  const hgt = (t.cover === 'casa' ? 34 : t.cover === 'container' ? 22 : 12) * cam.zoom;
  ctx.fillStyle = COVER_COLOR[t.cover];
  ctx.fillRect(p.x - TILE_W * 0.3 * cam.zoom, p.y - lift - hgt, TILE_W * 0.6 * cam.zoom, hgt);
  if (t.maxHp > 0 && t.hp < t.maxHp) { // barra de dano
    ctx.fillStyle = '#222'; ctx.fillRect(p.x - 14 * cam.zoom, p.y - lift - hgt - 7 * cam.zoom, 28 * cam.zoom, 4 * cam.zoom);
    ctx.fillStyle = '#d8b13a'; ctx.fillRect(p.x - 14 * cam.zoom, p.y - lift - hgt - 7 * cam.zoom, 28 * cam.zoom * (t.hp / t.maxHp), 4 * cam.zoom);
  }
}

// Cache do terreno: redesenha só quando câmera/zoom muda de faixa.
let cache: { key: string; canvas: OffscreenCanvas } | null = null;

export function renderMap(ctx: CanvasRenderingContext2D, map: MapData, cam: Camera, viewW: number, viewH: number) {
  const key = `${map.seed}|${Math.round(cam.x)}|${Math.round(cam.y)}|${cam.zoom.toFixed(2)}|${viewW}x${viewH}`;
  if (!cache || cache.key !== key) {
    const off = new OffscreenCanvas(viewW, viewH);
    const octx = off.getContext('2d')!;
    octx.fillStyle = '#20261c'; octx.fillRect(0, 0, viewW, viewH);
    for (const t of visibleTiles(map, cam, viewW, viewH)) drawTile(octx, t, cam, true);
    cache = { key, canvas: off };
  }
  ctx.drawImage(cache.canvas, 0, 0);
  // Coberturas e marcadores por cima, em ordem de profundidade
  for (const t of visibleTiles(map, cam, viewW, viewH)) if (t.cover) drawTile(ctx, t, cam, false);
  for (const s of map.spawns) {
    const p = tileToScreen(s.x, s.y, cam);
    ctx.strokeStyle = s.id === 'A' ? '#4aa3ff' : '#ff5a4a'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, s.radius * TILE_H * cam.zoom * 0.7, 0, Math.PI * 2); ctx.stroke();
  }
  for (const r of map.resources) {
    const p = tileToScreen(r.x, r.y, cam);
    ctx.fillStyle = '#ffd23a';
    ctx.beginPath(); ctx.arc(p.x, p.y - 6 * cam.zoom, 5 * cam.zoom, 0, Math.PI * 2); ctx.fill();
  }
}

function visibleTiles(map: MapData, cam: Camera, viewW: number, viewH: number): Tile[] {
  const corners = [
    screenToTile(0, 0, cam), screenToTile(viewW, 0, cam),
    screenToTile(0, viewH, cam), screenToTile(viewW, viewH, cam),
  ];
  const minX = Math.max(0, Math.min(...corners.map((c) => c.x)) - 2);
  const maxX = Math.min(map.width - 1, Math.max(...corners.map((c) => c.x)) + 2);
  const minY = Math.max(0, Math.min(...corners.map((c) => c.y)) - 2);
  const maxY = Math.min(map.height - 1, Math.max(...corners.map((c) => c.y)) + 2);
  const out: Tile[] = [];
  for (let y = minY; y <= maxY; y++)
    for (let x = minX; x <= maxX; x++) {
      const t = tileAt(map, x, y);
      if (t) out.push(t);
    }
  return out.sort((a, b) => a.x + a.y - (b.x + b.y));
}
