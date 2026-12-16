// Componente React do mapa isométrico: canvas + loop requestAnimationFrame,
// pan com arrasto, zoom com roda, clique danifica cobertura (teste).
import { useEffect, useRef } from 'react';
import { damageTile, generateMap } from '../game/map/generateMap';
import { Camera, renderMap, screenToTile } from '../game/map/renderMap';

export default function IsoMapCanvas({ seed = 12345 }: { seed?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const map = generateMap(seed);
    const cam: Camera = { x: canvas.width / 2, y: -1400, zoom: 0.55 };
    let raf = 0;
    let dragging: { sx: number; sy: number; cx: number; cy: number; moved: boolean } | null = null;

    const loop = () => {
      renderMap(ctx, map, cam, canvas.width, canvas.height);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    const down = (e: PointerEvent) => {
      dragging = { sx: e.offsetX, sy: e.offsetY, cx: cam.x, cy: cam.y, moved: false };
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.offsetX - dragging.sx, dy = e.offsetY - dragging.sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) dragging.moved = true;
      cam.x = dragging.cx + dx;
      cam.y = dragging.cy + dy;
    };
    const up = (e: PointerEvent) => {
      if (dragging && !dragging.moved) {
        const t = screenToTile(e.offsetX, e.offsetY, cam);
        damageTile(map, t.x, t.y, 150); // clique = dano de teste
      }
      dragging = null;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      cam.zoom = Math.min(2.4, Math.max(0.24, cam.zoom * (e.deltaY < 0 ? 1.1 : 0.9)));
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('wheel', wheel);
    };
  }, [seed]);

  return <canvas ref={canvasRef} width={1280} height={720} style={{ width: '100%', height: '100%', display: 'block', background: '#20261c' }} />;
}
