import { useState } from 'react';
import {
  Building2,
  Shield,
  Users,
  Truck,
  ChevronRight,
  ChevronLeft,
  Volume2,
  VolumeX,
  Crosshair,
  Shovel,
  ArrowUpRight,
  Handshake,
  Activity,
  X,
} from 'lucide-react';
import { BUILDING_SPECS } from '../game/buildings';
import { RTSGameEngine } from '../game/engine';
import {
  FACTIONS,
  FPV_SQUAD_SPECS,
  getSquadTemplateForFaction,
  ROLE_STATS,
  SOLDIER_TRAIT_LABELS,
  SQUAD_TEMPLATES,
  VETERANCY_RANK_LABELS,
} from '../game/factions';
import { tacticalAudio } from '../game/audio';
import {
  BUILDING_LORE,
  ROLE_LORE,
  URBAN_LORE,
  VEHICLE_VETERANCY_LABELS,
  vehicleCrewSize,
  vehicleLore,
} from '../game/lore';
import { CameraState } from '../game/renderer';
import { BuildingKind, SoldierAction, SquadKind, Stance } from '../game/types';
import { Minimap } from './Minimap';
import { TacticalCardSilhouette } from './TacticalIcons';

const ACTION_LABELS: Record<SoldierAction, string> = {
  idle: 'Em posição',
  walking: 'Marchando',
  running: 'Correndo',
  firing: 'Atirando',
  reloading: 'Recarregando',
  digging: 'Cavando',
  building: 'Construindo',
  carrying: 'Carregando',
  dragging: 'Resgatando',
  garrisoning: 'Guarnecendo',
  entering: 'Entrando',
  exiting: 'Saindo',
  surrendered: 'Rendido',
};

export type HudTab = 'obras' | 'defesas' | 'infantaria' | 'blindados';

interface GameHUDProps {
  engine: RTSGameEngine;
  fps: number;
  cam: CameraState;
  viewportW: number;
  viewportH: number;
  activePlacement: BuildingKind | null;
  activeAirId: string | null;
  attackMoveArmed: boolean;
  trenchDrawMode: boolean;
  wireDrawMode: boolean;
  muted: boolean;
  onSelectPlacement: (kind: BuildingKind | null) => void;
  onSelectAir: (airId: string | null) => void;
  onToggleAttackMove: () => void;
  onToggleTrenchDraw: () => void;
  onToggleWireDraw: () => void;
  onCancelModes: () => void;
  onTogglePause: () => void;
  onToggleSpeed: () => void;
  onToggleMute: () => void;
  onJumpCamera: (wx: number, wy: number) => void;
  onExitToMenu: () => void;
  onTickRefresh: () => void;
}

export function GameHUD({
  engine,
  fps,
  cam,
  viewportW,
  viewportH,
  activePlacement,
  activeAirId,
  attackMoveArmed,
  trenchDrawMode,
  wireDrawMode,
  muted,
  onSelectPlacement,
  onSelectAir,
  onToggleAttackMove,
  onToggleTrenchDraw,
  onToggleWireDraw,
  onCancelModes,
  onTogglePause,
  onToggleSpeed,
  onToggleMute,
  onJumpCamera,
  onExitToMenu,
  onTickRefresh,
}: GameHUDProps) {
  const [tab, setTab] = useState<HudTab>('obras');
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [showTips, setShowTips] = useState(false);
  const [showRoster, setShowRoster] = useState(true);
  const [volume, setVolume] = useState(Math.round(tacticalAudio.volume * 100));

  const econ = engine.economy.player;
  const fac = FACTIONS[engine.config.playerFaction];
  const soldiersCount = engine.getTotalSoldiers();

  const hasCompleted = (kind: BuildingKind) =>
    engine.buildings.some((b) => b.team === 'player' && b.kind === kind && b.progress >= 100);

  const playerSquads = engine.squads.filter((s) => s.team === 'player' && s.embarkedVehicleId === null);
  const playerVehicles = engine.vehicles.filter((v) => v.team === 'player');
  const selectedSquads = engine.squads.filter((s) => s.selected && s.team === 'player');
  const selectedVehicles = engine.vehicles.filter((v) => v.selected && v.team === 'player');
  const selectedBuildings = engine.buildings.filter((b) => b.selected && b.team === 'player');
  const playerFobs = engine.buildings.filter(
    (b) => b.team === 'player' && b.kind === 'base_avancada' && b.progress >= 100
  );

  // Persistent, clickable alert chips (playtest legibility): only the states
  // the player must act on, each jumping the camera to the problem.
  const dryTurrets = engine.buildings.filter(
    (b) =>
      b.team === 'player' &&
      b.progress >= 100 &&
      (b.kind === 'posto_mg' || b.kind === 'bunker_aa') &&
      (b.turretAmmo ?? 1) < 1
  );
  const lowTurrets = engine.buildings.filter(
    (b) =>
      b.team === 'player' &&
      b.progress >= 100 &&
      (b.kind === 'posto_mg' || b.kind === 'bunker_aa') &&
      (b.turretAmmo ?? 0) >= 1 &&
      (b.turretAmmo ?? 0) <= (b.turretMaxAmmo ?? 1) * 0.25
  );
  const floodedTrenches = engine.trenchSegments.filter((t) => t.team === 'player' && t.flood >= 0.55);
  const floodedPrefab = engine.buildings.filter(
    (b) => b.team === 'player' && b.kind === 'trincheira' && (b.flood ?? 0) >= 0.55
  );
  // Rodada 2 logistics alerts: convoy under fire, convoy held by a blocked
  // road, isolated FOB living off draining stock. Click jumps the camera.
  const convoysUnderAttack = [
    ...playerFobs
      .filter((f) => f.fobSupply && f.fobSupply.underAttackTimer > 0)
      .map((f) => ({ x: f.fobSupply!.truckX, y: f.fobSupply!.truckY, label: 'COMBOIO DA FOB SOB ATAQUE', cargo: Math.round(f.fobSupply!.cargo) })),
    ...engine.farms
      .filter((f) => f.ownerTeam === 'player' && f.truck.underAttackTimer > 0)
      .map((f) => ({ x: f.truck.x, y: f.truck.y, label: 'COMBOIO DA FAZENDA SOB ATAQUE', cargo: Math.round(f.truck.cargo) })),
  ];
  const convoysHeld = [
    ...playerFobs
      .filter((f) => f.fobSupply && f.fobSupply.held)
      .map((f) => ({ x: f.fobSupply!.truckX, y: f.fobSupply!.truckY, label: 'COMBOIO PARADO · ESTRADA BLOQUEADA' })),
    ...engine.farms
      .filter((f) => f.ownerTeam === 'player' && f.truck.held)
      .map((f) => ({ x: f.truck.x, y: f.truck.y, label: 'COMBOIO PARADO · ESTRADA BLOQUEADA' })),
  ];
  const isolatedFobs = playerFobs.filter((f) => f.fobSupply?.supplyCut);
  // Rodada 3 alerts: wire belt torn open, squad under heavy shelling exposed.
  const tornWire = engine.wireSegments.filter(
    (w) => w.team === 'player' && w.progress >= 100 && w.hp < w.maxHp * 0.45
  );
  const shelledSquads = engine.squads.filter(
    (sq) =>
      sq.team === 'player' &&
      !sq.surrendered &&
      sq.soldiers.some((sol) => sol.state === 'alive' && sol.bombardmentIntensity > 0.65 && !sol.inTrench)
  );

  const squadUsage = engine.getTeamSquadUsage('player');
  const personnel = engine.getPersonnelUsage('player');
  const activeBuilds = engine.buildings.filter((b) => b.team === 'player' && b.progress < 100);
  const queuedItems = engine.buildings
    .filter((b) => b.team === 'player' && b.productionQueue.length > 0)
    .flatMap((b) => b.productionQueue.map((item, idx) => ({ buildingName: b.name, item, isHead: idx === 0 })));
  const centerPoint = engine.capturePoints.find((cp) => cp.id === 'B');

  const formatTime = (hFloat: number) => {
    const h = Math.floor(hFloat) % 24;
    const m = Math.floor((hFloat % 1) * 60);
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
  };

  const obrasList: BuildingKind[] = [
    'quartel',
    'fabrica_municao',
    'oficina',
    'base_avancada',
    'heliponto',
    'pista',
    'estacao_medica',
    'fazenda',
    'galpao',
  ];
  const defesasList: BuildingKind[] = ['trincheira', 'posto_mg', 'bunker_aa'];

  const handleBuildingCardClick = (kind: BuildingKind) => {
    if (activePlacement === kind) {
      onSelectPlacement(null);
      return;
    }
    const spec = BUILDING_SPECS[kind];
    const count = engine.buildings.filter((b) => b.team === 'player' && b.kind === kind).length;
    if (spec.maxCount !== undefined && count >= spec.maxCount) {
      tacticalAudio.playError();
      engine.notify(`${spec.name}: limite atingido (${count}/${spec.maxCount}).`, 'warn');
      onTickRefresh();
      return;
    }
    const missingReq = spec.requires?.find((r) => !hasCompleted(r));
    if (missingReq) {
      tacticalAudio.playError();
      engine.notify(`${spec.name} exige ${BUILDING_SPECS[missingReq].name} operacional.`, 'warn');
      onTickRefresh();
      return;
    }
    if (econ.supply < spec.costSupply || econ.food < spec.costFood) {
      tacticalAudio.playError();
      engine.notify(
        `Supply insuficiente para ${spec.name} (${Math.floor(econ.supply)}/${spec.costSupply}).`,
        'warn'
      );
      onTickRefresh();
      return;
    }
    onSelectPlacement(kind);
  };

  const renderBuildingTile = (kind: BuildingKind) => {
    const spec = BUILDING_SPECS[kind];
    const count = engine.buildings.filter((b) => b.team === 'player' && b.kind === kind).length;
    const missingReq = spec.requires?.find((r) => !hasCompleted(r));
    const atMax = spec.maxCount !== undefined && count >= spec.maxCount;
    const cantAfford = econ.supply < spec.costSupply || econ.food < spec.costFood;
    const isSelected = activePlacement === kind;

    return (
      <button
        key={kind}
        onClick={() => handleBuildingCardClick(kind)}
        title={`${spec.name} (${spec.buildTime}s): ${spec.description}${missingReq ? ` (Exige ${BUILDING_SPECS[missingReq].name})` : ''}`}
        className={`relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border text-left transition-colors cursor-pointer ${
          isSelected
            ? 'bg-[#2a3826]/95 border-[#84cc16] text-white'
            : missingReq || atMax
            ? 'bg-[#121512]/85 border-white/10 text-white/40 hover:border-white/25'
            : cantAfford
            ? 'bg-[#171915]/88 border-amber-500/35 text-amber-100/80 hover:border-amber-400'
            : 'bg-[#171a16]/88 border-white/15 text-[#eef2ec] hover:border-white/50 hover:bg-[#20261f]/95'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num leading-none">
          <span className={econ.supply < spec.costSupply ? 'text-red-400 font-semibold' : 'text-[#f3f4f6] font-semibold'}>
            {spec.costSupply}
          </span>
          {spec.maxCount ? (
            <span className="text-[10px] text-white/50">{count}/{spec.maxCount}</span>
          ) : (
            <span className="text-[10px] text-white/45">{spec.buildTime}s</span>
          )}
        </div>

        <div className="flex items-center justify-center my-auto text-white/85">
          <TacticalCardSilhouette id={kind} className="w-12 h-8" />
        </div>

        <div className="text-[9.5px] font-display font-semibold uppercase tracking-wide leading-[1.05] text-center whitespace-normal break-words">
          {missingReq ? `Req: ${BUILDING_SPECS[missingReq].name.split(' ')[0]}` : spec.name}
        </div>
      </button>
    );
  };

  // --- Item 1: click-to-inspect sheet (soldier / vehicle / building / urban)
  const teamLabel = (team: string) =>
    team === 'player' ? 'Sua força' : team === 'enemy' ? 'Inimigo' : team === 'rebel' ? 'Rebeldes' : 'Neutro';
  const sheetRow = (label: string, value: string) => (
    <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 py-0.5 border-b border-white/5">
      <span className="text-[10px] uppercase tracking-wider text-white/50">{label}</span>
      <span className="min-w-0 break-words text-[11.5px] font-mono-num text-white/90 text-right">{value}</span>
    </div>
  );
  const renderInspectSheet = () => {
    const t = engine.inspected;
    if (!t) return null;
    let title = 'Registro perdido';
    let subtitle = '';
    let purpose = '';
    let lore = '';
    let rows: Array<[string, string]> = [];
    let extra: React.ReactNode = null;

    if (t.kind === 'soldier') {
      const sq = engine.squads.find((x) => x.id === t.squadId);
      const sol = sq?.soldiers.find((x) => x.id === t.id);
      if (sq && sol) {
        const role = ROLE_LORE[sol.role];
        title = `${sol.name} · ${sol.bio.fullName}`;
        subtitle = `${role.title} · ${teamLabel(sq.team)}${sq.faction !== 'rebel' ? ` · ${FACTIONS[sq.faction].shortName}` : ''} · ${sq.name}`;
        purpose = role.purpose;
        lore = sol.bio.backstory;
        rows = [
          ['Idade / origem', `${sol.bio.age} anos · ${sol.bio.hometown}`],
          ['Profissão anterior', sol.bio.previousProfession],
          ['Motivo', sol.bio.motive],
          ['Traço', SOLDIER_TRAIT_LABELS[sol.trait]],
          ['Patente / XP', `${VETERANCY_RANK_LABELS[sol.rank]} · ${Math.round(sol.xp)} XP`],
          ['Estado', sol.state === 'dead' ? 'Baixa' : sol.state === 'downed' ? 'Ferido grave' : ACTION_LABELS[sol.action]],
          ['Vida / moral', `${Math.max(0, Math.round(sol.hp))}/${sol.maxHp} · ${Math.round(sol.moral)}%`],
          ['Batalhas / abates', `${sol.record.battles} · ${sol.record.kills}${sol.record.vehicleKills ? ` (${sol.record.vehicleKills} blindado(s))` : ''}`],
          ['Dano causado / sofrido', `${Math.round(sol.record.damageDealt)} / ${Math.round(sol.record.damageTaken)}`],
        ];
      }
    } else if (t.kind === 'vehicle') {
      const v = engine.vehicles.find((x) => x.id === t.id);
      if (v) {
        const sheet = vehicleLore(v.spec, v.faction);
        title = `${v.callsign} · ${v.spec.name}`;
        subtitle = `${v.spec.roleLabel} · ${teamLabel(v.team)}${v.faction !== 'rebel' ? ` · ${FACTIONS[v.faction].shortName}` : ''}`;
        purpose = sheet.purpose;
        lore = sheet.lore;
        rows = [
          ['Veterania', `${'★'.repeat(v.veterancy)}${v.veterancy ? ' ' : ''}${VEHICLE_VETERANCY_LABELS[v.veterancy]} · ${Math.round(v.xp)} XP`],
          ['Blindagem (HP)', `${Math.max(0, Math.round(v.hp))}/${v.spec.maxHp}`],
          ['Combustível', `${Math.round(v.fuel)}/${v.spec.fuelCapacity}`],
          ['Em serviço há', `${Math.max(0, Math.round(engine.time - v.commissionedAt))}s`],
          ['Batalhas', `${v.record.battles}`],
          ['Abates', `${v.record.kills} (${v.record.vehicleKills} blindado(s)/aeronave(s))`],
          ['Tiros disparados', `${v.record.shotsFired}`],
          ['Dano causado / sofrido', `${Math.round(v.record.damageDealt)} / ${Math.round(v.record.damageTaken)}`],
          ['Tripulação', `${v.crew.length}/${v.crewRequired} homens do Quartel`],
          ...(v.passengerSquadIds.length
            ? [['Transportando', `${v.passengerSquadIds.length} pelotão(ões)`] as [string, string]]
            : []),
        ];
        extra = (
          <div className="mt-1.5">
            <div className="text-[10px] uppercase tracking-wider text-white/50 mb-0.5">Tripulação</div>
            {v.crew.map((c) => (
              <div key={c.duty} className="py-0.5 border-b border-white/5" title={c.bio.backstory}>
                <span className="text-[11.5px] text-white/90">{c.duty}: {c.name}</span>
                <span className="block text-[10.5px] text-white/55">
                  {c.bio.fullName}, {c.bio.age} anos, de {c.bio.hometown} · antes: {c.bio.previousProfession}
                </span>
              </div>
            ))}
          </div>
        );
      } else {
        subtitle = 'Blindado destruído ou fora de contato';
        lore = 'O casco ficou no campo. A ficha de batalha dele se encerra aqui — que a tripulação seja lembrada.';
      }
    } else if (t.kind === 'building') {
      const b = engine.buildings.find((x) => x.id === t.id);
      if (b) {
        const sheet = BUILDING_LORE[b.kind];
        title = b.name;
        subtitle = `${sheet.title} · ${teamLabel(b.team)}`;
        purpose = sheet.purpose;
        lore = sheet.lore;
        rows = [
          ['Integridade (HP)', `${Math.max(0, Math.round(b.hp))}/${b.maxHp}`],
          ['Estado', b.progress >= 100 ? 'Operacional' : `Em obra ${Math.floor(b.progress)}% (${b.activeWorkers} trabalhando)`],
          ...(b.garrisonSquadIds.length
            ? [['Guarnição', `${b.garrisonSquadIds.length} pelotão(ões)`] as [string, string]]
            : []),
          ...(b.kind === 'quartel' && (b.team === 'player' || b.team === 'enemy')
            ? (() => {
                const u = engine.getPersonnelUsage(b.team);
                return [
                  ['Efetivo sustentado', `${u.total}/${u.capacity} homens (${u.perBarracks}/quartel)`],
                  ['Quartéis', `${u.barracksTotal}/${u.maxBarracks} (${u.barracksOperational} operacional(is))`],
                  ['Em campo / tripulação / fila', `${u.field} / ${u.crew} / ${u.queued}`],
                ] as Array<[string, string]>;
              })()
            : []),
          ...(b.turretMaxAmmo
            ? [['Munição do posto', `${Math.floor(b.turretAmmo ?? 0)}/${b.turretMaxAmmo} ${BUILDING_SPECS[b.kind].turretAmmoLabel ?? ''}`] as [string, string]]
            : []),
          ...(b.record.shotsFired > 0 || b.record.kills > 0
            ? [
                ['Batalhas / abates', `${b.record.battles} · ${b.record.kills}`] as [string, string],
                ['Tiros / dano causado', `${b.record.shotsFired} · ${Math.round(b.record.damageDealt)}`] as [string, string],
              ]
            : []),
          ...(b.record.damageTaken > 0
            ? [['Dano sofrido', `${Math.round(b.record.damageTaken)}`] as [string, string]]
            : []),
        ];
        if (b.productionQueue.length > 0) {
          extra = (
            <div className="mt-1.5">
              <div className="text-[10px] uppercase tracking-wider text-white/50 mb-0.5">
                {b.kind === 'quartel' ? 'Em treinamento no pátio' : 'Fila de produção'}
              </div>
              {b.productionQueue.map((q, i) => (
                <div key={i} className="flex justify-between gap-2 py-0.5 border-b border-white/5 text-[11.5px]">
                  <span className="text-white/90">{q.label}</span>
                  <span className={`font-mono-num ${q.waitingCrew ? 'font-bold text-red-300' : 'text-white/70'}`}>
                    {q.waitingCrew
                      ? `SEM TRIPULAÇÃO (${q.personnel} homens)`
                      : `${q.personnel} homens · ${Math.ceil(q.remaining)}s`}
                  </span>
                </div>
              ))}
            </div>
          );
        }
      } else {
        subtitle = 'Estrutura destruída';
        lore = 'Só restou entulho e fumaça onde ela ficava.';
      }
    } else {
      const ub = engine.urbanBuildings.find((x) => x.id === t.id);
      if (ub) {
        const sheet = URBAN_LORE[ub.kind];
        title = sheet.title;
        subtitle = `Bloco urbano · ${teamLabel(ub.ownerTeam)}`;
        purpose = sheet.purpose;
        lore = sheet.lore;
        const garrison = ub.garrisonSquadIds
          .map((id) => engine.squads.find((sq) => sq.id === id))
          .filter(Boolean);
        rows = [
          ['Integridade (HP)', ub.kind === 'praca' ? '—' : `${Math.max(0, Math.round(ub.hp))}/${ub.maxHp}`],
          ['Estado', ub.damageState === 'inteiro' ? 'Inteiro' : ub.damageState === 'danificado' ? 'Danificado' : 'Ruína'],
          [
            'Guarnição',
            garrison.length
              ? garrison.map((sq) => `${sq!.name} (${sq!.soldiers.filter((x) => x.state === 'alive').length})`).join(', ')
              : 'Nenhuma — clique direito com pelotão para guarnecer',
          ],
        ];
      }
    }

    return (
      <div className="pointer-events-auto fixed left-16 top-24 z-30 w-[348px] max-w-[calc(100vw-80px)] max-h-[72vh] overflow-y-auto bg-[#141713]/95 backdrop-blur-md border border-amber-400/40 shadow-2xl p-3">
        <div className="flex items-start justify-between gap-2 border-b border-white/10 pb-1.5">
          <div>
            <div className="font-display font-bold uppercase tracking-wide text-[#f3e9c8] text-[15px] leading-tight">{title}</div>
            <div className="text-[10.5px] text-white/60">{subtitle}</div>
          </div>
          <button
            onClick={() => {
              engine.inspected = null;
              onTickRefresh();
            }}
            className="p-1 border border-white/20 text-white/70 hover:text-white cursor-pointer"
            title="Fechar ficha"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        {purpose && <p className="text-[12px] leading-snug text-white/85 mt-2">{purpose}</p>}
        {lore && <p className="text-[11.5px] leading-snug text-[#d8cfae]/90 italic mt-1.5">{lore}</p>}
        <div className="mt-2">{rows.map(([label, value]) => sheetRow(label, value))}</div>
        {extra}
        <div className="mt-2 text-[9.5px] uppercase tracking-wider text-white/40">
          Clique em qualquer soldado, blindado ou prédio para trocar a ficha
        </div>
      </div>
    );
  };

  return (
    <div
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-2.5"
      onContextMenu={(e) => {
        // Right-clicks landing on a HUD panel never reach the canvas, so
        // they used to vanish silently. Cancel armed modes like the canvas
        // does, and otherwise say plainly that no order was given.
        e.preventDefault();
        if (activePlacement || activeAirId || trenchDrawMode || wireDrawMode || attackMoveArmed) {
          onCancelModes();
          engine.notify('Modo cancelado (clique direito sobre o painel).', 'info');
          onTickRefresh();
        } else if (selectedSquads.length > 0 || selectedVehicles.length > 0 || selectedBuildings.length > 0) {
          tacticalAudio.playError();
          engine.notify('Ordem não dada: esse clique caiu sobre o painel. Clique com o botão direito no mapa.', 'warn');
          onTickRefresh();
        }
      }}
    >
      {/* TOP ROW: Left Menu/Quick-Select · Center Tickets · Right Resources & Minimap */}
      <div className="flex w-full min-w-0 items-start justify-between gap-2">
        {/* TOP-LEFT: Menu / Tips / Pause + Quick-Select Squad Tiles */}
        <div className="pointer-events-auto flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1">
            <button
              onClick={onExitToMenu}
              className="px-2.5 py-1 bg-[#161916]/85 hover:bg-[#242a24] border border-white/20 text-[11px] font-display font-semibold tracking-wider text-white uppercase cursor-pointer"
            >
              Menu
            </button>
            <button
              onClick={() => setShowTips((v) => !v)}
              className={`px-2.5 py-1 border text-[11px] font-display font-semibold tracking-wider uppercase cursor-pointer ${
                showTips
                  ? 'bg-[#2a3826] border-[#84cc16] text-white'
                  : 'bg-[#161916]/85 hover:bg-[#242a24] border-white/20 text-white'
              }`}
            >
              Dicas
            </button>
            <button
              onClick={onTogglePause}
              className={`px-2.5 py-1 border text-[11px] font-display font-semibold tracking-wider uppercase cursor-pointer ${
                engine.paused
                  ? 'bg-amber-600/85 border-amber-300 text-white'
                  : 'bg-[#161916]/85 hover:bg-[#242a24] border-white/20 text-white'
              }`}
            >
              {engine.paused ? 'Retomar [Espaço]' : 'Pausar [Espaço]'}
            </button>
            <button
              onClick={onToggleSpeed}
              className={`px-2 py-1 border text-[11px] font-mono-num uppercase cursor-pointer ${
                engine.speedMultiplier === 2
                  ? 'bg-[#2a3826] border-[#84cc16] text-[#bef264]'
                  : 'bg-[#161916]/85 border-white/20 text-white/85'
              }`}
            >
              {engine.speedMultiplier}x
            </button>
            <button
              onClick={onToggleMute}
              title={muted ? 'Ativar som' : 'Silenciar'}
              className="p-1 bg-[#161916]/85 hover:bg-[#242a24] border border-white/20 text-white cursor-pointer"
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            </button>
            <input
              type="range"
              min={0}
              max={100}
              value={volume}
              title={`Volume ${volume}%`}
              aria-label="Volume"
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                tacticalAudio.unlock();
                tacticalAudio.setVolume(v / 100);
              }}
              className="w-16 min-w-10 shrink accent-lime-400 cursor-pointer"
            />
          </div>

          <div className="max-w-full break-words text-[11px] font-mono-num text-white/75 drop-shadow">
            {fac.shortName} · {formatTime(engine.timeOfDay)} · {fps} FPS
            {engine.config.weather === 'chuva' && (
              <>
                {' · '}
                <span className={engine.rainIntensity >= 0.6 ? 'text-sky-200' : 'text-white/75'}>
                  {engine.weatherLabel()}
                </span>
                {engine.groundWetness > 0.3 && (
                  <span className="text-amber-200/90"> · Lama {Math.round(engine.groundWetness * 100)}%</span>
                )}
              </>
            )}
          </div>

          {/* Left-edge Quick-Select Unit Tiles (just like the reference HUD) */}
          <div className="flex flex-col gap-1.5 mt-1 max-h-[340px] overflow-y-auto pr-1">
            {playerSquads.slice(0, 7).map((sq, idx) => {
              const alive = sq.soldiers.filter((s) => s.state === 'alive').length;
              return (
                <button
                  key={sq.id}
                  onClick={(e) => {
                    engine.selectSquadById(sq.id, e.shiftKey);
                    onJumpCamera(sq.x, sq.y);
                    onTickRefresh();
                  }}
                  title={`${sq.name} (Tecla ${idx + 1}) · Munição ${Math.round(sq.ammo)}%${sq.ammo <= 0.5 ? ' — SEM MUNIÇÃO, não atira' : sq.ammo < 20 ? ' — baixa' : ''}`}
                  className={`relative w-12 h-9 border flex items-center justify-center cursor-pointer transition-colors ${
                    sq.ammo <= 0.5
                      ? 'bg-red-950/85 border-red-400 text-red-100'
                      : sq.selected
                      ? 'bg-[#2563eb]/45 border-white text-white'
                      : 'bg-[#161916]/82 border-white/20 text-white/85 hover:border-white/55'
                  }`}
                >
                  <span className="absolute top-0.5 left-1 text-[9px] font-mono-num text-white/60">
                    {idx + 1}
                  </span>
                  <TacticalCardSilhouette id={sq.kind} className="w-8 h-5" />
                  <span className="absolute bottom-0.5 right-1 text-[10px] font-mono-num font-bold">
                    {alive}
                  </span>
                  <span className="absolute bottom-0 left-0 h-[3px] bg-black/50" style={{ width: '100%' }}>
                    <span
                      className={`block h-full ${sq.ammo < 20 ? 'bg-red-400' : 'bg-amber-300'}`}
                      style={{ width: `${Math.max(0, Math.min(100, sq.ammo))}%` }}
                    />
                  </span>
                </button>
              );
            })}

            {playerVehicles.slice(0, 4).map((v) => (
              <button
                key={v.id}
                onClick={(e) => {
                  engine.selectVehicleById(v.id, e.shiftKey);
                  engine.inspected = { kind: 'vehicle', id: v.id };
                  onJumpCamera(v.x, v.y);
                  onTickRefresh();
                }}
                title={`${v.spec.name} · Combustível ${Math.round(v.fuel)}%${v.fuel <= 0 ? ' — SEM COMBUSTÍVEL, marcha lenta' : v.fuel < 20 ? ' — baixo' : ''}`}
                className={`relative w-12 h-9 border flex items-center justify-center cursor-pointer transition-colors ${
                  v.fuel <= 0
                    ? 'bg-red-950/85 border-red-400 text-red-100'
                    : v.selected
                    ? 'bg-[#2563eb]/45 border-white text-white'
                    : 'bg-[#161916]/82 border-white/20 text-white/85 hover:border-white/55'
                }`}
              >
                <TacticalCardSilhouette id={v.spec.id} className="w-8 h-5" />
                {v.passengerSquadIds.length > 0 && (
                  <span className="absolute bottom-0.5 right-1 text-[9px] font-mono-num text-sky-300 font-bold">
                    10
                  </span>
                )}
                <span className="absolute bottom-0 left-0 h-[3px] bg-black/50" style={{ width: '100%' }}>
                  <span
                    className={`block h-full ${v.fuel < 20 ? 'bg-red-400' : 'bg-sky-300'}`}
                    style={{ width: `${Math.max(0, Math.min(100, v.fuel))}%` }}
                  />
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* TOP-CENTER: Tickets & A/B/C Capture Points Bar */}
        <div className="pointer-events-auto flex min-w-0 flex-1 flex-col items-center gap-1.5">
          {engine.config.mode === 'fronteira' ? (
            <div className="flex max-w-full items-center gap-2 border border-white/15 bg-[#161916]/88 px-2.5 py-1.5 shadow-xl backdrop-blur-md min-[1100px]:gap-4 min-[1400px]:gap-5 min-[1400px]:px-4">
              {/* Player Tickets */}
              <div className="w-[clamp(68px,9vw,128px)] min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-1">
                  <span className="font-mono-num text-xl font-bold text-white leading-none">
                    {Math.ceil(engine.playerTickets)}
                  </span>
                  <span className="text-[10px] text-white/60 uppercase tracking-wider">
                    Tickets
                    {engine.playerTicketBleedPerMin > 0 && (
                      <span className="ml-1 font-mono-num font-bold normal-case text-red-300">
                        -{Math.round(engine.playerTicketBleedPerMin)}/min
                      </span>
                    )}
                  </span>
                </div>
                <div className="h-1 bg-white/10 mt-1 overflow-hidden">
                  <div
                    className="h-full bg-[#3b82f6]"
                    style={{ width: `${Math.min(100, (engine.playerTickets / 500) * 100)}%` }}
                  />
                </div>
              </div>

              {/* Capture Diamonds A B C */}
              <div className="flex shrink-0 items-center gap-2 px-1 min-[1100px]:gap-3 min-[1100px]:px-2">
                {engine.capturePoints.map((cp) => (
                  <button
                    key={cp.id}
                    onClick={() => onJumpCamera(cp.x, cp.y)}
                    title={cp.name}
                    className="flex flex-col items-center gap-0.5 cursor-pointer group"
                  >
                    <div
                      className={`w-3.5 h-3.5 rotate-45 border transition-colors ${
                        cp.owner === 'player'
                          ? 'bg-[#3b82f6] border-white'
                          : cp.owner === 'enemy'
                          ? 'bg-[#ef4444] border-white'
                          : 'bg-transparent border-[#d9a441] group-hover:bg-[#d9a441]/30'
                      }`}
                    />
                    <span className="text-[10px] font-mono-num text-white/80 mt-0.5">{cp.id}</span>
                  </button>
                ))}
              </div>

              {/* Enemy Tickets */}
              <div className="w-[clamp(68px,9vw,128px)] min-w-0 text-right">
                <div className="flex flex-wrap items-baseline justify-between gap-x-1">
                  <span className="text-[10px] text-white/60 uppercase tracking-wider">
                    {engine.enemyTicketBleedPerMin > 0 && (
                      <span className="mr-1 font-mono-num font-bold normal-case text-amber-300">
                        -{Math.round(engine.enemyTicketBleedPerMin)}/min
                      </span>
                    )}
                    Inimigo
                  </span>
                  <span className="font-mono-num text-xl font-bold text-white leading-none">
                    {Math.ceil(engine.enemyTickets)}
                  </span>
                </div>
                <div className="h-1 bg-white/10 mt-1 overflow-hidden">
                  <div
                    className="h-full bg-[#ef4444] ml-auto"
                    style={{ width: `${Math.min(100, (engine.enemyTickets / 500) * 100)}%` }}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="flex max-w-full flex-wrap items-center justify-center gap-x-4 gap-y-1 border border-white/15 bg-[#161916]/88 px-5 py-2 text-center text-xs shadow-xl backdrop-blur-md">
              <span className="font-display text-base font-bold text-amber-300 uppercase">
                Defesa · Onda {engine.waveNumber}
              </span>
              <span className="font-mono-num text-white/80">
                Próximo ataque: {Math.ceil(engine.waveTimer)}s
              </span>
            </div>
          )}

          {/* Center City Strategic Bonus + Active Production Queue */}
          <div className="flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-0.5 border border-white/15 bg-[#161916]/84 px-3 py-0.5 text-center text-[11px] font-mono-num text-white/85">
            {centerPoint && (
              <span
                className={
                  centerPoint.owner === 'player'
                    ? 'text-[#60a5fa]'
                    : centerPoint.owner === 'enemy'
                    ? 'text-[#f87171]'
                    : 'text-[#d9a441]'
                }
              >
                {centerPoint.owner === 'player'
                  ? 'Centro B Aliado +30% Sup'
                  : centerPoint.owner === 'enemy'
                  ? 'Centro B Inimigo +30% Sup'
                  : 'Centro B Neutro +30%'}
              </span>
            )}
            <span className="text-white/25">|</span>
            <span>
              {engine.rebelDiplomacy.relation === 'allied'
                ? 'Rebeldes Aliados'
                : engine.rebelDiplomacy.relation === 'truce'
                ? 'Trégua Rebelde'
                : 'Rebeldes Hostis'}
            </span>
            {playerFobs.length > 0 && (
              <>
                <span className="text-white/25">|</span>
                <span
                  className={
                    playerFobs.some((f) => f.fobSupply?.supplyCut) ? 'text-[#e07b72]' : 'text-[#cbd5b0]'
                  }
                >
                  {playerFobs.some((f) => f.fobSupply?.supplyCut)
                    ? `FOB ISOLADA · Mun ${Math.round(Math.min(...playerFobs.map((f) => f.fobSupply?.fobAmmo ?? 0)))}% · Comb ${Math.round(
                        Math.min(...playerFobs.map((f) => f.fobSupply?.fobFuel ?? 0))
                      )}`
                    : `FOB Mun ${Math.round(
                        playerFobs.reduce((sum, f) => sum + (f.fobSupply?.fobAmmo ?? 0), 0) / playerFobs.length
                      )}% · Comb ${Math.round(
                        playerFobs.reduce((sum, f) => sum + (f.fobSupply?.fobFuel ?? 0), 0) / playerFobs.length
                      )}`}
                </span>
              </>
            )}
          </div>

          {(dryTurrets.length > 0 ||
            lowTurrets.length > 0 ||
            floodedTrenches.length + floodedPrefab.length > 0 ||
            convoysUnderAttack.length > 0 ||
            convoysHeld.length > 0 ||
            tornWire.length > 0 ||
            shelledSquads.length > 0 ||
            isolatedFobs.length > 0) && (
            <div className="flex max-w-full flex-wrap items-center justify-center gap-1.5 [&>button]:max-w-full [&>button]:whitespace-normal [&>button]:break-words [&>button]:text-center">
              {dryTurrets.length > 0 && (
                <button
                  onClick={() => onJumpCamera(dryTurrets[0].x, dryTurrets[0].y)}
                  title="Posto defensivo sem munição não atira e fica vulnerável. Clique para ir até ele."
                  className="bg-red-950/88 border border-red-400/60 px-2.5 py-0.5 text-[11px] font-mono-num font-bold text-red-100 cursor-pointer hover:border-red-300"
                >
                  {dryTurrets[0].name.toUpperCase()} SEM MUNIÇÃO{dryTurrets.length > 1 ? ` ×${dryTurrets.length}` : ''}
                </button>
              )}
              {lowTurrets.length > 0 && (
                <button
                  onClick={() => onJumpCamera(lowTurrets[0].x, lowTurrets[0].y)}
                  title="Munição do posto acabando. Clique para ir até ele."
                  className="bg-amber-950/88 border border-amber-400/50 px-2.5 py-0.5 text-[11px] font-mono-num text-amber-100 cursor-pointer hover:border-amber-300"
                >
                  {lowTurrets[0].name.toUpperCase()} MUN BAIXA{lowTurrets.length > 1 ? ` ×${lowTurrets.length}` : ''}
                </button>
              )}
              {floodedTrenches.length + floodedPrefab.length > 0 && (
                <button
                  onClick={() => {
                    const seg = floodedTrenches[0];
                    if (seg) onJumpCamera((seg.x1 + seg.x2) / 2, (seg.y1 + seg.y2) / 2);
                    else if (floodedPrefab[0]) onJumpCamera(floodedPrefab[0].x, floodedPrefab[0].y);
                  }}
                  title="Trincheira alagada: moral e cobertura caem. Engenheiros drenam. Clique para ir até ela."
                  className="bg-sky-950/88 border border-sky-400/50 px-2.5 py-0.5 text-[11px] font-mono-num text-sky-100 cursor-pointer hover:border-sky-300"
                >
                  TRINCHEIRA ALAGADA
                  {floodedTrenches.length + floodedPrefab.length > 1
                    ? ` ×${floodedTrenches.length + floodedPrefab.length}`
                    : ''}
                </button>
              )}
              {convoysUnderAttack.length > 0 && (
                <button
                  onClick={() => onJumpCamera(convoysUnderAttack[0].x, convoysUnderAttack[0].y)}
                  title="Comboio levando fogo com carga a bordo. Clique para ir até ele e mandar escolta."
                  className="bg-red-950/90 border border-red-300/70 px-2.5 py-0.5 text-[11px] font-mono-num font-bold text-red-100 cursor-pointer hover:border-red-200 animate-pulse"
                >
                  {convoysUnderAttack[0].label} · CARGA {convoysUnderAttack[0].cargo}
                  {convoysUnderAttack.length > 1 ? ` ×${convoysUnderAttack.length}` : ''}
                </button>
              )}
              {convoysHeld.length > 0 && convoysUnderAttack.length === 0 && (
                <button
                  onClick={() => onJumpCamera(convoysHeld[0].x, convoysHeld[0].y)}
                  title="Força inimiga na estrada maior que a escolta: o motorista parou. Limpe a rota (X vermelho) ou reforce a escolta junto ao comboio."
                  className="bg-amber-950/90 border border-amber-300/60 px-2.5 py-0.5 text-[11px] font-mono-num font-bold text-amber-100 cursor-pointer hover:border-amber-200"
                >
                  {convoysHeld[0].label}
                  {convoysHeld.length > 1 ? ` ×${convoysHeld.length}` : ''}
                </button>
              )}
              {tornWire.length > 0 && (
                <button
                  onClick={() => onJumpCamera((tornWire[0].x1 + tornWire[0].x2) / 2, (tornWire[0].y1 + tornWire[0].y2) / 2)}
                  title="Arame farpado rasgado pelo bombardeio: a linha está aberta nesse trecho. Engenheiros reparam estendendo de novo. Clique para ir até ele."
                  className="bg-amber-950/88 border border-amber-400/50 px-2.5 py-0.5 text-[11px] font-mono-num text-amber-100 cursor-pointer hover:border-amber-300"
                >
                  ARAME ROMPIDO{tornWire.length > 1 ? ` ×${tornWire.length}` : ''}
                </button>
              )}
              {shelledSquads.length > 0 && (
                <button
                  onClick={() => onJumpCamera(shelledSquads[0].x, shelledSquads[0].y)}
                  title="Tropa exposta sob artilharia/morteiro: moral e nervo caindo. Trincheira profunda ou cratera protege. Clique para ir até ela."
                  className="bg-red-950/90 border border-red-300/70 px-2.5 py-0.5 text-[11px] font-mono-num font-bold text-red-100 cursor-pointer hover:border-red-200 animate-pulse"
                >
                  SOB BOMBARDEIO · {shelledSquads[0].name.toUpperCase()}
                  {shelledSquads.length > 1 ? ` ×${shelledSquads.length}` : ''}
                </button>
              )}
              {isolatedFobs.length > 0 && (
                <button
                  onClick={() => onJumpCamera(isolatedFobs[0].x, isolatedFobs[0].y)}
                  title="FOB sem linha de suprimento: estoque de munição e combustível drenando. Reabra a rota do comboio (linha tracejada) antes de secar."
                  className="bg-red-950/88 border border-red-400/60 px-2.5 py-0.5 text-[11px] font-mono-num font-bold text-red-100 cursor-pointer hover:border-red-300"
                >
                  FOB ISOLADA · MUN {Math.round(isolatedFobs[0].fobSupply?.fobAmmo ?? 0)}% · COMB{' '}
                  {Math.round(isolatedFobs[0].fobSupply?.fobFuel ?? 0)}
                  {isolatedFobs.length > 1 ? ` ×${isolatedFobs.length}` : ''}
                </button>
              )}
            </div>
          )}

          {(activeBuilds.length > 0 || queuedItems.length > 0) && (
            <div className="flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-0.5 border border-white/15 bg-[#161916]/88 px-3 py-1 text-center text-[11px] font-mono-num [&>span]:break-words">
              {activeBuilds.map((b) => (
                <span key={b.id} className="text-sky-300">
                  Obra {b.name} · {Math.floor(b.progress)}%
                </span>
              ))}
              {queuedItems.slice(0, 3).map((q, idx) => (
                <span key={`${q.item.key}-${idx}`} className={q.isHead ? 'text-amber-300' : 'text-white/65'}>
                  {q.item.label} {q.isHead ? `· ${Math.ceil(q.item.remaining)}s` : '(Fila)'}
                </span>
              ))}
              {queuedItems.length > 3 && (
                <span className="text-white/55">+{queuedItems.length - 3} na fila</span>
              )}
            </div>
          )}

          {engine.paused && (
            <div className="mt-1 bg-[#121512]/92 border border-white/30 px-5 py-1.5 text-center shadow-2xl">
              <div className="font-display text-lg font-bold tracking-[0.22em] text-white uppercase">
                PAUSADO
              </div>
              <div className="text-[10px] font-mono-num text-white/70">ESPAÇO para continuar</div>
            </div>
          )}
        </div>

        {/* TOP-RIGHT: Resources Bar + Diamond Minimap + 4-Tab 3-Column Build/Unit Grid */}
        <div className="pointer-events-auto flex w-[min(306px,calc(100vw-20px))] shrink-0 flex-col items-end gap-1.5 min-[1400px]:w-auto">
          {/* Resource Summary Header */}
          <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 border border-white/15 bg-[#161916]/88 px-3 py-1.5 text-xs shadow-xl backdrop-blur-md min-[1400px]:w-auto min-[1400px]:flex-nowrap">
            <div>
              <div className="flex flex-wrap items-baseline gap-x-1 font-mono-num">
                <span className="text-base font-bold text-white leading-none">{Math.floor(econ.supply)}</span>
                <span className="text-[10px] text-white/45">/{econ.maxSupply}</span>
                <span className="text-[10px] text-[#a3e635]">+{econ.supplyIncomePerMin}/MIN</span>
              </div>
              <div className="text-[9px] text-white/55 uppercase tracking-wider">Supply</div>
            </div>

            <div className="min-w-0 min-[1400px]:border-l min-[1400px]:border-white/15 min-[1400px]:pl-2.5">
              <div className="flex flex-wrap items-baseline gap-x-1 font-mono-num">
                <span className="text-base font-bold text-[#fbbf24] leading-none">{Math.floor(econ.food)}</span>
                {econ.foodUpkeepPerMin > 0 && (
                  <span className="text-[10px] text-amber-300/80" title="Consumo de alimento da tropa">
                    -{econ.foodUpkeepPerMin.toFixed(1)}/MIN
                  </span>
                )}
              </div>
              <div className="text-[9px] text-white/55 uppercase tracking-wider">Alimento</div>
            </div>

            <div className="min-w-0 min-[1400px]:border-l min-[1400px]:border-white/15 min-[1400px]:pl-2.5">
              <div className="flex flex-wrap items-baseline gap-x-1 font-mono-num">
                <span className="text-base font-bold text-[#38bdf8] leading-none">{Math.floor(econ.fuel)}</span>
                <span className="text-[10px] text-sky-300/75">+{econ.fuelIncomePerMin}</span>
              </div>
              <div className="text-[9px] text-white/55 uppercase tracking-wider">Comb.</div>
            </div>

            <div className="min-w-0 min-[1400px]:border-l min-[1400px]:border-white/15 min-[1400px]:pl-2.5">
              <div className="font-mono-num text-base font-bold text-white leading-none">
                {squadUsage.total}/{squadUsage.cap}
              </div>
              <div className="text-[9px] text-white/55 uppercase tracking-wider">Pelotões</div>
            </div>

            <div className="min-w-0 min-[1400px]:border-l min-[1400px]:border-white/15 min-[1400px]:pl-2.5">
              <div
                className={`font-mono-num text-base font-bold leading-none ${
                  personnel.total >= personnel.capacity ? 'text-red-300' : 'text-white'
                }`}
                title={`Efetivo: ${personnel.field} em campo + ${personnel.crew} tripulantes + ${personnel.queued} em treino/fila = ${personnel.total}/${personnel.capacity} (60 por Quartel, máx. ${personnel.maxBarracks} quartéis; ${personnel.barracksOperational} operacional(is))`}
              >
                {personnel.total}
                <span className="text-[10px] text-white/45">/{personnel.capacity}</span>
              </div>
              <div className="text-[9px] text-white/55 uppercase tracking-wider">Homens</div>
            </div>

            <button
              onClick={() => setPanelCollapsed((c) => !c)}
              title={panelCollapsed ? 'Expandir painel lateral' : 'Recolher painel lateral'}
              className="ml-auto shrink-0 cursor-pointer border border-white/15 p-1 text-white/80 hover:border-white/45 min-[1400px]:ml-1"
            >
              {panelCollapsed ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          </div>

          {!panelCollapsed && (
            <>
              {/* Diamond Minimap */}
              <div className="w-full min-[1400px]:w-[306px]">
                <Minimap
                  engine={engine}
                  cam={cam}
                  viewportW={viewportW}
                  viewportH={viewportH}
                  onJumpCamera={onJumpCamera}
                />
              </div>

              {/* Compact Diplomacy + Stress Test Strip */}
              <div className="w-full min-[1400px]:w-[306px] flex items-center gap-1.5">
                <button
                  onClick={() => {
                    engine.negotiateRebels();
                    onTickRefresh();
                  }}
                  className={`min-w-0 flex-1 py-1 px-2 border text-[10px] leading-tight font-display font-semibold uppercase tracking-wider flex items-center justify-center gap-1 cursor-pointer ${
                    engine.rebelDiplomacy.relation === 'allied'
                      ? 'bg-emerald-900/70 border-emerald-400 text-emerald-100'
                      : engine.rebelDiplomacy.relation === 'truce'
                      ? 'bg-sky-900/70 border-sky-400 text-sky-100'
                      : 'bg-[#161916]/88 border-white/15 text-white/85 hover:border-[#84cc16]'
                  }`}
                >
                  <Handshake className="w-3 h-3" />
                  <span>
                    {engine.rebelDiplomacy.relation === 'allied'
                      ? 'Rebeldes Aliados'
                      : engine.rebelDiplomacy.relation === 'truce'
                      ? 'Trégua Ativa'
                      : 'Negociar Rebeldes'}
                  </span>
                </button>

                <button
                  onClick={() => {
                    engine.spawnStressSquads(10);
                    onTickRefresh();
                  }}
                  title="Adicionar +100 soldados ativos para teste de FPS"
                  className="py-1 px-2 bg-[#161916]/88 border border-white/15 hover:border-[#84cc16] text-[10px] font-display font-semibold uppercase tracking-wider text-white/80 flex items-center gap-1 cursor-pointer"
                >
                  <Activity className="w-3 h-3 text-[#a3e635]" />
                  <span>+100</span>
                </button>
              </div>

              {/* 4-Tab Icon Strip */}
              <div className="w-full min-[1400px]:w-[306px] grid grid-cols-4 gap-1">
                <button
                  onClick={() => setTab('obras')}
                  title="Obras & Logística"
                  className={`py-1.5 border flex items-center justify-center cursor-pointer transition-colors ${
                    tab === 'obras'
                      ? 'bg-white/20 border-white/60 text-white'
                      : 'bg-[#161916]/82 border-white/15 text-white/55 hover:text-white'
                  }`}
                >
                  <Building2 className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setTab('defesas')}
                  title="Defesas & Suprimentos"
                  className={`py-1.5 border flex items-center justify-center cursor-pointer transition-colors ${
                    tab === 'defesas'
                      ? 'bg-white/20 border-white/60 text-white'
                      : 'bg-[#161916]/82 border-white/15 text-white/55 hover:text-white'
                  }`}
                >
                  <Shield className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setTab('infantaria')}
                  title="Infantaria"
                  className={`py-1.5 border flex items-center justify-center cursor-pointer transition-colors ${
                    tab === 'infantaria'
                      ? 'bg-white/20 border-white/60 text-white'
                      : 'bg-[#161916]/82 border-white/15 text-white/55 hover:text-white'
                  }`}
                >
                  <Users className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setTab('blindados')}
                  title="Blindados & Apoio Aéreo"
                  className={`py-1.5 border flex items-center justify-center cursor-pointer transition-colors ${
                    tab === 'blindados'
                      ? 'bg-white/20 border-white/60 text-white'
                      : 'bg-[#161916]/82 border-white/15 text-white/55 hover:text-white'
                  }`}
                >
                  <Truck className="w-4 h-4" />
                </button>
              </div>

              {/* Tab Header Title */}
              <div className="w-full min-[1400px]:w-[306px] break-words text-right text-[10px] font-display font-bold uppercase leading-tight tracking-widest text-white/75">
                {tab === 'obras'
                  ? 'Instalações & Logística'
                  : tab === 'defesas'
                  ? 'Defesas & Emergência'
                  : tab === 'infantaria'
                  ? 'Infantaria'
                  : 'Blindados & Apoio Aéreo'}
              </div>

              {/* 3-Column Tactical Card Grid */}
              <div className="w-full min-[1400px]:w-[306px] grid max-h-[320px] grid-cols-3 gap-1 overflow-y-auto">
                {tab === 'obras' && obrasList.map(renderBuildingTile)}

                {tab === 'defesas' && (
                  <>
                    {defesasList.map(renderBuildingTile)}
                    <button
                      onClick={onToggleTrenchDraw}
                      title="Arraste com o botão esquerdo no mapa para traçar uma linha de trincheira e conectar a ninhos MG/AA"
                      className={`relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border text-left transition-colors cursor-pointer ${
                        trenchDrawMode
                          ? 'bg-[#2a3826]/95 border-[#84cc16] text-white'
                          : 'bg-[#171a16]/88 border-white/15 hover:border-white/50 text-[#eef2ec]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num leading-none">
                        <span className="font-semibold text-[#f3f4f6]">45-95</span>
                        <span className="text-[10px] text-white/50">Arraste</span>
                      </div>
                      <div className="flex items-center justify-center my-auto text-white/90">
                        <TacticalCardSilhouette id="draw_trench" className="w-12 h-8" />
                      </div>
                      <div className="text-[9.5px] font-display font-semibold uppercase tracking-wide leading-[1.05] text-center whitespace-normal break-words">
                        {trenchDrawMode ? 'Traçando...' : 'Traçar Vala'}
                      </div>
                    </button>
                    <button
                      onClick={onToggleWireDraw}
                      title="Arraste no mapa para estender arame farpado — ideal à frente da trincheira: atacante enrosca lento e exposto. Engenheiros constroem e cortam (botão direito no arame)."
                      className={`relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border text-left transition-colors cursor-pointer ${
                        wireDrawMode
                          ? 'bg-[#2a3826]/95 border-[#84cc16] text-white'
                          : 'bg-[#171a16]/88 border-white/15 hover:border-white/50 text-[#eef2ec]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num leading-none">
                        <span className="font-semibold text-[#f3f4f6]">22-54</span>
                        <span className="text-[10px] text-white/50">Arraste</span>
                      </div>
                      <div className="flex items-center justify-center my-auto text-white/90">
                        <svg viewBox="0 0 48 32" className="w-12 h-8" fill="none" stroke="currentColor" strokeWidth="1.6">
                          <circle cx="10" cy="16" r="6" />
                          <circle cx="24" cy="16" r="6" />
                          <circle cx="38" cy="16" r="6" />
                          <path d="M4 26 L44 6 M4 6 L44 26" strokeWidth="1" opacity="0.6" />
                        </svg>
                      </div>
                      <div className="text-[9.5px] font-display font-semibold uppercase tracking-wide leading-[1.05] text-center whitespace-normal break-words">
                        {wireDrawMode ? 'Estendendo...' : 'Arame Farpado'}
                      </div>
                    </button>
                    <button
                      onClick={() => {
                        engine.callNationSupplyDrop('player');
                        onTickRefresh();
                      }}
                      title="Requisitar carga nacional de emergência (60 Alimento → +120 Supply, recarga 90s, máx. 3)"
                      className="relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border bg-[#171a16]/88 border-white/15 hover:border-amber-400 text-[#eef2ec] cursor-pointer"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num">
                        <span className="text-[#fbbf24] font-semibold">60a</span>
                        <span className="text-[10px] text-white/60">
                          {econ.nationDropsUsed}/{econ.nationDropMax}
                        </span>
                      </div>
                      <div className="flex items-center justify-center my-auto text-amber-300">
                        <TacticalCardSilhouette id="nation_drop" className="w-12 h-8" />
                      </div>
                      <div className="text-[9.5px] font-display font-semibold uppercase leading-[1.05] text-center whitespace-normal break-words">
                        {econ.nationDropCooldown > 0
                          ? `${Math.ceil(econ.nationDropCooldown)}s`
                          : 'Carga Nação'}
                      </div>
                    </button>
                  </>
                )}

                {tab === 'infantaria' &&
                  (Object.keys(SQUAD_TEMPLATES) as SquadKind[]).filter((sk) => sk !== 'fpv_rebel').map((sk) => {
                    const fpvFaction = engine.config.playerFaction;
                    const tpl = getSquadTemplateForFaction(sk, fpvFaction);
                    const fpvMeta = sk === 'fpv_squad' ? FPV_SQUAD_SPECS[fpvFaction] : null;
                    const hasQuartel = hasCompleted('quartel');
                    const atSquadCap = squadUsage.total >= squadUsage.cap;
                    const atPersonnelCap = personnel.total + tpl.roles.length > personnel.capacity;
                    const atCap = atSquadCap || atPersonnelCap;
                    const cantAfford = econ.supply < tpl.costSupply || econ.food < tpl.costFood;
                    return (
                      <button
                        key={sk}
                        onClick={() => {
                          engine.queueSquad('player', sk);
                          onTickRefresh();
                        }}
                        title={`${tpl.name} (${tpl.costSupply} Sup / ${tpl.costFood} Alim · ${tpl.buildTime}s · ${tpl.roles.length} homens do Quartel ${personnel.total}/${personnel.capacity}) — ${tpl.shortDesc}`}
                        className={`relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border text-left transition-colors cursor-pointer ${
                          !hasQuartel || atCap
                            ? 'bg-[#121512]/85 border-white/10 text-white/40'
                            : cantAfford
                            ? 'bg-[#171915]/88 border-amber-500/35 text-amber-100/80'
                            : 'bg-[#171a16]/88 border-white/15 text-[#eef2ec] hover:border-white/50 hover:bg-[#20261f]/95'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num leading-none">
                          <span className={econ.supply < tpl.costSupply ? 'text-red-400 font-semibold' : 'font-semibold'}>
                            {tpl.costSupply}
                          </span>
                          <span className="text-[10px] text-amber-300/80">{tpl.costFood}a·{tpl.buildTime}s</span>
                        </div>
                        <div className="flex items-center justify-center my-auto text-white/85 relative">
                          <TacticalCardSilhouette id={sk} className="w-12 h-8" />
                          {fpvMeta && (
                            <span
                              className="absolute right-0.5 bottom-0 w-2 h-2 border border-black/60"
                              style={{ backgroundColor: fpvMeta.droneAccent }}
                            />
                          )}
                        </div>
                        <div className="text-[9.5px] font-display font-semibold uppercase tracking-wide leading-[1.05] text-center whitespace-normal break-words">
                          {!hasQuartel
                            ? 'Req: Quartel'
                            : atPersonnelCap
                            ? `Efetivo ${personnel.total}/${personnel.capacity}`
                            : atSquadCap
                            ? `Teto ${squadUsage.cap}/${squadUsage.cap}`
                            : fpvMeta
                            ? fpvMeta.shortName
                            : tpl.name.replace('Pelotão de ', '').replace('Esquadrão ', '').replace('Bateria de ', '')}
                        </div>
                      </button>
                    );
                  })}

                {tab === 'blindados' && (
                  <>
                    {fac.vehicles.map((v) => {
                      const hasOficina = hasCompleted('oficina');
                      const crewNeeded = vehicleCrewSize(v);
                      const noCrew = personnel.barracksOperational === 0 || personnel.total + crewNeeded > personnel.capacity;
                      const cantAfford = econ.supply < v.costSupply || econ.fuel < v.costFuel;
                      return (
                        <button
                          key={v.id}
                          onClick={() => {
                            engine.queueVehicle('player', v.id);
                            onTickRefresh();
                          }}
                          title={`${v.name} — ${v.roleLabel} · Tripulação: ${crewNeeded} homens do Quartel (efetivo ${personnel.total}/${personnel.capacity}); sem tripulação não sai da Oficina`}
                          className={`relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border text-left transition-colors cursor-pointer ${
                            !hasOficina
                              ? 'bg-[#121512]/85 border-white/10 text-white/40'
                              : cantAfford
                              ? 'bg-[#171915]/88 border-amber-500/35 text-amber-100/80'
                              : 'bg-[#171a16]/88 border-white/15 text-[#eef2ec] hover:border-white/50 hover:bg-[#20261f]/95'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num leading-none">
                            <span className="font-semibold">{v.costSupply}</span>
                            <span className={`text-[10px] ${noCrew ? 'font-bold text-red-300' : 'text-white/60'}`} title="Tripulantes do Quartel">
                              {crewNeeded} trip.
                            </span>
                            <span className="text-[10px] text-sky-300">{v.costFuel}c</span>
                          </div>
                          <div className="flex items-center justify-center my-auto text-white/85">
                            <TacticalCardSilhouette id={v.id} className="w-12 h-8" />
                          </div>
                          <div className="text-[9.5px] font-display font-semibold uppercase tracking-wide leading-[1.05] text-center whitespace-normal break-words">
                            {!hasOficina ? 'Req: Oficina' : noCrew ? 'Sem tripulação' : v.name}
                          </div>
                        </button>
                      );
                    })}

                    {fac.aircraft.map((a) => {
                      const hasAir = hasCompleted('heliponto') || hasCompleted('pista');
                      const cd = engine.airCooldowns.player[a.id] ?? 0;
                      const active = activeAirId === a.id;
                      return (
                        <button
                          key={a.id}
                          onClick={() => onSelectAir(active ? null : a.id)}
                          title={`${a.name} — ${a.description}`}
                          className={`relative min-h-[92px] min-w-0 flex flex-col justify-between gap-0.5 p-1.5 border text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-sky-900/75 border-sky-400 text-white'
                              : !hasAir || cd > 0
                              ? 'bg-[#121512]/85 border-white/10 text-white/40'
                              : 'bg-[#171d20]/88 border-sky-400/25 text-amber-200 hover:border-sky-400'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] font-mono-num leading-none">
                            <span className="font-semibold text-amber-300">{a.costSupply}</span>
                            <span className="text-[10px] text-sky-300">{a.costFuel}c</span>
                          </div>
                          <div className="flex items-center justify-center my-auto text-amber-200/85">
                            <TacticalCardSilhouette id={a.id} className="w-12 h-8" />
                          </div>
                          <div className="text-[9.5px] font-display font-semibold uppercase tracking-wide leading-[1.05] text-center whitespace-normal break-words">
                            {!hasAir ? 'Req: Helip.' : cd > 0 ? `${Math.ceil(cd)}s` : a.name}
                          </div>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {renderInspectSheet()}

      {/* BOTTOM ROW: Left Selected Status Bar + Center Notifications/Placement Hint */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        {/* Bottom-Left: Squad Roster Sheet + Selected Unit / Squad Bar */}
        <div className="pointer-events-auto flex min-w-0 max-w-full flex-col items-start gap-1.5">
          {selectedSquads.length === 1 && showRoster && (
            <div className="w-[430px] max-w-[calc(100vw-20px)] border border-white/15 bg-[#161916]/92 p-2 shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between border-b border-white/10 pb-1 mb-1.5 text-[10px] font-display uppercase tracking-wider">
                <span className="min-w-0 break-words text-[#e7dec0] font-bold">
                  Ficha do Pelotão · {selectedSquads[0].name}
                </span>
                <button
                  onClick={() => setShowRoster(false)}
                  className="text-white/50 hover:text-white cursor-pointer"
                >
                  Ocultar
                </button>
              </div>
              <div className="max-h-[138px] overflow-y-auto divide-y divide-white/5 text-[10.5px] font-mono-num">
                {selectedSquads[0].soldiers.map((sol) => {
                  const statusText =
                    sol.state === 'dead'
                      ? 'Baixa'
                      : sol.state === 'downed'
                      ? 'Ferido grave'
                      : ACTION_LABELS[sol.action];
                  const rankColor =
                    sol.rank === 'veterano'
                      ? 'text-[#e3c26b]'
                      : sol.rank === 'experiente'
                      ? 'text-[#b7c79a]'
                      : 'text-white/60';
                  return (
                    <button
                      key={sol.id}
                      onClick={() => {
                        engine.inspected = { kind: 'soldier', id: sol.id, squadId: selectedSquads[0].id };
                        onTickRefresh();
                      }}
                      title={`${sol.bio.fullName}, ${sol.bio.age} anos, de ${sol.bio.hometown} — clique para a ficha completa`}
                      className={`w-full py-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-left cursor-pointer hover:bg-white/5 ${
                        sol.state === 'dead' ? 'opacity-40 line-through' : ''
                      }`}
                    >
                      <span className="min-w-0 flex-1 basis-20 break-words leading-tight text-white/90">{sol.name}</span>
                      <span className="min-w-0 flex-1 basis-20 break-words leading-tight text-white/65">{ROLE_STATS[sol.role].label}</span>
                      <span className={`min-w-0 flex-1 basis-14 break-words leading-tight ${rankColor}`}>{VETERANCY_RANK_LABELS[sol.rank]}</span>
                      <span className="min-w-0 flex-1 basis-20 break-words leading-tight text-white/55">{SOLDIER_TRAIT_LABELS[sol.trait]}</span>
                      <span
                        className={`w-9 text-right ${
                          sol.moral < 35 ? 'text-[#e07b72]' : 'text-[#a8c47a]'
                        }`}
                      >
                        {Math.round(sol.moral)}%
                      </span>
                      <span className="min-w-0 flex-1 basis-16 break-words text-right leading-tight text-white/75">{statusText}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedSquads.length > 0 ? (
            <div className="flex max-w-[calc(100vw-20px)] flex-wrap items-center gap-x-3 gap-y-1.5 border border-white/15 bg-[#161916]/88 px-3 py-1.5 text-xs backdrop-blur-md">
              <div className="flex items-center gap-2 font-mono-num">
                <Users className="w-3.5 h-3.5 text-white/75" />
                <span className="text-white/60 uppercase text-[10px]">Homens</span>
                <span className="font-bold text-white">
                  {selectedSquads.reduce((sum, s) => sum + s.soldiers.filter((x) => x.state === 'alive').length, 0)}
                </span>
              </div>

              {selectedSquads.length === 1 && (
                <div className="border-l border-white/15 pl-3 flex items-center gap-2 font-mono-num">
                  <span className="text-white/60 uppercase text-[10px]">Moral</span>
                  <span className="font-bold text-[#a3e635]">{Math.round(selectedSquads[0].moral)}%</span>
                  <span className="text-white/40">·</span>
                  <span className="text-white/60 uppercase text-[10px]">Mun</span>
                  <span className={`font-bold ${selectedSquads[0].ammo < 20 ? 'text-red-400' : 'text-amber-200'}`}>
                    {Math.round(selectedSquads[0].ammo)}%
                  </span>
                  {selectedSquads[0].ammo <= 0.5 ? (
                    <span className="font-bold text-red-300 uppercase">Sem munição — não atira · Galpão/Quartel/Fábrica/FOB</span>
                  ) : selectedSquads[0].ammo < 20 ? (
                    <span className="font-bold text-amber-300 uppercase">Munição baixa</span>
                  ) : null}
                  {selectedSquads[0].veterancy > 0 && (
                    <span className="text-amber-300">{'★'.repeat(selectedSquads[0].veterancy)}</span>
                  )}
                  {!showRoster && (
                    <button
                      onClick={() => setShowRoster(true)}
                      className="ml-1 px-1.5 py-0.5 border border-white/20 text-[9.5px] uppercase text-white/80 hover:text-white cursor-pointer"
                    >
                      Ficha
                    </button>
                  )}
                </div>
              )}

              <div className="border-l border-white/15 pl-3 flex flex-wrap items-center gap-1">
                {(['agressiva', 'defensiva', 'furtiva'] as Stance[]).map((st) => (
                  <button
                    key={st}
                    onClick={() => {
                      engine.setSelectedStance(st);
                      onTickRefresh();
                    }}
                    className={`px-2 py-0.5 border text-[10px] uppercase font-display tracking-wider cursor-pointer ${
                      selectedSquads[0].stance === st
                        ? 'bg-[#2a3826] border-[#84cc16] text-white'
                        : 'bg-black/30 border-white/15 text-white/70 hover:text-white'
                    }`}
                  >
                    {st}
                  </button>
                ))}

                <button
                  onClick={onToggleAttackMove}
                  className={`px-2 py-0.5 border text-[10px] uppercase font-display tracking-wider flex items-center gap-1 cursor-pointer ${
                    attackMoveArmed
                      ? 'bg-red-900/75 border-red-400 text-white'
                      : 'bg-black/30 border-white/15 text-white/85 hover:border-red-400'
                  }`}
                >
                  <Crosshair className="w-3 h-3" />
                  <span>Atacar [Q]</span>
                </button>

                <button
                  onClick={() => {
                    engine.triggerSelectedSmoke();
                    onTickRefresh();
                  }}
                  className="px-2 py-0.5 border border-white/15 bg-black/30 text-[10px] uppercase font-display tracking-wider text-white/85 hover:border-sky-400 cursor-pointer"
                >
                  Fumaça
                </button>

                {selectedSquads.some((s) => s.garrisonId !== null) && (
                  <button
                    onClick={() => {
                      engine.triggerSelectedUngarrisonOrDisembark();
                      onTickRefresh();
                    }}
                    className="px-2 py-0.5 border border-sky-400 bg-sky-900/60 text-[10px] uppercase font-display tracking-wider text-white cursor-pointer"
                  >
                    Sair Prédio
                  </button>
                )}

                {selectedSquads.some((s) => s.kind === 'engenharia') && (
                  <button
                    onClick={() => {
                      engine.triggerEngineerDigTrench();
                      onTickRefresh();
                    }}
                    className="px-2 py-0.5 border border-amber-400/50 bg-black/30 text-[10px] uppercase font-display tracking-wider text-amber-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Shovel className="w-3 h-3" />
                    <span>Trincheira (45)</span>
                  </button>
                )}
                {selectedSquads.some((s) => s.kind === 'engenharia') && (
                  <button
                    onClick={() => {
                      engine.triggerEngineerWireFront();
                      onTickRefresh();
                    }}
                    title="Estender arame farpado à frente da trincheira pronta mais perto da Engenharia"
                    className="px-2 py-0.5 border border-zinc-300/50 bg-black/30 text-[10px] uppercase font-display tracking-wider text-zinc-200 flex items-center gap-1 cursor-pointer"
                  >
                    <span>Arame à frente</span>
                  </button>
                )}
              </div>
            </div>
          ) : selectedVehicles.length > 0 ? (
            <div className="flex max-w-[calc(100vw-20px)] flex-wrap items-center gap-x-3 gap-y-1.5 border border-white/15 bg-[#161916]/88 px-3 py-1.5 text-xs backdrop-blur-md [&>span]:min-w-0 [&>span]:break-words">
              <span className="font-display font-bold uppercase text-white">
                {selectedVehicles.length === 1 ? selectedVehicles[0].spec.name : `${selectedVehicles.length} Blindados`}
              </span>
              {selectedVehicles.length === 1 && (
                <span className="font-mono-num text-[11px] text-white/75">
                  HP {Math.round(selectedVehicles[0].hp)}/{selectedVehicles[0].spec.maxHp} · Comb{' '}
                  <span className={selectedVehicles[0].fuel < 20 ? 'font-bold text-red-400' : ''}>
                    {Math.round(selectedVehicles[0].fuel)}%
                  </span>
                  {selectedVehicles[0].fuel <= 0 ? (
                    <span className="font-bold text-red-300 uppercase"> · Sem combustível — marcha lenta · HQ/Oficina/Galpão</span>
                  ) : selectedVehicles[0].fuel < 20 ? (
                    <span className="font-bold text-amber-300 uppercase"> · Combustível baixo</span>
                  ) : null}
                </span>
              )}
              <button
                onClick={onToggleAttackMove}
                className={`px-2 py-0.5 border text-[10px] uppercase font-display tracking-wider cursor-pointer ${
                  attackMoveArmed ? 'bg-red-900/75 border-red-400 text-white' : 'bg-black/30 border-white/15 text-white/85'
                }`}
              >
                Atacar [Q]
              </button>
              {selectedVehicles.some((v) => v.passengerSquadIds.length > 0) && (
                <button
                  onClick={() => {
                    engine.triggerSelectedUngarrisonOrDisembark();
                    onTickRefresh();
                  }}
                  className="px-2 py-0.5 border border-sky-400 bg-sky-900/60 text-[10px] uppercase font-display tracking-wider text-white flex items-center gap-1 cursor-pointer"
                >
                  <ArrowUpRight className="w-3 h-3" />
                  <span>Desembarcar</span>
                </button>
              )}
            </div>
          ) : selectedBuildings.length > 0 ? (
            <div className="flex max-w-[calc(100vw-20px)] flex-wrap items-center gap-x-3 gap-y-1.5 border border-white/15 bg-[#161916]/88 px-3 py-1.5 text-xs backdrop-blur-md [&>span]:min-w-0 [&>span]:break-words">
              <span className="font-display font-bold uppercase text-white">{selectedBuildings[0].name}</span>
              <span className="font-mono-num text-[11px] text-white/75">
                HP {Math.round(selectedBuildings[0].hp)}/{selectedBuildings[0].maxHp}
              </span>
              {(selectedBuildings[0].kind === 'posto_mg' || selectedBuildings[0].kind === 'bunker_aa') &&
                (selectedBuildings[0].turretMaxAmmo ?? 0) > 0 && (
                  <span
                    className={`font-mono-num text-[11px] ${
                      (selectedBuildings[0].turretAmmo ?? 0) < 1
                        ? 'font-bold text-red-300'
                        : (selectedBuildings[0].turretAmmo ?? 0) <= (selectedBuildings[0].turretMaxAmmo ?? 1) * 0.25
                        ? 'font-bold text-amber-300'
                        : 'text-[#d4c486]'
                    }`}
                  >
                    Munição {Math.floor(selectedBuildings[0].turretAmmo ?? 0)}/{selectedBuildings[0].turretMaxAmmo}{' '}
                    {BUILDING_SPECS[selectedBuildings[0].kind].turretAmmoLabel}
                    {(selectedBuildings[0].turretAmmo ?? 0) < 1
                      ? ' · SEM MUNIÇÃO — não atira, vulnerável · FOB/comboio/infantaria ao lado'
                      : selectedBuildings[0].turretResupplySource
                      ? ` · reabastecendo: ${selectedBuildings[0].turretResupplySource}`
                      : ''}
                  </span>
                )}
              {selectedBuildings[0].kind === 'base_avancada' && selectedBuildings[0].fobSupply && (
                <span
                  className={`font-mono-num text-[11px] ${
                    selectedBuildings[0].fobSupply.supplyCut ? 'text-[#e07b72]' : 'text-[#d4c486]'
                  }`}
                >
                  {`Estoque Mun ${Math.round(selectedBuildings[0].fobSupply.fobAmmo)}% · Comb ${Math.round(
                    selectedBuildings[0].fobSupply.fobFuel
                  )}/${selectedBuildings[0].fobSupply.maxFobFuel} · ${
                    selectedBuildings[0].fobSupply.supplyCut
                      ? selectedBuildings[0].fobSupply.cutReason === 'interdicted'
                        ? 'ISOLADA: inimigo na rota — estoque drenando'
                        : selectedBuildings[0].fobSupply.cutReason === 'truck_destroyed'
                        ? 'ISOLADA: comboio destruído — reposição a caminho'
                        : 'ISOLADA: sem Galpão/HQ'
                      : selectedBuildings[0].fobSupply.truckState === 'to_fob'
                      ? `comboio a caminho (carga ${Math.round(selectedBuildings[0].fobSupply.cargo)})`
                      : selectedBuildings[0].fobSupply.waitingStock
                      ? 'comboio aguardando estoque no Galpão/HQ'
                      : 'linha aberta'
                  }`}
                </span>
              )}
              {(selectedBuildings[0].kind === 'quartel' || selectedBuildings[0].kind === 'oficina') && (
                <span className="text-[11px] text-amber-300">Botão direito define Rally</span>
              )}
            </div>
          ) : (
            <div className="flex max-w-[calc(100vw-20px)] flex-wrap items-center gap-x-3 gap-y-1 border border-white/15 bg-[#161916]/82 px-3 py-1.5 text-[11px] font-mono-num text-white/75">
              <span>HOMENS {soldiersCount.player}</span>
              <span className="text-white/35">|</span>
              <span>TOTAL TEATRO {soldiersCount.total}</span>
            </div>
          )}
        </div>

        {/* Bottom-Center: Placement / Trench / Air Hint or Quiet Event Toast */}
        <div className="pointer-events-auto mx-auto flex min-w-0 max-w-[min(28rem,calc(100vw-20px))] flex-col items-center gap-1.5">
          {(activePlacement || activeAirId || attackMoveArmed || trenchDrawMode || wireDrawMode) && (
            <div className="flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 border border-[#84cc16] bg-[#161916]/95 px-3 py-1 text-center text-xs shadow-lg">
              <span className="text-[#d9f99d]">
                {wireDrawMode
                  ? 'Arame Farpado · Arraste à frente da trincheira · Dir. cancela'
                  : trenchDrawMode
                  ? 'Traçar Trincheira · Encoste a ponta numa vala para ligar ramal à rede · Dir. cancela'
                  : activePlacement
                  ? `Obra: ${BUILDING_SPECS[activePlacement].name} · Esq. constrói · Dir. cancela`
                  : activeAirId
                  ? 'Clique esquerdo no mapa para ataque/apoio aéreo · Dir. cancela'
                  : 'Atacar-Movendo armado · Clique direito no alvo'}
              </span>
              <button
                onClick={onCancelModes}
                className="px-1.5 py-0.5 bg-white/10 hover:bg-red-900/70 text-white text-[10px] uppercase cursor-pointer"
              >
                Cancelar
              </button>
            </div>
          )}

          {engine.notifications.slice(0, 2).map((n) => (
            <div
              key={n.id}
              className={`max-w-full break-words px-3 py-1 text-center text-[11px] border backdrop-blur-sm ${
                n.tone === 'danger'
                  ? 'bg-red-950/85 border-red-400/50 text-red-100'
                  : n.tone === 'warn'
                  ? 'bg-amber-950/85 border-amber-400/50 text-amber-100'
                  : n.tone === 'success'
                  ? 'bg-emerald-950/85 border-emerald-400/50 text-emerald-100'
                  : 'bg-[#161916]/85 border-white/15 text-white/85'
              }`}
            >
              {n.text}
            </div>
          ))}
        </div>

        <div className="hidden w-[306px] shrink-0 min-[1400px]:block" />
      </div>

      {/* Collapsible DICAS (Tips) Overlay */}
      {showTips && (
        <div className="pointer-events-auto fixed left-3 top-14 z-40 max-h-[calc(100vh-70px)] w-80 max-w-[calc(100vw-24px)] space-y-2.5 overflow-y-auto border border-white/20 bg-[#161916]/95 p-4 text-xs shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-white/15 pb-2">
            <span className="font-display text-sm font-bold uppercase tracking-wider text-white">
              Guia Tático Rápido
            </span>
            <button onClick={() => setShowTips(false)} className="text-white/60 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-white/80 leading-relaxed">
            <strong className="text-white">Economia Física:</strong> Colheitadeiras enchem caminhões que entregam no Galpão para gerar{' '}
            <span className="text-[#a3e635]">Supply</span> e <span className="text-amber-300">Alimento</span>. Comboio destruído perde a carga!
          </p>
          <p className="text-white/80 leading-relaxed">
            <strong className="text-white">Progressão:</strong> Quartel (200 Sup) → Fábrica de Munição (250 Sup) → Oficina Blindada (300 Sup). Segurar o Centro B dá +30% por entrega. Cada Quartel sustenta 60 homens em campo (infantaria + tripulação de blindado + quem está em treino/fila), máximo de 2 quartéis: pelotão treina no pátio (físico e tiro) e blindado só sai da Oficina com tripulação vinda do Quartel. Clique em qualquer soldado, tanque ou prédio para abrir a ficha com história e histórico de batalha.
          </p>
          <p className="text-white/80 leading-relaxed">
            <strong className="text-white">Logística:</strong> munição não regenera sozinha — esquadrão sem munição não atira; reabasteça perto de Galpão, Quartel, Fábrica, FOB abastecida ou da Logística de Combate (ela transfere do próprio estoque — reabasteça ela também). Posto MG (240 tiros) e Bateria AA (24 mísseis) também têm munição finita: secos, não atiram e ficam vulneráveis; reabastecem devagar perto dessas estruturas, de comboio ao lado ou com infantaria/engenharia junto ao posto (eles cedem da própria munição, guardando reserva) — o reabastecimento NÃO acompanha o fogo contínuo: atirando sem parar, a munição do posto cai mesmo com infantaria ao lado. Blindado sem combustível anda em marcha lenta e reabastece no HQ, Oficina, Galpão ou numa FOB com estoque de combustível. Comboios andam pela estrada (linha tracejada): inimigo sentado na rota, mais forte que a escolta junto ao comboio/bloqueio, corta a linha — o motorista para, a FOB fica isolada e o estoque de munição/combustível drena até secar. Escolte o comboio com tropa perto dele para manter a estrada aberta; comboio destruído perde a carga paga e atrasa a economia.
          </p>
          <p className="text-white/80 leading-relaxed">
            <strong className="text-white">Tickets:</strong> segurar menos pontos A/B/C sangra tickets por minuto (o número vermelho ao lado dos tickets); cada soldado morto custa 0,5 ticket e cada blindado perdido, 3 — preservar a tropa também ganha a partida.
          </p>
          <p className="text-white/80 leading-relaxed">
            <strong className="text-white">Atalhos:</strong> WASD/Setas movem câmera · Roda do mouse dá zoom · Teclas 1–7 selecionam esquadrões · Espaço pausa · Q arma Atacar-Movendo.
          </p>
        </div>
      )}
    </div>
  );
}
