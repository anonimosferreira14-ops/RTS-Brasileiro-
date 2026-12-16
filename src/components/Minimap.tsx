import { useEffect, useRef } from 'react';
import { RTSGameEngine } from '../game/engine';
import { BRIDGES, CITY_ZONE_RADIUS, EAST_BASE, getRiverCenterX, MAIN_ROADS, TACTICAL_ZONES, WEST_BASE, WORLD_HEIGHT, WORLD_WIDTH, sx as mapSx, sy as mapSy } from '../game/mapGen';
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

          // Fundo tático com zonas: campo, cidade central e bases legíveis
          ctx.fillStyle = '#232b1e';
          ctx.fillRect(0, 0, MINI_W, MINI_H);
          ctx.fillStyle = 'rgba(96, 92, 74, 0.55)';
          ctx.fillRect(mapSx(2744) * sx, mapSy(650) * sy, (mapSx(4256) - mapSx(2744)) * sx, (mapSy(3100) - mapSy(650)) * sy); // cidade central
          ctx.fillStyle = 'rgba(70, 96, 128, 0.35)';
          ctx.beginPath(); ctx.arc(WEST_BASE.x * sx, WEST_BASE.y * sy, CITY_ZONE_RADIUS * sx, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(128, 70, 64, 0.35)';
          ctx.beginPath(); ctx.arc(EAST_BASE.x * sx, EAST_BASE.y * sy, CITY_ZONE_RADIUS * sx, 0, Math.PI * 2); ctx.fill();
          // Quarteirões urbanos
          ctx.fillStyle = 'rgba(196, 188, 168, 0.5)';
          for (const ub of engine.urbanBuildings) {
            if (ub.kind === 'praca') continue;
            ctx.fillRect((ub.x - ub.width * 0.5) * sx, (ub.y - ub.height * 0.5) * sy,
              Math.max(1.6, ub.width * sx), Math.max(1.4, ub.height * sy));
          }

          // Main roads
          ctx.strokeStyle = 'rgba(168, 160, 140, 0.55)';
          ctx.lineWidth = 1.8;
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

          // Pontes sobre o rio
          ctx.fillStyle = '#9aa0a2';
          for (const b of BRIDGES) {
            ctx.fillRect((b.x - b.width * 0.5) * sx, (b.y - 14) * sy, b.width * sx, Math.max(2, 28 * sy));
          }

          // Item 6: terreno tático nomeado (colina/mata/gargalo) como
          // losango discreto — rota de flanco legível no planejamento.
          for (const z of TACTICAL_ZONES) {
            const zx = z.x * sx;
            const zy = z.y * sy;
            ctx.fillStyle = z.kind === 'colina' ? 'rgba(232,222,190,0.85)'
              : z.kind === 'mata' ? 'rgba(110,160,90,0.85)'
              : 'rgba(200,180,130,0.85)';
            ctx.beginPath();
            ctx.moveTo(zx, zy - 3.4);
            ctx.lineTo(zx + 3.4, zy);
            ctx.lineTo(zx, zy + 3.4);
            ctx.lineTo(zx - 3.4, zy);
            ctx.closePath();
            ctx.fill();
          }

          // Farms
          for (const f of engine.farms) {
            ctx.fillStyle = '#685231';
            ctx.fillRect((f.x - f.width * 0.5) * sx, (f.y - f.height * 0.5) * sy, f.width * sx, f.height * sy);
          }

          // Capture Points A/B/C com letra e anel do dono
          ctx.font = 'bold 8px monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          for (const cp of engine.capturePoints) {
            const col = cp.owner === 'player' ? '#60a5fa' : cp.owner === 'enemy' ? '#ef4444' : '#d9a441';
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(cp.x * sx, cp.y * sy, 7, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fillStyle = 'rgba(10, 12, 10, 0.85)';
            ctx.beginPath();
            ctx.arc(cp.x * sx, cp.y * sy, 5.4, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = col;
            ctx.fillText(cp.id, cp.x * sx, cp.y * sy + 0.5);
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

          // Barbed-wire belts (pale ticks in front of the line)
          for (const w of engine.wireSegments) {
            const mx = (w.x1 + w.x2) * 0.5;
            const my = (w.y1 + w.y2) * 0.5;
            if (w.team !== 'player' && !engine.isVisibleTo('player', mx, my)) continue;
            ctx.strokeStyle =
              w.progress >= 100
                ? w.hp < w.maxHp * 0.45
                  ? 'rgba(232,179,75,0.9)'
                  : 'rgba(210,218,212,0.75)'
                : 'rgba(181,154,88,0.7)';
            ctx.lineWidth = 1.1;
            ctx.setLineDash([2, 2]);
            ctx.beginPath();
            ctx.moveTo(w.x1 * sx, w.y1 * sy);
            ctx.lineTo(w.x2 * sx, w.y2 * sy);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // Buildings
          for (const b of engine.buildings) {
            if (b.team !== 'player' && !engine.isVisibleTo('player', b.x, b.y)) continue;
            ctx.fillStyle = b.team === 'player' ? '#60a5fa' : '#ef4444';
            ctx.fillRect(b.x * sx - 2, b.y * sy - 2, 4, 4);

            if (b.kind === 'base_avancada' && b.fobSupply) {
              const fs = b.fobSupply;
              // Supply road (player line always; enemy only if truck seen)
              if (b.team === 'player' && fs.route.length > 1) {
                ctx.strokeStyle = fs.supplyCut ? 'rgba(248,113,113,0.75)' : fs.held ? 'rgba(229,193,88,0.7)' : 'rgba(168,184,120,0.45)';
                ctx.lineWidth = 1;
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(fs.route[0].x * sx, fs.route[0].y * sy);
                for (const pt of fs.route.slice(1)) ctx.lineTo(pt.x * sx, pt.y * sy);
                ctx.stroke();
                ctx.setLineDash([]);
                if (fs.blockX !== null && fs.supplyCut) {
                  ctx.strokeStyle = '#f87171';
                  ctx.beginPath();
                  ctx.moveTo(fs.blockX * sx - 3, (fs.blockY ?? b.y) * sy - 3);
                  ctx.lineTo(fs.blockX * sx + 3, (fs.blockY ?? b.y) * sy + 3);
                  ctx.moveTo(fs.blockX * sx + 3, (fs.blockY ?? b.y) * sy - 3);
                  ctx.lineTo(fs.blockX * sx - 3, (fs.blockY ?? b.y) * sy + 3);
                  ctx.stroke();
                }
              }
              if (fs.truckState !== 'destroyed') {
                const alert = fs.underAttackTimer > 0 || fs.held || fs.supplyCut;
                ctx.fillStyle = alert ? '#f87171' : '#e5c158';
                ctx.fillRect(fs.truckX * sx - 1.8, fs.truckY * sy - 1.8, 3.6, 3.6);
                if (alert && b.team === 'player') {
                  const pulse = 4 + (Math.sin(engine.time * 6) * 0.5 + 0.5) * 3;
                  ctx.strokeStyle = 'rgba(248,113,113,0.9)';
                  ctx.lineWidth = 1.2;
                  ctx.beginPath();
                  ctx.arc(fs.truckX * sx, fs.truckY * sy, pulse, 0, Math.PI * 2);
                  ctx.stroke();
                }
              }
            }
          }

          // Farm convoys (Rodada 2): loaded player truck + alert pulse
          for (const farm of engine.farms) {
            const t = farm.truck;
            if (t.state === 'destroyed') continue;
            const visible = farm.ownerTeam === 'player' || engine.isVisibleTo('player', t.x, t.y);
            if (!visible) continue;
            const alert = t.underAttackTimer > 0 || t.held;
            ctx.fillStyle = alert ? '#f87171' : farm.ownerTeam === 'player' ? '#e5c158' : '#c77a74';
            ctx.fillRect(t.x * sx - 1.6, t.y * sy - 1.6, 3.2, 3.2);
            if (alert && farm.ownerTeam === 'player') {
              const pulse = 4 + (Math.sin(engine.time * 6) * 0.5 + 0.5) * 3;
              ctx.strokeStyle = 'rgba(248,113,113,0.9)';
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.arc(t.x * sx, t.y * sy, pulse, 0, Math.PI * 2);
              ctx.stroke();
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
          ctx.strokeStyle = 'rgba(255,255,255,0.75)';
          ctx.lineWidth = 1.1;
          ctx.strokeRect(vx, vy, vw, vh);
          // Cantos reforçados do viewport + norte
          ctx.strokeStyle = '#f0d98c';
          ctx.lineWidth = 1.8;
          const cl = 7;
          ctx.beginPath();
          for (const [cx, cy, dx, dy] of [[vx, vy, 1, 1], [vx + vw, vy, -1, 1], [vx, vy + vh, 1, -1], [vx + vw, vy + vh, -1, -1]] as const) {
            ctx.moveTo(cx + dx * cl, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + dy * cl);
          }
          ctx.stroke();
          ctx.fillStyle = 'rgba(240, 217, 140, 0.9)';
          ctx.font = 'bold 8px monospace';
          ctx.fillText('N', MINI_W - 8, 8);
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
