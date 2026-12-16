import { useCallback, useEffect, useRef, useState } from 'react';
import { GameHUD } from './components/GameHUD';
import { TitleScreen } from './components/TitleScreen';
import { VictoryModal } from './components/VictoryModal';
import { tacticalAudio } from './game/audio';
import { RTSGameEngine } from './game/engine';
import { WEST_BASE, WORLD_HEIGHT, WORLD_WIDTH } from './game/mapGen';
import { CameraState, DragBox, RTSRenderer } from './game/renderer';
import { BuildingKind, GameConfig, PlacementState, TrenchDrawPreview } from './game/types';

export default function App() {
  const [config, setConfig] = useState<GameConfig | null>(null);
  const [hudTick, setHudTick] = useState(0);
  const [fps, setFps] = useState(60);
  const [viewport, setViewport] = useState({ w: window.innerWidth, h: window.innerHeight });

  const [activePlacement, setActivePlacement] = useState<BuildingKind | null>(null);
  const [activeAirId, setActiveAirId] = useState<string | null>(null);
  const [attackMoveArmed, setAttackMoveArmed] = useState(false);
  const [trenchDrawMode, setTrenchDrawMode] = useState(false);
  const [wireDrawMode, setWireDrawMode] = useState(false);
  const [muted, setMuted] = useState(tacticalAudio.muted);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RTSGameEngine | null>(null);
  const rendererRef = useRef<RTSRenderer | null>(null);
  const camRef = useRef<CameraState>({ x: WEST_BASE.x + 140, y: WEST_BASE.y, zoom: 0.62 });
  const dragBoxRef = useRef<DragBox>({ active: false, startX: 0, startY: 0, endX: 0, endY: 0 });
  const trenchDragRef = useRef<{ active: boolean; startX: number; startY: number }>({
    active: false,
    startX: 0,
    startY: 0,
  });
  const panDragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({ active: false, lastX: 0, lastY: 0 });
  const keysRef = useRef<Set<string>>(new Set());
  const mouseWorldRef = useRef<{ x: number; y: number }>({ x: WEST_BASE.x + 140, y: WEST_BASE.y });

  const activePlacementRef = useRef(activePlacement);
  activePlacementRef.current = activePlacement;
  const activeAirIdRef = useRef(activeAirId);
  activeAirIdRef.current = activeAirId;
  const attackMoveRef = useRef(attackMoveArmed);
  attackMoveRef.current = attackMoveArmed;
  const trenchDrawRef = useRef(trenchDrawMode);
  trenchDrawRef.current = trenchDrawMode;
  const wireDrawRef = useRef(wireDrawMode);
  wireDrawRef.current = wireDrawMode;

  const startNewGame = useCallback((cfg: GameConfig) => {
    // Start button is a user gesture: safe to create/resume audio here.
    tacticalAudio.unlock();
    tacticalAudio.setActive(true);
    const engine = new RTSGameEngine(cfg);
    const renderer = new RTSRenderer(engine);
    engineRef.current = engine;
    rendererRef.current = renderer;
    camRef.current = { x: engine.cameraInit.x, y: engine.cameraInit.y, zoom: 0.62 };
    setActivePlacement(null);
    setActiveAirId(null);
    setAttackMoveArmed(false);
    setTrenchDrawMode(false);
    setWireDrawMode(false);
    trenchDragRef.current = { active: false, startX: 0, startY: 0 };
    setConfig(cfg);
    setHudTick((t) => t + 1);
  }, []);

  const screenToWorld = useCallback((sx: number, sy: number) => {
    const cam = camRef.current;
    const w = window.innerWidth;
    const h = window.innerHeight;
    return {
      x: cam.x + (sx - w * 0.5) / cam.zoom,
      y: cam.y + (sy - h * 0.5) / cam.zoom,
    };
  }, []);

  // Main animation & simulation loop
  useEffect(() => {
    if (!config) return;

    const handleResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);

    const handleKeyDown = (e: KeyboardEvent) => {
      tacticalAudio.unlock();
      const k = e.key.toLowerCase();
      keysRef.current.add(k);
      if (e.code === 'Space') {
        e.preventDefault();
        if (engineRef.current) {
          engineRef.current.paused = !engineRef.current.paused;
          setHudTick((t) => t + 1);
        }
      } else if (k === 'escape') {
        if (trenchDrawRef.current || wireDrawRef.current) {
          trenchDragRef.current.active = false;
          setTrenchDrawMode(false);
          setWireDrawMode(false);
        } else if (activePlacementRef.current) setActivePlacement(null);
        else if (activeAirIdRef.current) setActiveAirId(null);
        else if (attackMoveRef.current) setAttackMoveArmed(false);
        else if (engineRef.current) {
          engineRef.current.paused = !engineRef.current.paused;
          setHudTick((t) => t + 1);
        }
      } else if (k === 'q' && !e.ctrlKey && !e.metaKey) {
        setAttackMoveArmed((prev) => !prev);
      } else if (/^[1-7]$/.test(k) && engineRef.current) {
        const idx = Number(k) - 1;
        const playerSquads = engineRef.current.squads.filter(
          (s) => s.team === 'player' && s.embarkedVehicleId === null
        );
        const sq = playerSquads[idx];
        if (sq) {
          engineRef.current.selectSquadById(sq.id, e.shiftKey);
          setHudTick((t) => t + 1);
        }
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase());
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    let animId = 0;
    let lastTime = performance.now();
    let fpsCounter = 0;
    let fpsTimer = 0;
    let hudTimer = 0;
    let envTimer = 0;

    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const engine = engineRef.current;
      const renderer = rendererRef.current;
      const canvas = canvasRef.current;

      if (engine && renderer && canvas) {
        // Camera WASD / Arrow keys pan
        const cam = camRef.current;
        const panSpeed = (720 / cam.zoom) * dt;
        const keys = keysRef.current;
        if (keys.has('w') || keys.has('arrowup')) cam.y -= panSpeed;
        if (keys.has('s') || keys.has('arrowdown')) cam.y += panSpeed;
        if (keys.has('a') && !keys.has('control')) {
          // Allow A only for pan if no squad selected? No, standard RTS uses WASD for camera, so keep WASD moving camera!
          cam.x -= panSpeed;
        }
        if (keys.has('arrowleft')) cam.x -= panSpeed;
        if (keys.has('d') || keys.has('arrowright')) cam.x += panSpeed;

        cam.x = Math.max(120, Math.min(WORLD_WIDTH - 120, cam.x));
        cam.y = Math.max(120, Math.min(WORLD_HEIGHT - 120, cam.y));

        engine.update(dt);

        // Audio listener follows the camera; ambience (rain/wind/vehicle/
        // distant rumble) updates on a slow timer, throttled again inside.
        tacticalAudio.setListener(cam.x, cam.y, cam.zoom, window.innerWidth);
        envTimer += dt;
        if (envTimer >= 0.15) {
          envTimer = 0;
          let nearest: { x: number; y: number; load: number; tracked: boolean } | null = null;
          let nearestDist = Infinity;
          for (const v of engine.vehicles) {
            if (!v.isMoving) continue;
            const d = Math.hypot(v.x - cam.x, v.y - cam.y);
            if (d < nearestDist) {
              nearestDist = d;
              nearest = {
                x: v.x,
                y: v.y,
                load: Math.max(0.25, Math.min(1, v.spec.speed / 95)),
                tracked: v.spec.wheels === 0,
              };
            }
          }
          tacticalAudio.updateEnvironment({
            rain: engine.rainIntensity,
            paused: engine.paused || engine.gameOver !== null,
            combat: engine.projectiles.length,
            vehicle: nearest,
          });
        }

        // Render
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = window.innerWidth;
        const h = window.innerHeight;
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
          canvas.width = Math.floor(w * dpr);
          canvas.height = Math.floor(h * dpr);
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);

          let placement: PlacementState | null = null;
          if (activePlacementRef.current) {
            placement = engine.validatePlacement(
              'player',
              activePlacementRef.current,
              mouseWorldRef.current.x,
              mouseWorldRef.current.y
            );
          }

          const airTarget = activeAirIdRef.current
            ? {
                aircraftId: activeAirIdRef.current,
                x: mouseWorldRef.current.x,
                y: mouseWorldRef.current.y,
              }
            : null;

          let trenchPreview: TrenchDrawPreview | null = null;
          if ((trenchDrawRef.current || wireDrawRef.current) && trenchDragRef.current.active) {
            trenchPreview = (wireDrawRef.current
              ? engine.validateWireLine.bind(engine)
              : engine.validateTrenchLine.bind(engine))(
              'player',
              trenchDragRef.current.startX,
              trenchDragRef.current.startY,
              mouseWorldRef.current.x,
              mouseWorldRef.current.y
            );
          }

          renderer.render(ctx, w, h, engine, cam, dragBoxRef.current, placement, airTarget, trenchPreview);
          ctx.restore();
        }

        fpsCounter++;
        fpsTimer += dt;
        if (fpsTimer >= 0.5) {
          setFps(Math.round(fpsCounter / fpsTimer));
          fpsCounter = 0;
          fpsTimer = 0;
        }

        hudTimer += dt;
        if (hudTimer >= 0.18) {
          hudTimer = 0;
          setHudTick((t) => t + 1);
        }
      }

      animId = requestAnimationFrame(loop);
    };

    animId = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [config]);

  if (!config || !engineRef.current) {
    return <TitleScreen onStart={startNewGame} />;
  }

  const engine = engineRef.current;

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    tacticalAudio.unlock();
    const world = screenToWorld(e.clientX, e.clientY);
    mouseWorldRef.current = world;

    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      panDragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
      return;
    }

    if (e.button === 2) {
      // Right click cancels trench draw, placement or air targeting, otherwise issues tactical order
      if (trenchDrawMode || wireDrawMode) {
        trenchDragRef.current.active = false;
        setTrenchDrawMode(false);
        setWireDrawMode(false);
        return;
      }
      if (activePlacement) {
        setActivePlacement(null);
        return;
      }
      if (activeAirId) {
        setActiveAirId(null);
        return;
      }
      engine.issueRightClickOrder(world.x, world.y, attackMoveArmed);
      if (attackMoveArmed) setAttackMoveArmed(false);
      setHudTick((t) => t + 1);
      return;
    }

    if (e.button === 0) {
      if (trenchDrawMode || wireDrawMode) {
        trenchDragRef.current = { active: true, startX: world.x, startY: world.y };
        return;
      }

      if (activePlacement) {
        const placed = engine.placeBuilding('player', activePlacement, world.x, world.y);
        if (placed && !e.shiftKey) {
          setActivePlacement(null);
        }
        setHudTick((t) => t + 1);
        return;
      }

      if (activeAirId) {
        const called = engine.callAircraft('player', activeAirId, world.x, world.y);
        if (called) setActiveAirId(null);
        setHudTick((t) => t + 1);
        return;
      }

      dragBoxRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        endX: e.clientX,
        endY: e.clientY,
      };
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    mouseWorldRef.current = screenToWorld(e.clientX, e.clientY);

    if (panDragRef.current.active) {
      const dx = e.clientX - panDragRef.current.lastX;
      const dy = e.clientY - panDragRef.current.lastY;
      panDragRef.current.lastX = e.clientX;
      panDragRef.current.lastY = e.clientY;
      camRef.current.x = Math.max(120, Math.min(WORLD_WIDTH - 120, camRef.current.x - dx / camRef.current.zoom));
      camRef.current.y = Math.max(120, Math.min(WORLD_HEIGHT - 120, camRef.current.y - dy / camRef.current.zoom));
      return;
    }

    if (dragBoxRef.current.active) {
      dragBoxRef.current.endX = e.clientX;
      dragBoxRef.current.endY = e.clientY;
    }
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (panDragRef.current.active) {
      panDragRef.current.active = false;
    }
    if (e.button === 0 && trenchDragRef.current.active) {
      const start = trenchDragRef.current;
      trenchDragRef.current = { active: false, startX: 0, startY: 0 };
      const world = screenToWorld(e.clientX, e.clientY);
      const seg = wireDrawMode
        ? engine.placeWireLine('player', start.startX, start.startY, world.x, world.y)
        : engine.placeTrenchLine('player', start.startX, start.startY, world.x, world.y);
      if (seg && !e.shiftKey) {
        setTrenchDrawMode(false);
        setWireDrawMode(false);
      }
      setHudTick((t) => t + 1);
      return;
    }
    if (e.button === 0 && dragBoxRef.current.active) {
      const box = dragBoxRef.current;
      dragBoxRef.current = { active: false, startX: 0, startY: 0, endX: 0, endY: 0 };
      const p1 = screenToWorld(box.startX, box.startY);
      const p2 = screenToWorld(box.endX, box.endY);
      engine.selectInBox(p1.x, p1.y, p2.x, p2.y, e.shiftKey);
      setHudTick((t) => t + 1);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const cam = camRef.current;
    const prevZoom = cam.zoom;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.max(0.24, Math.min(2.4, prevZoom * factor)) // rodada R: mapa maior pede zoom-out, interior pede zoom-in;

    // Anchored zoom toward mouse cursor
    const w = window.innerWidth;
    const h = window.innerHeight;
    const wx = cam.x + (e.clientX - w * 0.5) / prevZoom;
    const wy = cam.y + (e.clientY - h * 0.5) / prevZoom;

    cam.zoom = nextZoom;
    cam.x = Math.max(120, Math.min(WORLD_WIDTH - 120, wx - (e.clientX - w * 0.5) / nextZoom));
    cam.y = Math.max(120, Math.min(WORLD_HEIGHT - 120, wy - (e.clientY - h * 0.5) / nextZoom));
  };

  void hudTick;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#121611]">
      <canvas
        ref={canvasRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onWheel={handleWheel}
        onContextMenu={(e) => e.preventDefault()}
        className="block w-full h-full cursor-crosshair"
      />

      <GameHUD
        engine={engine}
        fps={fps}
        cam={camRef.current}
        viewportW={viewport.w}
        viewportH={viewport.h}
        activePlacement={activePlacement}
        activeAirId={activeAirId}
        attackMoveArmed={attackMoveArmed}
        trenchDrawMode={trenchDrawMode}
        wireDrawMode={wireDrawMode}
        muted={muted}
        onSelectPlacement={(k) => {
          setActiveAirId(null);
          setAttackMoveArmed(false);
          setTrenchDrawMode(false);
          setWireDrawMode(false);
          trenchDragRef.current.active = false;
          setActivePlacement(k);
        }}
        onSelectAir={(id) => {
          setActivePlacement(null);
          setAttackMoveArmed(false);
          setTrenchDrawMode(false);
          setWireDrawMode(false);
          trenchDragRef.current.active = false;
          setActiveAirId(id);
        }}
        onToggleAttackMove={() => {
          setActivePlacement(null);
          setActiveAirId(null);
          setTrenchDrawMode(false);
          setWireDrawMode(false);
          trenchDragRef.current.active = false;
          setAttackMoveArmed((v) => !v);
        }}
        onToggleTrenchDraw={() => {
          setActivePlacement(null);
          setActiveAirId(null);
          setAttackMoveArmed(false);
          setWireDrawMode(false);
          trenchDragRef.current.active = false;
          setTrenchDrawMode((v) => !v);
        }}
        onToggleWireDraw={() => {
          setActivePlacement(null);
          setActiveAirId(null);
          setAttackMoveArmed(false);
          setTrenchDrawMode(false);
          trenchDragRef.current.active = false;
          setWireDrawMode((v) => !v);
        }}
        onCancelModes={() => {
          // Direct clears only: chaining the toggle handlers above re-enabled
          // trench/attack-move (queued setState(false) then !v flipped back on).
          setActivePlacement(null);
          setActiveAirId(null);
          setAttackMoveArmed(false);
          setTrenchDrawMode(false);
          setWireDrawMode(false);
          trenchDragRef.current.active = false;
        }}
        onTogglePause={() => {
          engine.paused = !engine.paused;
          setHudTick((t) => t + 1);
        }}
        onToggleSpeed={() => {
          engine.speedMultiplier = engine.speedMultiplier === 1 ? 2 : 1;
          setHudTick((t) => t + 1);
        }}
        onToggleMute={() => {
          tacticalAudio.unlock();
          tacticalAudio.setMuted(!tacticalAudio.muted);
          setMuted(tacticalAudio.muted);
        }}
        onJumpCamera={(wx, wy) => {
          camRef.current.x = Math.max(120, Math.min(WORLD_WIDTH - 120, wx));
          camRef.current.y = Math.max(120, Math.min(WORLD_HEIGHT - 120, wy));
        }}
        onExitToMenu={() => {
          tacticalAudio.setActive(false);
          setConfig(null);
        }}
        onTickRefresh={() => setHudTick((t) => t + 1)}
      />

      {engine.gameOver && (
        <VictoryModal
          winner={engine.gameOver.winner}
          reason={engine.gameOver.reason}
          stats={engine.stats}
          elapsedSeconds={engine.time}
          playerTickets={engine.playerTickets}
          enemyTickets={engine.enemyTickets}
          pointsHeld={{
            player: engine.capturePoints.filter((cp) => cp.owner === 'player').length,
            enemy: engine.capturePoints.filter((cp) => cp.owner === 'enemy').length,
          }}
          onPlayAgain={() => startNewGame(config)}
          onBackToMenu={() => {
            tacticalAudio.setActive(false);
            setConfig(null);
          }}
        />
      )}
    </div>
  );
}
