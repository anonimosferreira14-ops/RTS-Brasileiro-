import { useEffect, useRef } from 'react';
import { RTSGameEngine } from '../game/engine';
import { getRiverCenterX, MAIN_ROADS, WORLD_HEIGHT, WORLD_WIDTH } from '../game/mapGen';
import { CameraState } from '../game/renderer';

interface MinimapProps {
  engine: RTSGameEngine;
  cam: CameraState;
  viewportW: number;
  viewportH: number;
  onJumpCamera: (wx: number, wy: number) => void;
}

export function Minimap({ engine, cam, viewportW, viewportH, onJumpCamera }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);

  const MINI_W = 292;
  const MINI_H = 170;

  useEffect(() => {
    let anim = 0;
    const renderMini = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const sx = MINI_W / WORLD_WIDTH;
          const sy = MINI_H / WORLD_HEIGHT;

          // Desaturated tactical radar background
          ctx.fillStyle = '#1b211a';
          ctx.fillRect(0, 0, MINI_W, MINI_H);

          // Main roads
          ctx.strokeStyle = 'rgba(130, 124, 108, 0.28)';
          ctx.lineWidth = 1.4;
          for (const r of MAIN_ROADS) {
            ctx.beginPath();
            ctx.moveTo(r.x1 * sx, r.y1 * sy);
            ctx.lineTo(r.x2 * sx, r.y2 * sy);
            ctx.stroke();
          }

          // River
          ctx.strokeStyle = '#255262';
          ctx.lineWidth = 4.5;
          ctx.beginPath();
          for (let y = 0; y <= WORLD_HEIGHT; y += 140) {
            const rx = getRiverCenterX(y) * sx;
            if (y === 0) ctx.moveTo(rx, 0);
            else ctx.lineTo(rx, y * sy);
          }
          ctx.stroke();

          // Farms
          for (const f of engine.farms) {
            ctx.fillStyle = '#685231';
            ctx.fillRect((f.x - f.width * 0.5) * sx, (f.y - f.height * 0.5) * sy, f.width * sx, f.height * sy);
          }

          // Capture Points A/B/C
          for (const cp of engine.capturePoints) {
            ctx.fillStyle = cp.owner === 'player' ? '#60a5fa' : cp.owner === 'enemy' ? '#ef4444' : '#d9a441';
            ctx.beginPath();
            ctx.arc(cp.x * sx, cp.y * sy, 3.6, 0, Math.PI * 2);
            ctx.fill();
          }

          // Drawn Trenches
          for (const seg of engine.trenchSegments) {
            const mx = (seg.x1 + seg.x2) * 0.5;
            const my = (seg.y1 + seg.y2) * 0.5;
            if (seg.team !== 'player' && !engine.isVisibleTo('player', mx, my)) continue;
            ctx.strokeStyle =
              seg.progress >= 100
                ? seg.team === 'player'
                  ? '#a3b888'
                  : '#c77a74'
                : '#b59a58';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(seg.x1 * sx, seg.y1 * sy);
            ctx.lineTo(seg.x2 * sx, seg.y2 * sy);
            ctx.stroke();
          }

          // Buildings
          for (const b of engine.buildings) {
            if (b.team !== 'player' && !engine.isVisibleTo('player', b.x, b.y)) continue;
            ctx.fillStyle = b.team === 'player' ? '#60a5fa' : '#ef4444';
            ctx.fillRect(b.x * sx - 2, b.y * sy - 2, 4, 4);

            if (b.kind === 'base_avancada' && b.fobSupply && b.fobSupply.truckState !== 'destroyed') {
              ctx.fillStyle = b.fobSupply.supplyCut ? '#f87171' : '#e5c158';
              ctx.fillRect(b.fobSupply.truckX * sx - 1.5, b.fobSupply.truckY * sy - 1.5, 3, 3);
            }
          }

          // Squads & surrendered prisoners
          for (const sq of engine.squads) {
            if (sq.embarkedVehicleId !== null) continue;
            const visible =
              sq.team === 'player' ||
              sq.prisonerOwner === 'player' ||
              (sq.team === 'rebel' && engine.rebelDiplomacy.relation === 'allied') ||
              engine.isVisibleTo('player', sq.x, sq.y);
            if (!visible) continue;
            ctx.fillStyle = sq.surrendered
              ? '#e5e7eb'
              : sq.team === 'player'
              ? '#60a5fa'
              : sq.team === 'enemy'
              ? '#f87171'
              : '#fbbf24';
            ctx.fillRect(sq.x * sx - 1.5, sq.y * sy - 1.5, 3, 3);
          }

          // Vehicles
          for (const v of engine.vehicles) {
            if (v.team !== 'player' && !engine.isVisibleTo('player', v.x, v.y)) continue;
            ctx.fillStyle = v.team === 'player' ? '#93c5fd' : v.team === 'enemy' ? '#f87171' : '#fbbf24';
            ctx.fillRect(v.x * sx - 2, v.y * sy - 2, 4, 4);
          }

          // FPV Drones
          for (const d of engine.fpvDrones) {
            if (d.team !== 'player' && !engine.isVisibleTo('player', d.x, d.y)) continue;
            ctx.fillStyle = d.accentColor;
            ctx.fillRect(d.x * sx - 1, d.y * sy - 1, 2.2, 2.2);
          }

          // Camera Viewport Box
          const vw = (viewportW / cam.zoom) * sx;
          const vh = (viewportH / cam.zoom) * sy;
          const vx = cam.x * sx - vw * 0.5;
          const vy = cam.y * sy - vh * 0.5;
          ctx.strokeStyle = 'rgba(255,255,255,0.88)';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(vx, vy, vw, vh);
        }
      }
      anim = requestAnimationFrame(renderMini);
    };
    anim = requestAnimationFrame(renderMini);
    return () => cancelAnimationFrame(anim);
  }, [engine, cam, viewportW, viewportH]);

  const handlePointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    onJumpCamera(rx * WORLD_WIDTH, ry * WORLD_HEIGHT);
  };

  return (
    <div className="w-[306px] bg-[#161916]/90 backdrop-blur-md border border-white/15 p-1.5 shadow-xl">
      <div className="flex items-center justify-between text-[9px] font-mono-num text-white/55 uppercase tracking-wider px-0.5 pb-1">
        <span>Mapa Tático</span>
        <span>O · · · · L</span>
      </div>
      <canvas
        ref={canvasRef}
        width={MINI_W}
        height={MINI_H}
        onMouseDown={(e) => {
          draggingRef.current = true;
          handlePointer(e.clientX, e.clientY);
        }}
        onMouseMove={(e) => {
          if (draggingRef.current) handlePointer(e.clientX, e.clientY);
        }}
        onMouseUp={() => {
          draggingRef.current = false;
        }}
        onMouseLeave={() => {
          draggingRef.current = false;
        }}
        className="block w-full h-auto border border-white/15 bg-[#141813] cursor-crosshair"
      />
    </div>
  );
}
