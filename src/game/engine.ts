import { tacticalAudio } from './audio';
import { BUILDING_SPECS, PHILOSOPHY_INFO } from './buildings';
import {
  createUniqueSoldierProfile,
  FACTIONS,
  FPV_SQUAD_SPECS,
  getSquadTemplateForFaction,
  REBEL_AA_SPEC,
  REBEL_TECHNICAL_SPEC,
  ROLE_STATS,
  SQUAD_TEMPLATES,
} from './factions';
import {
  BRIDGES,
  CITY_ZONE_RADIUS,
  EAST_BASE,
  WEST_BASE,
  generateBrazilianMap,
  getRiverCenterX,
  isOnBridge,
  isOnRoad,
  isPointInRiver,
  nearestRoad,
  RIVER_WIDTH,
  roadRoute,
  routeSamples,
  roadSurfaceAt,
  elevationAt,
  TACTICAL_ZONES,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from './mapGen';
import { AmbientLife, createAmbientLife, updateAmbientLife } from './ambient';
import { SOLDIER_VISUAL_HEIGHT, vehicleVisualDims } from './scale';
import { createSoldierBio, crewDuties, emptyRecord, vehicleCallsign, vehicleCrewSize } from './lore';
import {
  AircraftSortie,
  BattleStats,
  Building,
  BuildingKind,
  CapturePoint,
  CityZone,
  Civilian,
  Crater,
  EconomyState,
  FactionId,
  FarmSite,
  FpvDrone,
  GameConfig,
  HUDNotification,
  InspectTarget,
  Particle,
  PlacementState,
  Projectile,
  PropItem,
  SmokeCloud,
  Soldier,
  SoldierRole,
  Squad,
  SquadKind,
  Stance,
  TeamId,
  TrenchDrawPreview,
  TrenchSegment,
  UrbanBuilding,
  Vehicle,
  VehicleSpec,
  VehicleWreck,
  VeterancyRank,
  WireSegment,
} from './types';

export const FOG_CELL = 40;
export const FOG_COLS = Math.ceil(WORLD_WIDTH / FOG_CELL);
export const FOG_ROWS = Math.ceil(WORLD_HEIGHT / FOG_CELL);
export const MAX_SQUADS = 12;
export const MAX_VEHICLES = 8;
/** Item 2 (David 15/12 23:39): the barracks is the manpower bottleneck.
 *  Each operational quartel sustains this many men in the field (infantry
 *  + vehicle crews + men in training/queued crew), and a player may have
 *  at most MAX_BARRACKS of them (also BUILDING_SPECS.quartel.maxCount).
 *  2 x 60 = 120 = MAX_SQUADS full 10-man squads, so the old squad cap and
 *  the new manpower cap meet exactly at full build-out. */
export const SOLDIERS_PER_BARRACKS = 60;
export const MAX_BARRACKS = 2;

interface ShotSource {
  soldierId?: number;
  squadId?: number;
  vehicleId?: number;
  buildingId?: number;
}

export class RTSGameEngine {
  public config: GameConfig;
  public time = 0; // seconds elapsed
  public timeOfDay = 8.5; // 08:30 morning start: a real day of light before dusk
  public paused = false;
  public speedMultiplier: 1 | 2 = 1;
  public gameOver: { winner: TeamId; reason: string } | null = null;

  public playerTickets = 500;
  public enemyTickets = 500;
  // Current ticket bleed (tickets/min) from holding fewer A/B/C points; 0 when even/ahead.
  public playerTicketBleedPerMin = 0;
  public enemyTicketBleedPerMin = 0;
  public waveNumber = 1;
  public waveTimer = 45;

  public economy: Record<'player' | 'enemy', EconomyState>;
  public buildings: Building[] = [];
  public trenchSegments: TrenchSegment[] = [];
  public wireSegments: WireSegment[] = []; // Rodada 3: barbed-wire belts
  public cityZones: Record<'player' | 'enemy', CityZone> = {
    player: { team: 'player', side: 'west', x: WEST_BASE.x, y: WEST_BASE.y, radius: CITY_ZONE_RADIUS },
    enemy: { team: 'enemy', side: 'east', x: EAST_BASE.x, y: EAST_BASE.y, radius: CITY_ZONE_RADIUS },
  };
  public urbanBuildings: UrbanBuilding[] = [];
  public farms: FarmSite[] = [];
  public capturePoints: CapturePoint[] = [];
  public props: PropItem[] = [];
  public civilians: Civilian[] = [];
  /** Item 6: tráfego civil, aves e animais reagindo à guerra. */
  public ambient: AmbientLife = { cars: [], birds: [], animals: [] };
  public squads: Squad[] = [];
  public vehicles: Vehicle[] = [];
  public vehicleWrecks: VehicleWreck[] = []; // Round I: burnt hulls left on the field
  public aircraft: AircraftSortie[] = [];
  public fpvDrones: FpvDrone[] = [];
  public projectiles: Projectile[] = [];
  public particles: Particle[] = [];
  public smokes: SmokeCloud[] = [];
  public craters: Crater[] = [];
  public intelReveals: Array<{ team: TeamId; x: number; y: number; radius: number; timer: number }> = [];

  public fogPlayer: Uint8Array;
  public fogEnemy: Uint8Array;
  private fogTick = 0;

  // --- Round G: weather with consequences ---------------------------------
  // config.weather picks the regime ('limpo' never rains); inside 'chuva'
  // the rain breathes in phases (forte -> trégua -> garoa -> forte...) so
  // trenches flood, then get a real window to drain. Both sides suffer the
  // same numbers; nothing here reads the player's side.
  public rainIntensity = 0; // 0..1 current rain (smoothed toward the phase target)
  public groundWetness = 0; // 0..1 soaked soil / mud (lags the rain, dries slowly)
  private rainTarget = 0;
  private rainPhaseTimer = 0;
  private rainPhase: 'forte' | 'tregua' | 'garoa' = 'forte';

  public airCooldowns: Record<'player' | 'enemy', Record<string, number>> = {
    player: {},
    enemy: {},
  };

  public rebelDiplomacy: {
    relation: 'hostile' | 'truce' | 'allied';
    trust: number; // 0..100
    bribeCooldown: number;
  } = {
    relation: 'hostile',
    trust: 10,
    bribeCooldown: 0,
  };

  public stats: BattleStats = {
    playerSoldiersLost: 0,
    enemySoldiersLost: 0,
    rebelSoldiersLost: 0,
    playerVehiclesLost: 0,
    enemyVehiclesLost: 0,
    convoysIntercepted: 0,
    foodHarvested: 0,
    buildingsBuilt: 0,
    aircraftShotDown: 0,
    fpvDronesLaunched: 0,
    fpvDronesShotDown: 0,
    prisonersCaptured: 0,
  };

  public notifications: HUDNotification[] = [];
  /** Item 1: click-to-inspect sheet target (any team, fog permitting). */
  public inspected: InspectTarget | null = null;
  private nextId = 1000;
  private aiTimer = 0;
  private aiMemory = {
    playerArmorSightings: 0,
    playerAirSightings: 0,
    lastAttackLane: 'north' as 'north' | 'south',
    scoutSentAt: -99,
    // Recon-before-assault cycle: the AI must look at an objective with a
    // scout/FPV patrol (honest fog) before committing the main force.
    reconState: 'none' as 'none' | 'scouting',
    reconScoutId: null as number | null,
    reconObjectiveX: 0,
    reconObjectiveY: 0,
    reconStartedAt: -99,
    reconDeadline: -99,
    lastReconAt: -999,
    lastReconX: 0,
    lastReconY: 0,
    // Rodada 2 logistics: one squad escorts the AI's own loaded convoy,
    // one (tático/comandante) ambushes a spotted player convoy. Same fog,
    // same costs, same cut rules as the player — no cheating.
    escortSquadId: null as number | null,
    interceptSquadId: null as number | null,
    interceptUntil: -99,
    lastInterceptAt: -999,
  };

  public westBase = { ...WEST_BASE };
  public eastBase = { ...EAST_BASE };
  public cameraInit = { ...WEST_BASE };

  private convoyRateTracker: Record<'player' | 'enemy', number> = {
    player: 0,
    enemy: 0,
  };

  constructor(config: GameConfig) {
    this.config = config;
    if (config.weather === 'chuva') {
      this.rainIntensity = 0.75;
      this.rainTarget = 0.85;
      this.rainPhase = 'forte';
      this.rainPhaseTimer = 170; // first downpour: trenches dug early start filling
      this.groundWetness = 0.25; // ground already damp when the match opens
    }
    this.fogPlayer = new Uint8Array(FOG_COLS * FOG_ROWS);
    this.fogEnemy = new Uint8Array(FOG_COLS * FOG_ROWS);

    const startSupply = config.philosophy === 'economica' ? 490 : 450;
    const startFood = config.philosophy === 'economica' ? 105 : 80;
    const startFuel = 80;

    this.economy = {
      player: {
        supply: startSupply,
        food: startFood,
        fuel: startFuel,
        maxSupply: 700,
        supplyIncomePerMin: 0,
        foodIncomePerMin: 0,
        foodUpkeepPerMin: 0,
        fuelIncomePerMin: 10,
        nationDropCooldown: 0,
        nationDropsUsed: 0,
        nationDropMax: 3,
      },
      enemy: {
        supply: 450,
        food: 80,
        fuel: 80,
        maxSupply: 700,
        supplyIncomePerMin: 0,
        foodIncomePerMin: 0,
        foodUpkeepPerMin: 0,
        fuelIncomePerMin: 10,
        nationDropCooldown: 0,
        nationDropsUsed: 0,
        nationDropMax: 3,
      },
    };

    this.initWorld();
  }

  private uid(): number {
    return this.nextId++;
  }

  public notify(text: string, tone: HUDNotification['tone'] = 'info') {
    this.notifications.unshift({
      id: this.uid(),
      text,
      tone,
      time: this.time,
    });
    if (this.notifications.length > 6) {
      this.notifications.length = 6;
    }
    // Danger notifications get the urgent radio squelch (throttled in audio)
    if (tone === 'danger') tacticalAudio.playAlert(true);
  }

  private initWorld() {
    const map = generateBrazilianMap(this.config.playerSide);
    this.urbanBuildings = map.urbanBuildings;
    this.farms = map.farms;
    this.capturePoints = map.capturePoints;
    this.props = map.props;
    this.civilians = map.civilians;
    this.ambient = createAmbientLife(map.farms);
    this.westBase = map.westBase;
    this.eastBase = map.eastBase;

    const pBase = this.config.playerSide === 'west' ? this.westBase : this.eastBase;
    const eBase = this.config.playerSide === 'west' ? this.eastBase : this.westBase;
    const pDir = this.config.playerSide === 'west' ? 1 : -1;
    const eDir = -pDir;

    this.cityZones = {
      player: {
        team: 'player',
        side: this.config.playerSide,
        x: pBase.x,
        y: pBase.y,
        radius: CITY_ZONE_RADIUS,
      },
      enemy: {
        team: 'enemy',
        side: this.config.playerSide === 'west' ? 'east' : 'west',
        x: eBase.x,
        y: eBase.y,
        radius: CITY_ZONE_RADIUS,
      },
    };

    this.cameraInit = { x: pBase.x + pDir * 140, y: pBase.y };

    // Symmetric Start: Mini-city (13 houses each), HQ, Galpão, and 1 operational Quartel per side
    this.createBuilding('player', 'hq', pBase.x, pBase.y, true);
    this.createBuilding('player', 'galpao', pBase.x - pDir * 130, pBase.y - 135, true);
    this.createBuilding('player', 'quartel', pBase.x + pDir * 192, pBase.y, true);

    this.createBuilding('enemy', 'hq', eBase.x, eBase.y, true);
    this.createBuilding('enemy', 'galpao', eBase.x - eDir * 130, eBase.y + 135, true);
    this.createBuilding('enemy', 'quartel', eBase.x + eDir * 192, eBase.y, true);

    // Symmetric Start: 1 initial Fuzileiros squad per side with mixed ranks (veterans + experienced + recruits)
    const initialRanks: VeterancyRank[] = [
      'veterano',
      'experiente',
      'recruta',
      'recruta',
      'recruta',
      'experiente',
      'veterano',
      'experiente',
      'recruta',
      'recruta',
    ];
    this.spawnCustomSquad(
      'player',
      this.config.playerFaction,
      'fuzileiros',
      SQUAD_TEMPLATES.fuzileiros.name,
      pBase.x + pDir * 318,
      pBase.y + 20,
      SQUAD_TEMPLATES.fuzileiros.roles,
      300,
      undefined,
      undefined,
      initialRanks
    );

    this.spawnCustomSquad(
      'enemy',
      this.config.enemyFaction,
      'fuzileiros',
      SQUAD_TEMPLATES.fuzileiros.name,
      eBase.x + eDir * 318,
      eBase.y + 20,
      SQUAD_TEMPLATES.fuzileiros.roles,
      300,
      undefined,
      undefined,
      initialRanks
    );

    // Neutral City Rebels around A, B, C
    this.spawnRebelForce();
    this.updateFogOfWar();

    const facName = FACTIONS[this.config.playerFaction].shortName;
    const philName = PHILOSOPHY_INFO[this.config.philosophy].name;
    this.notify(
      `Operação iniciada · ${facName} (${philName}). Mini-cidade com Quartel e 1 Pelotão prontos; envie tropas para construir obras!`,
      'info'
    );
  }

  private spawnRebelForce() {
    const rebelPosts = [
      { x: this.capturePoints[0].x, y: this.capturePoints[0].y, roles: ['rebelde_ak', 'rebelde_ak', 'rebelde_ak', 'rebelde_rpg', 'rebelde_aa', 'fpv'] as SoldierRole[], name: 'Célula Praça Norte', kind: 'fuzileiros' as SquadKind },
      { x: this.capturePoints[1].x, y: this.capturePoints[1].y, roles: ['rebelde_ak', 'rebelde_ak', 'rebelde_rpg', 'rebelde_aa', 'fpv', 'rebelde_ak', 'rebelde_rpg'] as SoldierRole[], name: 'Guarda Central Rebelde', kind: 'fuzileiros' as SquadKind },
      { x: this.capturePoints[2].x, y: this.capturePoints[2].y, roles: ['rebelde_ak', 'rebelde_ak', 'rebelde_rpg', 'rebelde_aa', 'rebelde_ak'] as SoldierRole[], name: 'Célula Distrito Sul', kind: 'fuzileiros' as SquadKind },
      { x: 2870, y: 1094, roles: ['rebelde_ak', 'rebelde_ak', 'rebelde_rpg', 'rebelde_ak'] as SoldierRole[], name: 'Barricada Oeste-Norte', kind: 'fuzileiros' as SquadKind },
      { x: 3878, y: 2552, roles: ['rebelde_ak', 'rebelde_ak', 'rebelde_rpg', 'rebelde_ak'] as SoldierRole[], name: 'Barricada Leste-Sul', kind: 'fuzileiros' as SquadKind },
      { x: 3234, y: 1782, roles: ['fpv', 'rebelde_ak', 'rebelde_ak'] as SoldierRole[], name: 'FPV Improvisado Rebelde', kind: 'fpv_rebel' as SquadKind },
    ];

    for (const post of rebelPosts) {
      this.spawnCustomSquad('rebel', 'rebel', post.kind, post.name, post.x, post.y, post.roles, 340);
    }

    // Rebel Technical Patrol Pickup
    this.vehicles.push({
      id: this.uid(),
      team: 'rebel',
      faction: 'rebel',
      spec: REBEL_TECHNICAL_SPEC,
      x: this.capturePoints[1].x,
      y: this.capturePoints[1].y - 120,
      angle: 0,
      turretAngle: 0,
      targetX: this.capturePoints[1].x,
      targetY: this.capturePoints[1].y - 120,
      hp: REBEL_TECHNICAL_SPEC.maxHp,
      fuel: 100,
      fuelLowWarned: false,
      fuelEmptyWarned: false,
      selected: false,
      passengerSquadIds: [],
      fireCooldown: 0,
      isMoving: false,
      inWater: false,
      xp: 0,
      veterancy: 0,
      order: 'idle',
      callsign: vehicleCallsign('rebel', 3),
      crew: this.makeCrew('rebel', REBEL_TECHNICAL_SPEC),
      crewRequired: vehicleCrewSize(REBEL_TECHNICAL_SPEC),
      record: emptyRecord(),
      commissionedAt: 0,
    });
    // Rebel ZU-23 AA pickup (lote 3)
    this.vehicles.push({
      id: this.uid(),
      team: 'rebel',
      faction: 'rebel',
      spec: REBEL_AA_SPEC,
      x: this.capturePoints[1].x,
      y: this.capturePoints[1].y + 130,
      angle: 0,
      turretAngle: 0,
      targetX: this.capturePoints[1].x,
      targetY: this.capturePoints[1].y + 130,
      hp: REBEL_AA_SPEC.maxHp,
      fuel: 100,
      fuelLowWarned: false,
      fuelEmptyWarned: false,
      selected: false,
      passengerSquadIds: [],
      fireCooldown: 0,
      isMoving: false,
      inWater: false,
      xp: 0,
      veterancy: 0,
      order: 'idle',
      callsign: vehicleCallsign('rebel', 7),
      crew: this.makeCrew('rebel', REBEL_AA_SPEC),
      crewRequired: vehicleCrewSize(REBEL_AA_SPEC),
      record: emptyRecord(),
      commissionedAt: 0,
    });
  }

  public createBuilding(
    team: TeamId,
    kind: BuildingKind,
    x: number,
    y: number,
    instant = false
  ): Building {
    const spec = BUILDING_SPECS[kind];
    const dir = team === 'player'
      ? (this.config.playerSide === 'west' ? 1 : -1)
      : (this.config.playerSide === 'west' ? -1 : 1);

    const homeHub =
      this.buildings.find((hb) => hb.team === team && hb.kind === 'galpao' && hb.progress >= 100) ||
      this.buildings.find((hb) => hb.team === team && hb.kind === 'hq');

    const b: Building = {
      id: this.uid(),
      team,
      kind,
      name: spec.name,
      x,
      y,
      width: spec.width,
      height: spec.height,
      hp: instant ? spec.maxHp : Math.floor(spec.maxHp * 0.25),
      maxHp: spec.maxHp,
      progress: instant ? 100 : 2,
      underFirePaused: false,
      activeWorkers: 0,
      rallyX: x + dir * (spec.width * 0.8 + 75),
      rallyY: y + 18,
      sightRange: spec.sightRange,
      garrisonSquadIds: [],
      productionQueue: [],
      builtAt: this.time,
      record: emptyRecord(),
      workTimer: 0,
      fireCooldown: 0,
      selected: false,
      flood: kind === 'trincheira' ? 0 : undefined,
      floodWarned: false,
      drainingWorkers: 0,
      // Defensive posts are built with one full load included in the cost;
      // after that every round/missile comes from the supply chain.
      turretAmmo: spec.turretMaxAmmo,
      turretMaxAmmo: spec.turretMaxAmmo,
      turretAmmoLowWarned: false,
      turretAmmoEmptyWarned: false,
      turretResupplySource: null,
      fobSupply:
        kind === 'base_avancada'
          ? {
              truckX: homeHub?.x ?? x,
              truckY: homeHub?.y ?? y,
              truckAngle: dir > 0 ? 0 : Math.PI,
              truckHp: 300,
              truckMaxHp: 300,
              truckState: 'at_city',
              cargo: 0,
              cargoAmmo: 0,
              cargoFuel: 0,
              maxCargo: 42,
              respawnTimer: 0,
              fobAmmo: instant ? 100 : 65,
              maxFobAmmo: 100,
              fobFuel: instant ? 70 : 42,
              maxFobFuel: 70,
              supplyCut: false,
              cutReason: 'none' as const,
              cutTimer: 0,
              route: [],
              routeIdx: 0,
              routeDest: null,
              held: false,
              blockX: null,
              blockY: null,
              escortPower: 0,
              interdictPower: 0,
              interdictTimer: 0,
              clearTimer: 0,
              underAttackTimer: 0,
              lastTruckHp: 300,
              attackWarnCooldown: 0,
              heldWarned: false,
              waitingStock: false,
              loadWaitTimer: 0,
            }
          : undefined,
    };
    this.buildings.push(b);

    // Connect nearby drawn trenches to newly built posto_mg / bunker_aa
    if (kind === 'posto_mg' || kind === 'bunker_aa') {
      for (const seg of this.trenchSegments) {
        if (seg.team !== team) continue;
        const d1 = Math.hypot(seg.x1 - x, seg.y1 - y);
        const d2 = Math.hypot(seg.x2 - x, seg.y2 - y);
        if ((d1 <= 85 || d2 <= 85) && !seg.connectedBuildingIds.includes(b.id)) {
          seg.connectedBuildingIds.push(b.id);
        }
      }
    }

    return b;
  }

  /** Item 5 (playtest): frontline building/trenching is allowed on explored
   *  ground OR around your own base — inside the friendly city zone, near a
   *  friendly building (HQ/FOB/quartel...), or next to friendly troops — so
   *  fog no longer blocks building beside your own base just because the
   *  HQ sight ring (420) is smaller than the city zone (580). Deep
   *  unexplored ground still requires exploration. */
  private isExploredOrNearFriendlyBase(
    team: 'player' | 'enemy',
    x: number,
    y: number
  ): boolean {
    const col = Math.max(0, Math.min(FOG_COLS - 1, Math.floor(x / FOG_CELL)));
    const row = Math.max(0, Math.min(FOG_ROWS - 1, Math.floor(y / FOG_CELL)));
    const grid = team === 'player' ? this.fogPlayer : this.fogEnemy;
    if (grid[row * FOG_COLS + col] > 0) return true; // explored or visible
    const zone = this.cityZones[team];
    if (Math.hypot(x - zone.x, y - zone.y) <= zone.radius + 40) return true;
    for (const b of this.buildings) {
      if (b.team !== team) continue;
      if (Math.hypot(x - b.x, y - b.y) <= Math.max(300, b.sightRange + 70)) return true;
    }
    for (const sq of this.squads) {
      if (sq.team !== team || sq.embarkedVehicleId !== null) continue;
      if (Math.hypot(x - sq.x, y - sq.y) <= 220) return true;
    }
    for (const v of this.vehicles) {
      if (v.team !== team) continue;
      if (Math.hypot(x - v.x, y - v.y) <= 240) return true;
    }
    return false;
  }

  public validatePlacement(team: 'player' | 'enemy', kind: BuildingKind, x: number, y: number): PlacementState {
    const spec = BUILDING_SPECS[kind];
    const econ = this.economy[team];
    // Item 5: the safety margin used to be an invisible +18/+12 ring that
    // blocked builds on apparently free grass. It is now smaller for small
    // frontline posts and always reported so the ghost can draw it dashed.
    const clearance =
      kind === 'posto_mg' || kind === 'bunker_aa' || kind === 'trincheira'
        ? 8
        : spec.allowsFrontlinePlacement
        ? 10
        : 14;
    const fail = (
      reason: string,
      obstacle: PlacementState['obstacle'] = null,
      obstacleSegment: PlacementState['obstacleSegment'] = null
    ): PlacementState => ({ kind, x, y, valid: false, reason, clearance, obstacle, obstacleSegment });

    // Physical obstacles first, so the ghost always names what blocks the
    // exact spot instead of a generic/resource reason.
    if (x < 90 || x > WORLD_WIDTH - 90 || y < 90 || y > WORLD_HEIGHT - 90) {
      return fail('Fora dos limites do teatro de operações');
    }

    // River / Water: sample the footprint corners+edges, not just the centre
    const riverSamples: Array<[number, number]> = [
      [x, y],
      [x - spec.width * 0.5, y - spec.height * 0.5],
      [x + spec.width * 0.5, y - spec.height * 0.5],
      [x - spec.width * 0.5, y + spec.height * 0.5],
      [x + spec.width * 0.5, y + spec.height * 0.5],
      [x - spec.width * 0.5, y],
      [x + spec.width * 0.5, y],
    ];
    if (riverSamples.some(([sx, sy]) => isPointInRiver(sx, sy))) {
      return fail('Bloqueado: rio — terreno aquático', {
        label: 'Rio',
        x: getRiverCenterX(y),
        y,
        width: RIVER_WIDTH,
        height: spec.height + 90,
      });
    }

    // Road overlap: footprint half-extent + half the clearance must clear
    // the road edge; the blocking stretch is highlighted by the ghost.
    const roadMargin = Math.max(spec.width, spec.height) * 0.5 + clearance * 0.5;
    const near = nearestRoad(x, y);
    if (near.dist <= near.road.width * 0.5 + roadMargin) {
      const r = near.road;
      const len = Math.max(1, Math.hypot(r.x2 - r.x1, r.y2 - r.y1));
      const ux = (r.x2 - r.x1) / len;
      const uy = (r.y2 - r.y1) / len;
      const clip = 240;
      return fail(
        r.paved ? 'Bloqueado: estrada — via logística livre' : 'Bloqueado: estrada de terra — via livre',
        null,
        {
          label: r.paved ? 'Estrada' : 'Estrada de terra',
          x1: near.cx - ux * clip,
          y1: near.cy - uy * clip,
          x2: near.cx + ux * clip,
          y2: near.cy + uy * clip,
          width: r.width,
        }
      );
    }

    // Collision with existing buildings (named, with footprint highlighted)
    for (const b of this.buildings) {
      const dx = Math.abs(x - b.x);
      const dy = Math.abs(y - b.y);
      if (dx < (spec.width + b.width) * 0.5 + clearance && dy < (spec.height + b.height) * 0.5 + clearance) {
        const name = BUILDING_SPECS[b.kind].name;
        const label = b.team === team ? name : `${name} (${b.team === 'rebel' ? 'rebelde' : 'inimigo'})`;
        const footprintOverlap =
          dx < (spec.width + b.width) * 0.5 && dy < (spec.height + b.height) * 0.5;
        return fail(
          footprintOverlap ? `Bloqueado: ${label}` : `Folga de segurança: ${label}`,
          { label, x: b.x, y: b.y, width: b.width, height: b.height }
        );
      }
    }

    // Collision with urban buildings. A ruin only blocks its rubble core
    // (62% of the footprint) instead of the whole invisible old footprint.
    const urbanNames: Record<string, string> = {
      casa: 'Casa',
      apartamento: 'Apartamento',
      mercado: 'Mercado',
      escola: 'Escola',
      posto_saude: 'Posto de saúde',
      igreja: 'Igreja',
      praca: 'Praça',
    };
    for (const ub of this.urbanBuildings) {
      const ruin = ub.damageState === 'ruina';
      const bw = ruin ? ub.width * 0.62 : ub.width;
      const bh = ruin ? ub.height * 0.62 : ub.height;
      const dx = Math.abs(x - ub.x);
      const dy = Math.abs(y - ub.y);
      if (dx < (spec.width + bw) * 0.5 + clearance && dy < (spec.height + bh) * 0.5 + clearance) {
        const base = urbanNames[ub.kind] ?? 'Edificação urbana';
        const label = ruin ? `Ruína: ${base.toLowerCase()}` : base;
        const footprintOverlap = dx < (spec.width + bw) * 0.5 && dy < (spec.height + bh) * 0.5;
        return fail(
          footprintOverlap ? `Bloqueado: ${label}` : `Folga de segurança: ${label}`,
          { label, x: ub.x, y: ub.y, width: bw, height: bh }
        );
      }
    }

    // Collision with drawn trenches (except mg/aa posts that connect to ends)
    if (kind !== 'posto_mg' && kind !== 'bunker_aa') {
      for (const seg of this.trenchSegments) {
        const info = this.pointToSegmentInfo(x, y, seg.x1, seg.y1, seg.x2, seg.y2);
        if (info.dist < Math.max(spec.width, spec.height) * 0.45 + 14) {
          return fail('Bloqueado: linha de trincheira', null, {
            label: 'Trincheira',
            x1: seg.x1,
            y1: seg.y1,
            x2: seg.x2,
            y2: seg.y2,
            width: 24,
          });
        }
      }
    }

    // Zone rules (ghost draws the zone circle for these)
    const cityZone = this.cityZones[team];
    const distToCity = Math.hypot(x - cityZone.x, y - cityZone.y);
    if (spec.cityOnly && distToCity > cityZone.radius) {
      return fail(
        `${spec.name} só dentro da mini-cidade amiga (${cityZone.radius}m)`
      );
    }
    if (kind === 'base_avancada' && distToCity < cityZone.radius - 40) {
      return fail('Mini Base Avançada deve ficar fora da cidade amiga');
    }
    const hq = this.buildings.find((b) => b.team === team && b.kind === 'hq');
    if (hq && spec.buildRadiusFromHQ && !spec.allowsFrontlinePlacement) {
      if (Math.hypot(x - hq.x, y - hq.y) > spec.buildRadiusFromHQ) {
        return fail(`Fora do raio do Centro de Comando (${spec.buildRadiusFromHQ}m)`);
      }
    }

    // Fog: explored ground or around your own base/FOB/troops (item 5)
    if (spec.allowsFrontlinePlacement && team === 'player') {
      if (!this.isExploredOrNearFriendlyBase(team, x, y)) {
        return fail('Névoa não explorada — avance tropas ou construa perto da base/FOB');
      }
    }

    // Economy / progression last: the spot itself is fine, say what is missing
    if (spec.maxCount) {
      const existing = this.buildings.filter((b) => b.team === team && b.kind === kind).length;
      if (existing >= spec.maxCount) {
        return fail(`Limite atingido (${spec.maxCount}/${spec.maxCount})`);
      }
    }
    if (spec.requires) {
      for (const req of spec.requires) {
        const hasCompleted = this.buildings.some(
          (b) => b.team === team && b.kind === req && b.progress >= 100
        );
        if (!hasCompleted) {
          return fail(`Pré-requisito: ${BUILDING_SPECS[req].name}`);
        }
      }
    }
    if (econ.supply < spec.costSupply || econ.food < spec.costFood) {
      return fail(`Recursos insuficientes (${spec.costSupply} Sup / ${spec.costFood} Alim)`);
    }

    return { kind, x, y, valid: true, reason: null, clearance, obstacle: null, obstacleSegment: null };
  }

  public placeBuilding(team: 'player' | 'enemy', kind: BuildingKind, x: number, y: number): boolean {
    const check = this.validatePlacement(team, kind, x, y);
    if (!check.valid) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(check.reason || 'Local inválido para construção', 'warn');
      }
      return false;
    }

    const spec = BUILDING_SPECS[kind];
    this.economy[team].supply -= spec.costSupply;
    this.economy[team].food -= spec.costFood;
    const built = this.createBuilding(team, kind, x, y, false);

    if (team === 'player') {
      this.stats.buildingsBuilt++;
      tacticalAudio.playOrder();
      // Auto-dispatch selected builder/nearby idle engineer if available; building will never build without workers
      const selectedBuilders = this.squads.filter(
        (s) => s.selected && s.team === 'player' && !s.surrendered && s.embarkedVehicleId === null
      );
      const autoWorker =
        selectedBuilders.find((s) => s.kind === 'engenharia') ??
        this.squads.find(
          (s) =>
            s.team === 'player' &&
            !s.surrendered &&
            s.embarkedVehicleId === null &&
            s.order === 'idle' &&
            Math.hypot(s.x - x, s.y - y) < 380
        );
      if (autoWorker) {
        this.assignSquadToBuild(autoWorker, built);
        this.notify(`Canteiro iniciado: ${spec.name} · ${autoWorker.name} enviado para construir.`, 'success');
      } else {
        this.notify(`Canteiro iniciado: ${spec.name} — envie soldados/engenheiros (clique direito) para construir!`, 'success');
      }
    }
    return true;
  }

  private pointToSegmentInfo(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 0.001) {
      return { dist: Math.hypot(px - x1, py - y1), t: 0, cx: x1, cy: y1 };
    }
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    const cx = x1 + t * dx;
    const cy = y1 + t * dy;
    return { dist: Math.hypot(px - cx, py - cy), t, cx, cy };
  }

  public validateTrenchLine(
    team: 'player' | 'enemy',
    rawX1: number,
    rawY1: number,
    rawX2: number,
    rawY2: number
  ): TrenchDrawPreview {
    return this.validateDrawnLine(team, rawX1, rawY1, rawX2, rawY2, 'trench');
  }

  public validateWireLine(
    team: 'player' | 'enemy',
    rawX1: number,
    rawY1: number,
    rawX2: number,
    rawY2: number
  ): TrenchDrawPreview {
    return this.validateDrawnLine(team, rawX1, rawY1, rawX2, rawY2, 'wire');
  }

  /** Shared trace validation for trench and wire. Rodada 3: an endpoint
   *  dropped near a friendly trench snaps ONTO it (closest point, so a
   *  ramal can tee into the middle of a line, not only end-to-end) — that
   *  physical join is what makes separate segments one network. */
  private validateDrawnLine(
    team: 'player' | 'enemy',
    rawX1: number,
    rawY1: number,
    rawX2: number,
    rawY2: number,
    kind: 'trench' | 'wire'
  ): TrenchDrawPreview {
    const dx = rawX2 - rawX1;
    const dy = rawY2 - rawY1;
    const rawLen = Math.hypot(dx, dy);
    const maxLen = 240;
    const minLen = kind === 'trench' ? 55 : 40;
    const clampScale = rawLen > maxLen ? maxLen / rawLen : 1;
    let x1 = rawX1;
    let y1 = rawY1;
    let x2 = rawX1 + dx * clampScale;
    let y2 = rawY1 + dy * clampScale;

    // Snap endpoints onto friendly trenches (and, for wire, onto wire ends
    // so belts chain). Snapping never collapses the trace below min length.
    let connectsToNetwork = false;
    let networkSize = 0;
    const snapPoint = (px: number, py: number, ox: number, oy: number) => {
      let best: { x: number; y: number; d: number; net: number } | null = null;
      for (const seg of this.trenchSegments) {
        if (seg.team !== team) continue;
        const info = this.pointToSegmentInfo(px, py, seg.x1, seg.y1, seg.x2, seg.y2);
        if (info.dist <= 52 && (!best || info.dist < best.d)) {
          best = { x: info.cx, y: info.cy, d: info.dist, net: seg.networkId };
        }
      }
      if (kind === 'wire') {
        for (const w of this.wireSegments) {
          if (w.team !== team) continue;
          for (const e of [{ x: w.x1, y: w.y1 }, { x: w.x2, y: w.y2 }]) {
            const d = Math.hypot(px - e.x, py - e.y);
            if (d <= 42 && (!best || d < best.d)) best = { x: e.x, y: e.y, d, net: 0 };
          }
        }
      }
      if (best && Math.hypot(best.x - ox, best.y - oy) >= minLen * 0.8) {
        connectsToNetwork = true;
        if (best.net > 0) {
          networkSize = Math.max(
            networkSize,
            this.trenchSegments.filter((t) => t.networkId === best!.net).length
          );
        }
        return { x: best.x, y: best.y };
      }
      return { x: px, y: py };
    };
    const s1 = snapPoint(x1, y1, x2, y2);
    x1 = s1.x; y1 = s1.y;
    const s2 = snapPoint(x2, y2, x1, y1);
    x2 = s2.x; y2 = s2.y;

    const length = Math.hypot(x2 - x1, y2 - y1);
    const cost =
      kind === 'trench'
        ? Math.round(30 + Math.max(minLen, length) * 0.28)
        : Math.round(16 + Math.max(minLen, length) * 0.16);
    const base = { x1, y1, x2, y2, cost, kind, connectsToNetwork, networkSize };

    const snappedBuildingIds: number[] = [];
    if (kind === 'trench') {
      for (const b of this.buildings) {
        if (b.team !== team) continue;
        if (b.kind !== 'posto_mg' && b.kind !== 'bunker_aa') continue;
        if (Math.hypot(b.x - x1, b.y - y1) <= 85 || Math.hypot(b.x - x2, b.y - y2) <= 85) {
          snappedBuildingIds.push(b.id);
        }
      }
    }

    if (length < minLen) {
      return {
        ...base,
        valid: false,
        reason:
          kind === 'trench'
            ? 'Arraste pelo menos 55m para traçar a trincheira'
            : 'Arraste pelo menos 40m para estender o arame',
        snappedBuildingIds,
      };
    }

    if (
      x1 < 90 || x1 > WORLD_WIDTH - 90 || x2 < 90 || x2 > WORLD_WIDTH - 90 ||
      y1 < 90 || y1 > WORLD_HEIGHT - 90 || y2 < 90 || y2 > WORLD_HEIGHT - 90
    ) {
      return { ...base, valid: false, reason: 'Fora dos limites do mapa', snappedBuildingIds };
    }

    const samples = 7;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const sx = x1 + (x2 - x1) * t;
      const sy = y1 + (y2 - y1) * t;
      if (isPointInRiver(sx, sy)) {
        return { ...base, valid: false, reason: kind === 'trench' ? 'Trincheira não pode atravessar o rio' : 'Arame não pode atravessar o rio', snappedBuildingIds };
      }
      if (isOnRoad(sx, sy, 8)) {
        return { ...base, valid: false, reason: kind === 'trench' ? 'Mantenha a estrada livre de valas' : 'Mantenha a estrada livre de arame', snappedBuildingIds };
      }
      for (const b of this.buildings) {
        if (b.kind === 'trincheira') continue;
        if (Math.abs(sx - b.x) <= b.width * 0.5 + 10 && Math.abs(sy - b.y) <= b.height * 0.5 + 10) {
          return { ...base, valid: false, reason: `Bloqueado: ${BUILDING_SPECS[b.kind].name}`, snappedBuildingIds };
        }
      }
      for (const ub of this.urbanBuildings) {
        if (ub.kind === 'praca') continue;
        if (Math.abs(sx - ub.x) <= ub.width * 0.5 + 8 && Math.abs(sy - ub.y) <= ub.height * 0.5 + 8) {
          return { ...base, valid: false, reason: ub.damageState === 'ruina' ? 'Bloqueado: ruína urbana' : 'Bloqueado: edificação urbana', snappedBuildingIds };
        }
      }
    }

    if (team === 'player') {
      const midX = (x1 + x2) * 0.5;
      const midY = (y1 + y2) * 0.5;
      if (!this.isExploredOrNearFriendlyBase(team, midX, midY)) {
        return { ...base, valid: false, reason: 'Névoa não explorada — avance tropas ou cave perto da base/FOB', snappedBuildingIds };
      }
    }

    if (this.economy[team].supply < cost) {
      return { ...base, valid: false, reason: `Supply insuficiente (${cost} necessários)`, snappedBuildingIds };
    }

    return { ...base, valid: true, reason: null, snappedBuildingIds };
  }

  /** Rebuild trench connected components. Two friendly segments join when
   *  they touch/cross within 30px (snapped ramais land exactly on the line;
   *  hand-drawn near-misses still link). Runs on place/destroy only. */
  public recomputeTrenchNetworks() {
    const segs = this.trenchSegments;
    for (const seg of segs) seg.connectedTrenchIds = [];
    const parent = new Map<number, number>();
    const find = (id: number): number => {
      let r = id;
      while (parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const seg of segs) parent.set(seg.id, seg.id);
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i];
        const b = segs[j];
        if (a.team !== b.team) continue;
        const d = Math.min(
          this.pointToSegmentInfo(a.x1, a.y1, b.x1, b.y1, b.x2, b.y2).dist,
          this.pointToSegmentInfo(a.x2, a.y2, b.x1, b.y1, b.x2, b.y2).dist,
          this.pointToSegmentInfo(b.x1, b.y1, a.x1, a.y1, a.x2, a.y2).dist,
          this.pointToSegmentInfo(b.x2, b.y2, a.x1, a.y1, a.x2, a.y2).dist
        );
        if (d <= 30) {
          a.connectedTrenchIds.push(b.id);
          b.connectedTrenchIds.push(a.id);
          parent.set(find(a.id), find(b.id));
        }
      }
    }
    // Stable small ids per component (min segment id), so HUD/renderer can
    // talk about "the system" without flickering between frames.
    for (const seg of segs) seg.networkId = find(seg.id);
  }

  public trenchNetworkSize(networkId: number): number {
    return this.trenchSegments.filter((t) => t.networkId === networkId).length;
  }

  /** Nearest finished friendly trench point to (x,y), within maxDist. */
  private nearestTrenchPoint(
    team: TeamId,
    x: number,
    y: number,
    maxDist: number
  ): { seg: TrenchSegment; x: number; y: number; dist: number } | null {
    let best: { seg: TrenchSegment; x: number; y: number; dist: number } | null = null;
    for (const seg of this.trenchSegments) {
      if (seg.team !== team || seg.progress < 100) continue;
      const info = this.pointToSegmentInfo(x, y, seg.x1, seg.y1, seg.x2, seg.y2);
      if (info.dist <= maxDist && (!best || info.dist < best.dist)) {
        best = { seg, x: info.cx, y: info.cy, dist: info.dist };
      }
    }
    return best;
  }

  /** Protected route along a trench network from squad position to a target
   *  on/near the same network: Dijkstra over segment endpoints + junction
   *  points (where ramais tee in). Returns waypoints inside the ditch, or
   *  [] when start/target are not on one connected system. Flooded stretches
   *  cost extra, so the route prefers the dry ramal. */
  public findTrenchPath(
    team: TeamId,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number
  ): Array<{ x: number; y: number }> {
    const start = this.nearestTrenchPoint(team, fromX, fromY, 60);
    const goal = this.nearestTrenchPoint(team, toX, toY, 60);
    if (!start || !goal) return [];
    if (start.seg.networkId !== goal.seg.networkId) return [];
    const net = this.trenchSegments.filter(
      (t) => t.team === team && t.progress >= 100 && t.networkId === start.seg.networkId
    );
    if (net.length === 0) return [];

    interface Node { x: number; y: number; segIds: number[] }
    const nodes: Node[] = [];
    const nodeAt = (x: number, y: number, segId: number): number => {
      for (let i = 0; i < nodes.length; i++) {
        if (Math.hypot(nodes[i].x - x, nodes[i].y - y) <= 26) {
          if (!nodes[i].segIds.includes(segId)) nodes[i].segIds.push(segId);
          return i;
        }
      }
      nodes.push({ x, y, segIds: [segId] });
      return nodes.length - 1;
    };
    // Endpoints + every junction (closest point between joined segments).
    for (const seg of net) {
      nodeAt(seg.x1, seg.y1, seg.id);
      nodeAt(seg.x2, seg.y2, seg.id);
    }
    for (const seg of net) {
      for (const otherId of seg.connectedTrenchIds) {
        const other = net.find((t) => t.id === otherId);
        if (!other || other.id <= seg.id) continue;
        const cand = [
          this.pointToSegmentInfo(seg.x1, seg.y1, other.x1, other.y1, other.x2, other.y2),
          this.pointToSegmentInfo(seg.x2, seg.y2, other.x1, other.y1, other.x2, other.y2),
          this.pointToSegmentInfo(other.x1, other.y1, seg.x1, seg.y1, seg.x2, seg.y2),
          this.pointToSegmentInfo(other.x2, other.y2, seg.x1, seg.y1, seg.x2, seg.y2),
        ].sort((a, b) => a.dist - b.dist)[0];
        nodeAt(cand.cx, cand.cy, seg.id);
        nodeAt(cand.cx, cand.cy, other.id);
      }
    }
    const startNode = nodeAt(start.x, start.y, start.seg.id);
    const goalNode = nodeAt(goal.x, goal.y, goal.seg.id);

    // Edges: nodes sharing a segment, cost = distance along the ditch,
    // flooded segment stretches cost up to 2.2x (wading under fire).
    const segById = new Map(net.map((t) => [t.id, t]));
    const adj = new Map<number, Array<{ to: number; cost: number }>>();
    const addEdge = (a: number, b: number, cost: number) => {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a)!.push({ to: b, cost });
    };
    for (const seg of net) {
      const onSeg = nodes
        .map((n, i) => ({ n, i }))
        .filter(({ n }) => n.segIds.includes(seg.id));
      for (let i = 0; i < onSeg.length; i++) {
        for (let j = i + 1; j < onSeg.length; j++) {
          const d = Math.hypot(onSeg[i].n.x - onSeg[j].n.x, onSeg[i].n.y - onSeg[j].n.y);
          const cost = d * (1 + 1.2 * seg.flood);
          addEdge(onSeg[i].i, onSeg[j].i, cost);
          addEdge(onSeg[j].i, onSeg[i].i, cost);
        }
      }
      void segById;
    }

    const dist = new Array(nodes.length).fill(Infinity);
    const prev = new Array(nodes.length).fill(-1);
    const done = new Array(nodes.length).fill(false);
    dist[startNode] = 0;
    for (let iter = 0; iter < nodes.length; iter++) {
      let u = -1;
      let bestD = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        if (!done[i] && dist[i] < bestD) { bestD = dist[i]; u = i; }
      }
      if (u === -1 || u === goalNode) break;
      done[u] = true;
      for (const e of adj.get(u) ?? []) {
        if (dist[u] + e.cost < dist[e.to]) {
          dist[e.to] = dist[u] + e.cost;
          prev[e.to] = u;
        }
      }
    }
    if (!isFinite(dist[goalNode])) return [];
    const path: Array<{ x: number; y: number }> = [];
    let cur = goalNode;
    while (cur !== -1) {
      path.unshift({ x: nodes[cur].x, y: nodes[cur].y });
      if (cur === startNode) break;
      cur = prev[cur];
    }
    path.push({ x: toX, y: toY });
    // Drop waypoints already underfoot; keep the rest as the protected route.
    return path.filter((pt, i) => i === path.length - 1 || Math.hypot(pt.x - fromX, pt.y - fromY) > 18);
  }

  /** Give a squad a move order, routing through its trench network when both
   *  ends sit on the same connected system (movement under cover). */
  public orderSquadMove(sq: Squad, tx: number, ty: number, attackMove = false) {
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
    sq.targetX = tx;
    sq.targetY = ty;
    sq.order = attackMove ? 'attack_move' : 'move';
    sq.targetBuildingId = null;
    sq.targetWireId = null;
    sq.trenchPath = attackMove ? [] : this.findTrenchPath(sq.team, sq.x, sq.y, tx, ty);
    sq.trenchPathIdx = 0;
    if (sq.trenchPath.length > 1 && sq.team === 'player' && sq.speechTimer <= 0) {
      sq.speechText = 'Pela trincheira!';
      sq.speechTimer = 1.6;
    }
  }

  public placeTrenchLine(
    team: 'player' | 'enemy',
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ): TrenchSegment | null {
    const check = this.validateTrenchLine(team, x1, y1, x2, y2);
    if (!check.valid) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(check.reason || 'Traçado de trincheira inválido', 'warn');
      }
      return null;
    }

    this.economy[team].supply -= check.cost;
    const dx = check.x2 - check.x1;
    const dy = check.y2 - check.y1;
    const length = Math.max(1, Math.hypot(dx, dy));
    const seg: TrenchSegment = {
      id: this.uid(),
      team,
      x1: check.x1,
      y1: check.y1,
      x2: check.x2,
      y2: check.y2,
      length,
      normalX: -dy / length,
      normalY: dx / length,
      progress: 0,
      hp: 150,
      maxHp: 680,
      activeWorkers: 0,
      underFirePaused: false,
      flood: 0,
      floodWarned: false,
      drainingWorkers: 0,
      connectedBuildingIds: [...check.snappedBuildingIds],
      networkId: 0,
      connectedTrenchIds: [],
    };
    this.trenchSegments.push(seg);
    this.recomputeTrenchNetworks();
    const netSize = this.trenchNetworkSize(seg.networkId);
    if (team === 'player' && netSize > 1) {
      this.notify(
        `Ramal ligado ao sistema de trincheiras (${netSize} trechos conectados) — tropas se movem pela rede sob cobertura.`,
        'success'
      );
    }

    if (team === 'player') {
      tacticalAudio.playOrder();
      const midX = (seg.x1 + seg.x2) * 0.5;
      const midY = (seg.y1 + seg.y2) * 0.5;
      const selBuilders = this.squads.filter(
        (s) => s.selected && s.team === 'player' && !s.surrendered && s.embarkedVehicleId === null
      );
      if (selBuilders.length > 0) {
        for (const sq of selBuilders) this.assignSquadToTrench(sq, seg);
      } else {
        const candidates = this.squads
          .filter(
            (s) =>
              s.team === 'player' &&
              !s.surrendered &&
              s.embarkedVehicleId === null &&
              s.soldiers.some((sol) => sol.state === 'alive')
          )
          .sort((a, b) => {
            const score = (s: Squad) =>
              Math.hypot(s.x - midX, s.y - midY) -
              (s.kind === 'engenharia' ? 260 : 0) -
              (s.order === 'idle' ? 140 : 0);
            return score(a) - score(b);
          });
        const nearestIdle = candidates[0];
        if (nearestIdle && Math.hypot(nearestIdle.x - midX, nearestIdle.y - midY) < 1400) {
          this.assignSquadToTrench(nearestIdle, seg);
          this.notify(`${nearestIdle.name} a caminho para cavar a trincheira.`, 'info');
        } else {
          this.notify('Traçado marcado! Envie soldados ou engenheiros para cavar a trincheira.', 'info');
        }
      }
    }

    return seg;
  }

  /** Lay a barbed-wire belt. When the trace sits in front of a friendly
   *  trench (within 85px, parallel-ish) it links to that trench as its
   *  obstacle line. Engineers/infantry build it under the same rules. */
  public placeWireLine(
    team: 'player' | 'enemy',
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ): WireSegment | null {
    const check = this.validateWireLine(team, x1, y1, x2, y2);
    if (!check.valid) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(check.reason || 'Traçado de arame inválido', 'warn');
      }
      return null;
    }
    this.economy[team].supply -= check.cost;
    const dx = check.x2 - check.x1;
    const dy = check.y2 - check.y1;
    const length = Math.max(1, Math.hypot(dx, dy));
    const midX = (check.x1 + check.x2) * 0.5;
    const midY = (check.y1 + check.y2) * 0.5;
    const guard = this.nearestTrenchPoint(team, midX, midY, 95);
    const wire: WireSegment = {
      id: this.uid(),
      team,
      x1: check.x1,
      y1: check.y1,
      x2: check.x2,
      y2: check.y2,
      length,
      normalX: -dy / length,
      normalY: dx / length,
      progress: 0,
      hp: 60,
      maxHp: 260,
      activeWorkers: 0,
      underFirePaused: false,
      trenchId: guard ? guard.seg.id : null,
    };
    this.wireSegments.push(wire);
    if (team === 'player') {
      tacticalAudio.playOrder();
      const sel = this.squads.filter(
        (s) => s.selected && s.team === 'player' && !s.surrendered && s.embarkedVehicleId === null
      );
      const crew =
        sel.length > 0
          ? sel
          : this.squads
              .filter(
                (s) =>
                  s.team === 'player' && !s.surrendered && s.embarkedVehicleId === null &&
                  s.soldiers.some((sol) => sol.state === 'alive')
              )
              .sort((a, b) => {
                const score = (s: Squad) =>
                  Math.hypot(s.x - midX, s.y - midY) -
                  (s.kind === 'engenharia' ? 260 : 0) -
                  (s.order === 'idle' ? 140 : 0);
                return score(a) - score(b);
              })
              .slice(0, 1);
      for (const sq of crew) this.assignSquadToWire(sq, wire);
      this.notify(
        guard
          ? 'Arame farpado à frente da trincheira — atacante enrosca lento e exposto. Engenheiros constroem/cortam.'
          : 'Traçado de arame marcado — engenheiros estendem a cerca.',
        'info'
      );
    }
    return wire;
  }

  /** One-click wire in front of the nearest finished friendly trench to the
   *  selected engineers (toward the enemy side), same paid trace. */
  public triggerEngineerWireFront() {
    const sq = this.squads.find(
      (s) => s.selected && s.team === 'player' && s.kind === 'engenharia' && s.embarkedVehicleId === null
    );
    if (!sq) return;
    const near = this.nearestTrenchPoint('player', sq.x, sq.y, 420);
    if (!near) {
      this.notify('Nenhuma trincheira pronta perto da Engenharia para proteger com arame.', 'warn');
      return;
    }
    const seg = near.seg;
    // Front = side facing the enemy base.
    const enemyBase = this.config.playerSide === 'west' ? this.eastBase : this.westBase;
    const midX = (seg.x1 + seg.x2) * 0.5;
    const midY = (seg.y1 + seg.y2) * 0.5;
    const side =
      Math.sign((enemyBase.x - midX) * seg.normalX + (enemyBase.y - midY) * seg.normalY) || 1;
    const off = 42 * side;
    const wire = this.placeWireLine(
      'player',
      seg.x1 + seg.normalX * off,
      seg.y1 + seg.normalY * off,
      seg.x2 + seg.normalX * off,
      seg.y2 + seg.normalY * off
    );
    if (wire) this.assignSquadToWire(sq, wire);
  }

  public assignSquadToWire(sq: Squad, wire: WireSegment) {
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
    sq.order = 'wire';
    sq.targetWireId = wire.id;
    sq.targetTrenchId = null;
    sq.targetBuildingId = null;
    sq.targetVehicleId = null;
    sq.trenchPath = [];
    sq.targetX = (wire.x1 + wire.x2) * 0.5;
    sq.targetY = (wire.y1 + wire.y2) * 0.5;
    sq.isRetreating = false;
    sq.speechText = 'Estendendo arame!';
    sq.speechTimer = 2.0;
  }

  public assignSquadToCutWire(sq: Squad, wire: WireSegment) {
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
    sq.order = 'cut_wire';
    sq.targetWireId = wire.id;
    sq.targetTrenchId = null;
    sq.targetBuildingId = null;
    sq.targetVehicleId = null;
    sq.trenchPath = [];
    sq.targetX = (wire.x1 + wire.x2) * 0.5;
    sq.targetY = (wire.y1 + wire.y2) * 0.5;
    sq.isRetreating = false;
    sq.speechText = 'Cortando o arame!';
    sq.speechTimer = 2.0;
  }

  public assignSquadToBuild(sq: Squad, b: Building) {
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
    sq.order = 'build';
    sq.targetBuildingId = b.id;
    sq.targetTrenchId = null;
    sq.targetWireId = null;
    sq.trenchPath = [];
    sq.targetVehicleId = null;
    sq.targetX = b.x;
    sq.targetY = b.y;
    sq.isRetreating = false;
    sq.speechText = 'Construindo obra!';
    sq.speechTimer = 2.0;
  }

  public assignSquadToDrain(sq: Squad, seg: TrenchSegment) {
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
    sq.order = 'drain';
    sq.targetTrenchId = seg.id;
    sq.targetWireId = null;
    sq.trenchPath = [];
    sq.targetBuildingId = null;
    sq.targetVehicleId = null;
    sq.targetX = (seg.x1 + seg.x2) * 0.5;
    sq.targetY = (seg.y1 + seg.y2) * 0.5;
    sq.isRetreating = false;
    sq.speechText = 'Drenando a trincheira!';
    sq.speechTimer = 2.0;
  }

  public assignSquadToTrench(sq: Squad, seg: TrenchSegment) {
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
    sq.order = 'dig';
    sq.targetTrenchId = seg.id;
    sq.targetWireId = null;
    sq.trenchPath = [];
    sq.targetBuildingId = null;
    sq.targetVehicleId = null;
    sq.targetX = (seg.x1 + seg.x2) * 0.5;
    sq.targetY = (seg.y1 + seg.y2) * 0.5;
    sq.isRetreating = false;
    sq.speechText = 'Cavando trincheira!';
    sq.speechTimer = 2.0;
  }

  public getTeamSquadUsage(team: 'player' | 'enemy'): { active: number; queued: number; total: number; cap: number } {
    const active = this.squads.filter((s) => s.team === team).length;
    const queued = this.buildings
      .filter((b) => b.team === team && b.kind === 'quartel')
      .reduce((acc, b) => acc + b.productionQueue.filter((q) => q.type === 'squad').length, 0);
    return { active, queued, total: active + queued, cap: MAX_SQUADS };
  }

  /** Manpower accounting (item 2): every man in the field, every vehicle
   *  crewman and every man already reserved in a production queue counts
   *  against the capacity of the operational barracks. Downed men still
   *  occupy their slot until they die or recover. */
  public getPersonnelUsage(team: 'player' | 'enemy'): {
    field: number;
    crew: number;
    queued: number;
    total: number;
    capacity: number;
    barracksOperational: number;
    barracksTotal: number;
    perBarracks: number;
    maxBarracks: number;
  } {
    const field = this.squads
      .filter((sq) => sq.team === team)
      .reduce((acc, sq) => acc + sq.soldiers.filter((sol) => sol.state !== 'dead').length, 0);
    const crew = this.vehicles
      .filter((v) => v.team === team)
      .reduce((acc, v) => acc + v.crew.length, 0);
    const queued = this.buildings
      .filter((b) => b.team === team)
      .reduce((acc, b) => acc + b.productionQueue.reduce((a, q) => a + q.personnel, 0), 0);
    const barracks = this.buildings.filter((b) => b.team === team && b.kind === 'quartel');
    const operational = barracks.filter((b) => b.progress >= 100).length;
    return {
      field,
      crew,
      queued,
      total: field + crew + queued,
      capacity: operational * SOLDIERS_PER_BARRACKS,
      barracksOperational: operational,
      barracksTotal: barracks.length,
      perBarracks: SOLDIERS_PER_BARRACKS,
      maxBarracks: MAX_BARRACKS,
    };
  }

  private personnelBlockReason(team: 'player' | 'enemy', needed: number, what: string): string | null {
    const u = this.getPersonnelUsage(team);
    if (u.barracksOperational === 0) {
      return `Sem Quartel operacional: não há homens para ${what}. Construa/conclua um Quartel primeiro.`;
    }
    if (u.total + needed > u.capacity) {
      return u.barracksTotal < u.maxBarracks
        ? `Efetivo no limite do Quartel (${u.total}/${u.capacity} homens). Construa um 2º Quartel (máx. ${u.maxBarracks}) para ${what}.`
        : `Efetivo máximo atingido (${u.total}/${u.capacity} homens nos ${u.barracksOperational} quartéis). Perdas liberam vagas para ${what}.`;
    }
    return null;
  }

  public queueSquad(team: 'player' | 'enemy', kind: SquadKind): boolean {
    const faction: FactionId | 'rebel' =
      kind === 'fpv_rebel' ? 'rebel' : team === 'player' ? this.config.playerFaction : this.config.enemyFaction;
    const tpl = getSquadTemplateForFaction(kind, faction);
    const econ = this.economy[team];
    const usage = this.getTeamSquadUsage(team);
    if (usage.total >= usage.cap) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`Teto de pelotões atingido (${usage.total}/${usage.cap}).`, 'warn');
      }
      return false;
    }

    const quartel = this.buildings
      .filter((b) => b.team === team && b.kind === 'quartel' && b.progress >= 100)
      .sort((a, b) => a.productionQueue.length - b.productionQueue.length)[0];

    if (!quartel) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Construa e conclua um Quartel de Infantaria primeiro.', 'warn');
      }
      return false;
    }
    if (quartel.productionQueue.length >= 5) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Fila de recrutamento do Quartel cheia (máx. 5).', 'warn');
      }
      return false;
    }
    const personnelBlock = this.personnelBlockReason(team, tpl.roles.length, `treinar ${tpl.name} (${tpl.roles.length} homens)`);
    if (personnelBlock) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(personnelBlock, 'warn');
      }
      return false;
    }
    if (econ.supply < tpl.costSupply || econ.food < tpl.costFood) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`Recursos insuficientes para ${tpl.name} (${tpl.costSupply} Sup / ${tpl.costFood} Alim).`, 'warn');
      }
      return false;
    }

    econ.supply -= tpl.costSupply;
    econ.food -= tpl.costFood;
    const speedFactor = team === 'player' && this.config.philosophy === 'economica' ? 1.08 : 1.0;
    const time = tpl.buildTime * speedFactor;

    quartel.productionQueue.push({
      type: 'squad',
      key: kind,
      label: tpl.name,
      remaining: time,
      total: time,
      personnel: tpl.roles.length,
    });

    if (team === 'player') {
      tacticalAudio.playClick();
    }
    return true;
  }

  public queueVehicle(team: 'player' | 'enemy', vehicleId: string): boolean {
    const factionId = team === 'player' ? this.config.playerFaction : this.config.enemyFaction;
    const spec = FACTIONS[factionId].vehicles.find((v) => v.id === vehicleId);
    if (!spec) return false;

    const activeVeh = this.vehicles.filter((v) => v.team === team).length;
    const queuedVeh = this.buildings
      .filter((b) => b.team === team && b.kind === 'oficina')
      .reduce((acc, b) => acc + b.productionQueue.filter((q) => q.type === 'vehicle').length, 0);
    if (activeVeh + queuedVeh >= MAX_VEHICLES) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`Teto de blindados atingido (${MAX_VEHICLES}/${MAX_VEHICLES}).`, 'warn');
      }
      return false;
    }

    const oficina = this.buildings
      .filter((b) => b.team === team && b.kind === 'oficina' && b.progress >= 100)
      .sort((a, b) => a.productionQueue.length - b.productionQueue.length)[0];

    if (!oficina) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Oficina Blindada operacional necessária (requer Quartel + Fábrica).', 'warn');
      }
      return false;
    }
    if (oficina.productionQueue.length >= 4) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Fila da Oficina cheia.', 'warn');
      }
      return false;
    }
    // Item 2: a vehicle is not a robot — its crew is drawn from the
    // barracks and occupies personnel slots. No men, no vehicle.
    const crewNeeded = vehicleCrewSize(spec);
    const crewBlock = this.personnelBlockReason(team, crewNeeded, `tripular o ${spec.name} (${crewNeeded} homens)`);
    if (crewBlock) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(crewBlock, 'warn');
      }
      return false;
    }
    const econ = this.economy[team];
    if (econ.supply < spec.costSupply || econ.fuel < spec.costFuel) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`Falta Supply (${spec.costSupply}) ou Combustível (${spec.costFuel}) para ${spec.name}.`, 'warn');
      }
      return false;
    }

    econ.supply -= spec.costSupply;
    econ.fuel -= spec.costFuel;
    oficina.productionQueue.push({
      type: 'vehicle',
      key: vehicleId,
      label: spec.name,
      remaining: spec.buildTime,
      total: spec.buildTime,
      personnel: crewNeeded,
    });
    if (team === 'player') tacticalAudio.playClick();
    return true;
  }

  public callAircraft(team: 'player' | 'enemy', aircraftId: string, targetX: number, targetY: number): boolean {
    const hasHeliponto = this.buildings.some(
      (b) => b.team === team && (b.kind === 'heliponto' || b.kind === 'pista') && b.progress >= 100
    );
    if (!hasHeliponto) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Construa um Heliponto & Pista Tática para liberar apoio aéreo.', 'warn');
      }
      return false;
    }

    const factionId = team === 'player' ? this.config.playerFaction : this.config.enemyFaction;
    const spec = FACTIONS[factionId].aircraft.find((a) => a.id === aircraftId);
    if (!spec) return false;

    const cd = this.airCooldowns[team][aircraftId] ?? 0;
    if (cd > 0) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`${spec.name} em recarga (${Math.ceil(cd)}s).`, 'warn');
      }
      return false;
    }

    const econ = this.economy[team];
    if (econ.supply < spec.costSupply || econ.fuel < spec.costFuel) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`Recursos insuficientes para chamar ${spec.name}.`, 'warn');
      }
      return false;
    }

    econ.supply -= spec.costSupply;
    econ.fuel -= spec.costFuel;

    const hasPista = this.buildings.some((b) => b.team === team && b.kind === 'pista' && b.progress >= 100);
    this.airCooldowns[team][aircraftId] = hasPista ? spec.cooldown * 0.7 : spec.cooldown;

    const fromLeft = team === 'player' ? this.config.playerSide === 'west' : this.config.playerSide === 'east';
    const startX = fromLeft ? -160 : WORLD_WIDTH + 160;
    const endX = fromLeft ? WORLD_WIDTH + 220 : -220;
    const startY = Math.max(200, Math.min(WORLD_HEIGHT - 200, targetY + (Math.random() - 0.5) * 400));
    const endY = Math.max(200, Math.min(WORLD_HEIGHT - 200, targetY + (Math.random() - 0.5) * 400));

    this.aircraft.push({
      id: this.uid(),
      team,
      faction: factionId,
      spec,
      x: startX,
      y: startY,
      startX,
      startY,
      targetX,
      targetY,
      endX,
      endY,
      angle: Math.atan2(targetY - startY, targetX - startX),
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      payloadDelivered: false,
      progress: 0,
      alive: true,
    });

    if (team === 'player') {
      tacticalAudio.playOrder();
      this.notify(`${spec.name} em rota para coordenadas (${Math.round(targetX)}, ${Math.round(targetY)}).`, 'info');
    }
    return true;
  }

  public callNationSupplyDrop(team: 'player' | 'enemy'): boolean {
    const econ = this.economy[team];
    if (econ.nationDropsUsed >= econ.nationDropMax) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Teto de suprimentos de emergência da nação atingido (3/3).', 'warn');
      }
      return false;
    }
    if (econ.nationDropCooldown > 0) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify(`Aguarde ${Math.ceil(econ.nationDropCooldown)}s para próximo comboio nacional.`, 'warn');
      }
      return false;
    }
    // Emergency conversion, deliberately worse than it was (40 food -> 170
    // supply every 55s let the player dump starting food for +340 supply in
    // the first minute, a rush the AI never mirrors): now 60 -> 120 every
    // 90s, still a real lifeline at 2:1 vs the factory's 1:1 over time.
    if (econ.food < 60) {
      if (team === 'player') {
        tacticalAudio.playError();
        this.notify('Requer 60 de Alimento para requisitar carga aérea nacional.', 'warn');
      }
      return false;
    }

    econ.food -= 60;
    econ.supply = Math.min(econ.maxSupply, econ.supply + 120);
    econ.nationDropsUsed++;
    econ.nationDropCooldown = 90;
    if (team === 'player') {
      tacticalAudio.playAlert();
      this.notify(`Suprimento nacional entregue (+120 Supply). Restam ${econ.nationDropMax - econ.nationDropsUsed}.`, 'success');
    }
    return true;
  }

  public negotiateRebels(): boolean {
    if (this.config.philosophy === 'implacavel') {
      tacticalAudio.playError();
      this.notify('Doutrina Implacável bloqueia negociações com rebeldes.', 'warn');
      return false;
    }
    if (this.rebelDiplomacy.relation === 'allied') {
      this.notify('Rebeldes já operam como aliados táticos.', 'info');
      return false;
    }
    if (this.rebelDiplomacy.bribeCooldown > 0) {
      tacticalAudio.playError();
      this.notify(`Canal diplomático em espera (${Math.ceil(this.rebelDiplomacy.bribeCooldown)}s).`, 'warn');
      return false;
    }

    const discount = this.config.philosophy === 'humanitaria' ? 0.7 : 1.0;
    const costSupply = Math.round(130 * discount);
    const costFood = Math.round(60 * discount);

    if (this.economy.player.supply < costSupply || this.economy.player.food < costFood) {
      tacticalAudio.playError();
      this.notify(`Acordo requer ${costSupply} Supply e ${costFood} Alimento.`, 'warn');
      return false;
    }

    this.economy.player.supply -= costSupply;
    this.economy.player.food -= costFood;
    this.rebelDiplomacy.bribeCooldown = 25;
    this.rebelDiplomacy.trust = Math.min(100, this.rebelDiplomacy.trust + 45);

    if (this.rebelDiplomacy.trust >= 90) {
      this.rebelDiplomacy.relation = 'allied';
      this.notify('Aliança Rebelde firmada! Guerrilheiros agora defendem suas posições.', 'success');
    } else if (this.rebelDiplomacy.trust >= 45) {
      this.rebelDiplomacy.relation = 'truce';
      this.notify('Trégua com Rebeldes! Eles não abrirão fogo contra suas tropas.', 'success');
    }
    tacticalAudio.playOrder();
    return true;
  }

  public spawnStressSquads(count = 20) {
    const pBase = this.config.playerSide === 'west' ? this.westBase : this.eastBase;
    const dir = this.config.playerSide === 'west' ? 1 : -1;
    for (let i = 0; i < count; i++) {
      const col = i % 5;
      const row = Math.floor(i / 5);
      const sx = pBase.x + dir * (220 + col * 85);
      const sy = pBase.y - 260 + row * 95;
      this.spawnSquad('player', i % 4 === 0 ? 'morteiros' : 'fuzileiros', sx, sy);
    }
    this.notify(`Reforço de estresse implantado (+${count * 10} soldados ativos).`, 'info');
  }

  public spawnSquad(team: TeamId, kind: SquadKind, x: number, y: number, rallyX?: number, rallyY?: number): Squad {
    const faction: FactionId | 'rebel' =
      kind === 'fpv_rebel' ? 'rebel' : team === 'player' ? this.config.playerFaction : this.config.enemyFaction;
    const tpl = getSquadTemplateForFaction(kind, faction);
    return this.spawnCustomSquad(team, faction, kind, tpl.name, x, y, tpl.roles, 300, rallyX, rallyY);
  }

  private spawnCustomSquad(
    team: TeamId,
    faction: FactionId | 'rebel',
    kind: SquadKind,
    name: string,
    x: number,
    y: number,
    roles: SoldierRole[],
    alertRadius: number,
    rallyX?: number,
    rallyY?: number,
    forcedRanks?: VeterancyRank[]
  ): Squad {
    const squadId = this.uid();
    const usedNames = new Set<string>();
    const soldiers: Soldier[] = roles.map((role, idx) => {
      const stats = ROLE_STATS[role];
      const profile = createUniqueSoldierProfile(faction, role, forcedRanks?.[idx], idx, usedNames);
      usedNames.add(profile.name);
      const maxMag =
        role === 'mg'
          ? 28
          : role === 'sniper'
          ? 5
          : role === 'rocket' || role === 'manpads' || role === 'rebelde_rpg' || role === 'rebelde_aa' || role === 'morteiro' || role === 'fpv'
          ? 1
          : role === 'granadeiro'
          ? 6
          : 12;
      const cols = Math.min(4, Math.max(2, Math.ceil(roles.length / 2)));
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const stagger = row % 2 === 1 ? 8 : -4;
      const ox = (col - (cols - 1) / 2) * 19 + stagger + (Math.random() - 0.5) * 9;
      const oy = (row - 0.5) * 18 + (Math.random() - 0.5) * 8;
      const baseAngle = team === 'enemy' ? Math.PI : 0;
      return {
        id: this.uid(),
        squadId,
        team,
        role,
        name: profile.name,
        rank: profile.rank,
        xp: profile.xp,
        moral: profile.moral,
        accuracy: profile.accuracy,
        courage: profile.courage,
        trait: profile.trait,
        bio: createSoldierBio(faction, role, profile.rank, profile.name, profile.trait),
        record: emptyRecord(),
        skinTone: profile.skinTone,
        helmetVariant: profile.helmetVariant,
        packVariant: profile.packVariant,
        action: 'idle',
        recoilTimer: 0,
        reloadTimer: 0,
        ammoInMag: maxMag,
        maxMag,
        workAnimPhase: Math.random() * Math.PI * 2,
        dragTargetId: null,
        x: x + ox,
        y: y + oy,
        vx: 0,
        vy: 0,
        angle: baseAngle + (Math.random() - 0.5) * 0.5,
        hp: stats.hp,
        maxHp: stats.hp,
        state: 'alive',
        downedTimer: 0,
        inCover: false,
        directionalCover: 0,
        trenchFlood: 0,
        inTrench: false,
        floodExposure: 0,
        inCrater: false,
        craterDepth: 0,
        inWire: false,
        mudDepth: 0,
        bombardmentTimer: 0,
        bombardmentIntensity: 0,
        suppressed: 0,
        crouched: false,
        brokenTimer: 0,
        fallBackTimer: 0,
        fallBackCooldown: 0,
        evacPatientId: null,
        evacTargetX: null,
        evacTargetY: null,
        coverTargetX: null,
        coverTargetY: null,
        coverDecisionTimer: idx * 0.07, // stagger cover decisions across the squad
        fireCooldown: Math.random() * 0.5,
        walkPhase: Math.random() * Math.PI * 2,
        heightScale: 0.92 + Math.random() * 0.16, // variação individual de altura (item 4)
        colorJitter: (Math.random() - 0.5) * 0.12,
        healingTargetId: null,
        droneStock: role === 'fpv' ? (faction === 'china' ? 4 : 3) : 0,
        droneRecharge: 0,
        grenadeTimer: 0,
        grenadeCooldown: 6 + Math.random() * 14,
        jumpTimer: 0,
        wasInTrench: false,
        wasInWire: false,
      };
    });

    const hasRally = rallyX !== undefined && rallyY !== undefined;
    // Fan successive rally arrivals into slots around the rally point
    let rallySlotX = rallyX ?? x;
    let rallySlotY = rallyY ?? y;
    if (hasRally) {
      const near = this.squads.filter(
        (o) => o.team === team && Math.hypot(o.targetX - rallyX, o.targetY - rallyY) < 190
      ).length;
      if (near > 0) {
        const ring = Math.floor((near - 1) / 6) + 1;
        const a = ((near - 1) % 6) * (Math.PI / 3) + ring * 0.5;
        rallySlotX = Math.max(50, Math.min(WORLD_WIDTH - 50, rallyX + Math.cos(a) * 58 * ring));
        rallySlotY = Math.max(50, Math.min(WORLD_HEIGHT - 50, rallyY + Math.sin(a) * 52 * ring));
      }
    }
    const baseMoral = team === 'player' && this.config.philosophy === 'implacavel' ? 90 : 100;

    const squad: Squad = {
      id: squadId,
      team,
      faction,
      kind,
      name,
      soldiers,
      x,
      y,
      targetX: hasRally ? rallySlotX : x,
      targetY: hasRally ? rallySlotY : y,
      order: hasRally ? 'attack_move' : 'idle',
      stance: 'agressiva',
      moral: baseMoral,
      ammo: 100,
      maxAmmo: 100,
      ammoLowWarned: false,
      ammoEmptyWarned: false,
      xp: 0,
      veterancy: 0,
      selected: false,
      garrisonId: null,
      garrisonTransition: 'none',
      garrisonDoorX: x,
      garrisonDoorY: y,
      garrisonTransitionTimer: 0,
      garrisonQueue: [],
      garrisonDoorCooldown: 0,
      embarkedVehicleId: null,
      smokeCooldown: 0,
      digProgress: 0,
      targetBuildingId: null,
      targetTrenchId: null,
      targetWireId: null,
      trenchPath: [],
      trenchPathIdx: 0,
      targetVehicleId: null,
      homePostX: x,
      homePostY: y,
      alertRadius,
      isRetreating: false,
      surrendered: false,
      prisonerOwner: null,
      prisonerEscapeTimer: 0,
      prisonerRewarded: false,
      surrenderCheckTimer: Math.random() * 0.5,
      speechText: null,
      speechTimer: 0,
    };

    this.squads.push(squad);
    return squad;
  }

  /** Crew drawn from the barracks: named men with duties and biographies,
   *  generated the moment the vehicle rolls out (their slots were reserved
   *  when the vehicle was queued). */
  private makeCrew(faction: FactionId | 'rebel', spec: VehicleSpec) {
    const used = new Set<string>();
    return crewDuties(spec).map((duty, i) => {
      const profile = createUniqueSoldierProfile(faction, 'fuzileiro', i === 0 ? 'veterano' : undefined, i, used);
      used.add(profile.name);
      return {
        name: profile.name,
        duty,
        bio: createSoldierBio(faction, 'fuzileiro', profile.rank, profile.name, profile.trait),
      };
    });
  }

  public spawnVehicle(team: 'player' | 'enemy', spec: VehicleSpec, x: number, y: number, rallyX?: number, rallyY?: number): Vehicle {
    const faction = team === 'player' ? this.config.playerFaction : this.config.enemyFaction;
    // Fan successive vehicles around the rally instead of stacking on it
    let destX = rallyX ?? x;
    let destY = rallyY ?? y;
    if (rallyX !== undefined && rallyY !== undefined) {
      const near = this.vehicles.filter(
        (o) => o.team === team && Math.hypot(o.targetX - rallyX, o.targetY - rallyY) < 95
      ).length;
      if (near > 0) {
        const a = near * 1.05;
        destX = Math.max(50, Math.min(WORLD_WIDTH - 50, rallyX + Math.cos(a) * (66 + Math.floor(near / 6) * 44)));
        destY = Math.max(50, Math.min(WORLD_HEIGHT - 50, rallyY + Math.sin(a) * (60 + Math.floor(near / 6) * 40)));
      }
    }
    const v: Vehicle = {
      id: this.uid(),
      team,
      faction,
      spec,
      x,
      y,
      angle: team === 'enemy' ? Math.PI : 0,
      turretAngle: team === 'enemy' ? Math.PI : 0,
      targetX: destX,
      targetY: destY,
      hp: spec.maxHp,
      fuel: spec.fuelCapacity,
      fuelLowWarned: false,
      fuelEmptyWarned: false,
      selected: false,
      passengerSquadIds: [],
      fireCooldown: 0,
      isMoving: rallyX !== undefined,
      inWater: false,
      xp: 0,
      veterancy: 0,
      order: rallyX !== undefined ? 'attack_move' : 'idle',
      callsign: vehicleCallsign(faction, this.nextId),
      crew: this.makeCrew(faction, spec),
      crewRequired: vehicleCrewSize(spec),
      record: emptyRecord(),
      commissionedAt: this.time,
    };
    this.vehicles.push(v);
    return v;
  }

  // Player selection & commands
  public clearSelection() {
    for (const s of this.squads) s.selected = false;
    for (const v of this.vehicles) v.selected = false;
    for (const b of this.buildings) b.selected = false;
  }

  public selectSquadById(id: number, additive = false) {
    if (!additive) this.clearSelection();
    const sq = this.squads.find((s) => s.id === id && s.team === 'player');
    if (sq) {
      sq.selected = true;
      tacticalAudio.playClick();
    }
  }

  public selectVehicleById(id: number, additive = false) {
    if (!additive) this.clearSelection();
    const veh = this.vehicles.find((v) => v.id === id && v.team === 'player');
    if (veh) {
      veh.selected = true;
      tacticalAudio.playClick();
    }
  }

  /** Item 1: click anything — soldier, vehicle/tank, military building or
   *  urban block, any team — and get its sheet. Honest fog: non-player
   *  entities only inspect while currently visible (allied rebels count as
   *  visible, same rule as the renderer); urban blocks are terrain. */
  public inspectAt(wx: number, wy: number): InspectTarget | null {
    const visible = (team: TeamId, x: number, y: number) =>
      team === 'player' ||
      (team === 'rebel' && this.rebelDiplomacy.relation === 'allied') ||
      this.isVisibleTo('player', x, y);

    // 1) Nearest soldier (the man himself, not just his squad)
    let bestSoldier: InspectTarget | null = null;
    let bestD = 30;
    for (const sq of this.squads) {
      if (sq.embarkedVehicleId !== null || !visible(sq.team, sq.x, sq.y)) continue;
      for (const sol of sq.soldiers) {
        if (sol.state === 'dead') continue;
        const d = Math.hypot(sol.x - wx, sol.y - wy);
        if (d < bestD) {
          bestD = d;
          bestSoldier = { kind: 'soldier', id: sol.id, squadId: sq.id };
        }
      }
    }
    if (bestSoldier) {
      this.inspected = bestSoldier;
      return bestSoldier;
    }

    // 2) Vehicle / tank
    let bestVehicle: InspectTarget | null = null;
    bestD = 40;
    for (const v of this.vehicles) {
      if (!visible(v.team, v.x, v.y)) continue;
      const d = Math.hypot(v.x - wx, v.y - wy);
      if (d < bestD) {
        bestD = d;
        bestVehicle = { kind: 'vehicle', id: v.id };
      }
    }
    if (bestVehicle) {
      this.inspected = bestVehicle;
      return bestVehicle;
    }

    // 3) Military building (smallest footprint wins on overlap)
    let bestBuilding: InspectTarget | null = null;
    let bestArea = Infinity;
    for (const b of this.buildings) {
      if (!visible(b.team, b.x, b.y)) continue;
      if (Math.abs(wx - b.x) <= b.width * 0.55 && Math.abs(wy - b.y) <= b.height * 0.55) {
        const area = b.width * b.height;
        if (area < bestArea) {
          bestArea = area;
          bestBuilding = { kind: 'building', id: b.id };
        }
      }
    }
    if (bestBuilding) {
      this.inspected = bestBuilding;
      return bestBuilding;
    }

    // 4) Urban block
    for (const ub of this.urbanBuildings) {
      if (Math.abs(wx - ub.x) <= ub.width * 0.55 && Math.abs(wy - ub.y) <= ub.height * 0.55) {
        this.inspected = { kind: 'urban', id: ub.id };
        return this.inspected;
      }
    }

    this.inspected = null;
    return null;
  }

  public selectInBox(x1: number, y1: number, x2: number, y2: number, additive: boolean) {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    const isClick = maxX - minX < 14 && maxY - minY < 14;

    if (!additive) this.clearSelection();

    let hitAnything = false;

    if (isClick) {
      const cx = (x1 + x2) * 0.5;
      const cy = (y1 + y2) * 0.5;
      // Item 1: every click also opens the inspected sheet (enemy/rebel/
      // urban included); player entities additionally get selected below.
      this.inspectAt(cx, cy);

      // Priority 1: Player vehicles
      for (const v of this.vehicles) {
        if (v.team !== 'player') continue;
        if (Math.hypot(v.x - cx, v.y - cy) <= 28) {
          v.selected = true;
          hitAnything = true;
          break;
        }
      }
      // Priority 2: Player squads
      if (!hitAnything) {
        let bestSq: Squad | null = null;
        let bestD = 42;
        for (const s of this.squads) {
          if (s.team !== 'player' || s.embarkedVehicleId !== null) continue;
          const d = Math.hypot(s.x - cx, s.y - cy);
          if (d < bestD) {
            bestD = d;
            bestSq = s;
          }
        }
        if (bestSq) {
          bestSq.selected = true;
          hitAnything = true;
        }
      }
      // Priority 3: Player buildings
      if (!hitAnything) {
        for (const b of this.buildings) {
          if (b.team !== 'player') continue;
          if (Math.abs(cx - b.x) <= b.width * 0.55 && Math.abs(cy - b.y) <= b.height * 0.55) {
            b.selected = true;
            hitAnything = true;
            break;
          }
        }
      }
    } else {
      this.inspected = null; // drag-select is a command gesture, not inspection
      for (const s of this.squads) {
        if (s.team !== 'player' || s.embarkedVehicleId !== null) continue;
        if (s.x >= minX && s.x <= maxX && s.y >= minY && s.y <= maxY) {
          s.selected = true;
          hitAnything = true;
        }
      }
      for (const v of this.vehicles) {
        if (v.team !== 'player') continue;
        if (v.x >= minX && v.x <= maxX && v.y >= minY && v.y <= maxY) {
          v.selected = true;
          hitAnything = true;
        }
      }
    }

    if (hitAnything) tacticalAudio.playClick();
  }

  public issueRightClickOrder(wx: number, wy: number, attackMove = false) {
    const selSquads = this.squads.filter((s) => s.selected && s.team === 'player');
    const selVehicles = this.vehicles.filter((v) => v.selected && v.team === 'player');
    const selBuildings = this.buildings.filter((b) => b.selected && b.team === 'player');

    if (selSquads.length === 0 && selVehicles.length === 0 && selBuildings.length > 0) {
      for (const b of selBuildings) {
        b.rallyX = Math.max(60, Math.min(WORLD_WIDTH - 60, wx));
        b.rallyY = Math.max(60, Math.min(WORLD_HEIGHT - 60, wy));
      }
      tacticalAudio.playOrder();
      this.spawnPing(wx, wy, '#e0b83a');
      return;
    }

    if (selSquads.length === 0 && selVehicles.length === 0) return;

    // Check if right-clicked a friendly transport vehicle to embark!
    const targetTransport = this.vehicles.find(
      (v) =>
        v.team === 'player' &&
        v.spec.capacity > 0 &&
        v.passengerSquadIds.length < v.spec.capacity &&
        Math.hypot(v.x - wx, v.y - wy) < 34
    );

    if (targetTransport && selSquads.length > 0) {
      const sq = selSquads[0];
      if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
      sq.order = 'embark';
      sq.targetVehicleId = targetTransport.id;
      sq.targetBuildingId = null;
      sq.speechText = 'Embarcando!';
      sq.speechTimer = 2.0;
      tacticalAudio.playOrder();
      this.spawnPing(targetTransport.x, targetTransport.y, '#38bdf8');
      return;
    }

    // Check if right-clicked an unfinished friendly building to construct it!
    const unfinishedBuilding = this.buildings.find(
      (b) =>
        b.team === 'player' &&
        b.progress < 100 &&
        Math.abs(wx - b.x) <= b.width * 0.65 &&
        Math.abs(wy - b.y) <= b.height * 0.65
    );
    if (unfinishedBuilding && selSquads.length > 0 && !attackMove) {
      for (const sq of selSquads) {
        this.assignSquadToBuild(sq, unfinishedBuilding);
      }
      tacticalAudio.playOrder();
      this.spawnPing(unfinishedBuilding.x, unfinishedBuilding.y, '#f59e0b');
      return;
    }

    // Right-clicked barbed wire: own unfinished -> build it; any finished
    // belt + engineers selected -> cut/remove it (enemy belt blocking the
    // assault, or own belt in the way). Non-engineers just move there.
    const clickedWire = this.wireSegments.find(
      (w) => this.pointToSegmentInfo(wx, wy, w.x1, w.y1, w.x2, w.y2).dist <= 22
    );
    if (clickedWire && selSquads.length > 0 && !attackMove) {
      const engineers = selSquads.filter((sq) => sq.kind === 'engenharia');
      if (clickedWire.team === 'player' && clickedWire.progress < 100) {
        for (const sq of selSquads) this.assignSquadToWire(sq, clickedWire);
        tacticalAudio.playOrder();
        this.spawnPing(wx, wy, '#c8cfc9');
        return;
      }
      if (engineers.length > 0) {
        for (const sq of engineers) this.assignSquadToCutWire(sq, clickedWire);
        this.notify(
          clickedWire.team === 'player'
            ? 'Engenharia removendo o arame.'
            : 'Engenharia cortando o arame inimigo — cobertura para eles!',
          'info'
        );
        tacticalAudio.playOrder();
        this.spawnPing(wx, wy, '#e8b34b');
        return;
      }
      this.notify('Arame farpado: só a Engenharia corta. Infantaria enrosca lenta e exposta.', 'warn');
    }

    // Check if right-clicked a drawn trench segment (unfinished -> dig, completed -> man the trench)
    const clickedTrench = this.trenchSegments.find(
      (seg) =>
        seg.team === 'player' &&
        this.pointToSegmentInfo(wx, wy, seg.x1, seg.y1, seg.x2, seg.y2).dist <= 26
    );
    if (clickedTrench && selSquads.length > 0 && !attackMove) {
      if (clickedTrench.progress < 100) {
        for (const sq of selSquads) {
          this.assignSquadToTrench(sq, clickedTrench);
        }
        tacticalAudio.playOrder();
        this.spawnPing((clickedTrench.x1 + clickedTrench.x2) * 0.5, (clickedTrench.y1 + clickedTrench.y2) * 0.5, '#d97706');
        return;
      }
      // Flooded finished trench + engineers selected = drain order for the
      // engineers; everyone else still mans the line.
      if (clickedTrench.flood > 0.15 && selSquads.some((sq) => sq.kind === 'engenharia')) {
        for (const sq of selSquads) {
          if (sq.kind === 'engenharia') this.assignSquadToDrain(sq, clickedTrench);
        }
        const others = selSquads.filter((sq) => sq.kind !== 'engenharia');
        others.forEach((sq, i) => {
          const t = others.length <= 1 ? 0.5 : 0.16 + 0.68 * (i / (others.length - 1));
          this.orderSquadMove(
            sq,
            clickedTrench.x1 + (clickedTrench.x2 - clickedTrench.x1) * t,
            clickedTrench.y1 + (clickedTrench.y2 - clickedTrench.y1) * t
          );
          sq.targetTrenchId = clickedTrench.id;
          sq.targetVehicleId = null;
        });
        tacticalAudio.playOrder();
        this.spawnPing(wx, wy, '#7fa6b8');
        return;
      }
      selSquads.forEach((sq, i) => {
        // Spread along the trench line so squads man separate stretches;
        // if already on the connected system they walk the network under cover.
        const t = selSquads.length <= 1 ? 0.5 : 0.16 + 0.68 * (i / (selSquads.length - 1));
        this.orderSquadMove(
          sq,
          clickedTrench.x1 + (clickedTrench.x2 - clickedTrench.x1) * t,
          clickedTrench.y1 + (clickedTrench.y2 - clickedTrench.y1) * t
        );
        sq.targetTrenchId = clickedTrench.id;
        sq.targetVehicleId = null;
      });
      tacticalAudio.playOrder();
      this.spawnPing(wx, wy, '#4ade80');
      return;
    }

    // Check if right-clicked an urban building to garrison via its doorway!
    const targetUrban = this.urbanBuildings.find(
      (ub) =>
        ub.kind !== 'praca' &&
        ub.damageState !== 'ruina' &&
        ub.garrisonSquadIds.length === 0 &&
        Math.abs(wx - ub.x) <= ub.width * 0.55 &&
        Math.abs(wy - ub.y) <= ub.height * 0.55
    );

    if (targetUrban && selSquads.length > 0 && !attackMove) {
      const sq = selSquads[0];
      if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
      const doorX = targetUrban.x;
      const doorY = targetUrban.y + targetUrban.height * 0.5 + 12;
      sq.order = 'garrison';
      sq.targetBuildingId = targetUrban.id;
      sq.targetTrenchId = null;
      sq.garrisonDoorX = doorX;
      sq.garrisonDoorY = doorY;
      sq.garrisonTransition = 'none';
      sq.targetX = doorX;
      sq.targetY = doorY;
      sq.speechText = 'Entrando pela porta!';
      sq.speechTimer = 2.2;
      tacticalAudio.playOrder();
      this.spawnPing(doorX, doorY, '#60a5fa');
      return;
    }

    // Formation spread: oriented grid (front row toward the destination)
    // with fixed 68m slots, so N squads/vehicles never stack on one rally.
    const total = selSquads.length + selVehicles.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(total)));
    const rows = Math.max(1, Math.ceil(total / cols));
    const spacing = 68;
    const centroidX =
      [...selSquads, ...selVehicles].reduce((acc, u) => acc + u.x, 0) / Math.max(1, total);
    const centroidY =
      [...selSquads, ...selVehicles].reduce((acc, u) => acc + u.y, 0) / Math.max(1, total);
    const dirAngle = Math.atan2(wy - centroidY, wx - centroidX);
    const dirX = Math.cos(dirAngle);
    const dirY = Math.sin(dirAngle);
    const slot = (idx: number) => {
      if (total <= 1) return { x: wx, y: wy };
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const lateral = (col - (cols - 1) / 2) * spacing;
      const longitudinal = ((rows - 1) / 2 - row) * spacing; // row 0 = front
      return {
        x: Math.max(50, Math.min(WORLD_WIDTH - 50, wx + dirX * longitudinal - dirY * lateral)),
        y: Math.max(50, Math.min(WORLD_HEIGHT - 50, wy + dirY * longitudinal + dirX * lateral)),
      };
    };
    let idx = 0;

    for (const sq of selSquads) {
      const dest = slot(idx++);
      this.orderSquadMove(sq, dest.x, dest.y, attackMove);
      sq.targetTrenchId = null;
      sq.targetVehicleId = null;
      sq.isRetreating = false;
    }

    for (const v of selVehicles) {
      const dest = slot(idx++);
      v.targetX = dest.x;
      v.targetY = dest.y;
      v.order = attackMove ? 'attack_move' : 'move';
      v.isMoving = true;
    }

    tacticalAudio.playOrder();
    this.spawnPing(wx, wy, attackMove ? '#ef4444' : '#4ade80');
  }

  public setSelectedStance(stance: Stance) {
    for (const s of this.squads) {
      if (s.selected && s.team === 'player') {
        s.stance = stance;
        s.speechText =
          stance === 'agressiva' ? 'Fogo livre!' : stance === 'defensiva' ? 'Manter posição' : 'Furtivo';
        s.speechTimer = 1.8;
      }
    }
    tacticalAudio.playClick();
  }

  public triggerSelectedSmoke() {
    let used = false;
    for (const s of this.squads) {
      if (s.selected && s.team === 'player' && s.smokeCooldown <= 0 && s.embarkedVehicleId === null) {
        s.smokeCooldown = 28;
        this.smokes.push({
          x: s.x,
          y: s.y,
          radius: 92,
          life: 11,
          maxLife: 11,
        });
        s.speechText = 'Fumaça lançada!';
        s.speechTimer = 2.0;
        used = true;
      }
    }
    if (used) tacticalAudio.playOrder();
  }

  public triggerSelectedUngarrisonOrDisembark() {
    for (const s of this.squads) {
      if (s.selected && s.team === 'player' && s.garrisonId !== null) {
        this.ungarrisonSquad(s);
      }
    }
    for (const v of this.vehicles) {
      if (v.selected && v.team === 'player' && v.passengerSquadIds.length > 0) {
        this.disembarkVehicle(v);
      }
    }
    tacticalAudio.playOrder();
  }

  public triggerEngineerDigTrench() {
    for (const s of this.squads) {
      if (s.selected && s.team === 'player' && s.kind === 'engenharia' && s.embarkedVehicleId === null) {
        const seg = this.placeTrenchLine('player', s.x - 45, s.y, s.x + 45, s.y);
        if (seg) {
          this.assignSquadToTrench(s, seg);
        }
        return;
      }
    }
  }

  // Leaving a building is a file through the door, one man at a time:
  // the queue waits inside, the head crosses, the rest shuffle up. Only
  // surrender / a collapsed building scatter instantly (instant=true).
  private ungarrisonSquad(sq: Squad, instant = false) {
    if (sq.garrisonId === null) return;
    const ub = this.urbanBuildings.find((u) => u.id === sq.garrisonId);
    if (ub) {
      ub.garrisonSquadIds = ub.garrisonSquadIds.filter((id) => id !== sq.id);
      const doorX = ub.x;
      const doorY = ub.y + ub.height * 0.5 + 10;
      const exitY = doorY + 22;
      sq.x = doorX;
      sq.y = exitY;
      sq.targetX = doorX;
      sq.targetY = exitY + 10;
      sq.garrisonDoorX = doorX;
      sq.garrisonDoorY = doorY;
      if (instant) {
        sq.garrisonTransition = 'exiting';
        sq.garrisonTransitionTimer = 0.6;
        sq.garrisonQueue = [];
        for (let i = 0; i < sq.soldiers.length; i++) {
          if (sq.soldiers[i].state === 'alive') {
            sq.soldiers[i].x = doorX + ((i % 3) - 1) * 7;
            sq.soldiers[i].y = doorY + i * 2.5;
            sq.soldiers[i].action = 'exiting';
          }
        }
      } else {
        // Nearest the door leaves first; everyone keeps his interior slot
        // until his turn, so nobody stacks on the threshold.
        sq.garrisonQueue = sq.soldiers
          .filter((sol) => sol.state === 'alive')
          .sort((a, b) => Math.hypot(a.x - doorX, a.y - doorY) - Math.hypot(b.x - doorX, b.y - doorY))
          .map((sol) => sol.id);
        sq.garrisonTransition = 'exiting';
        sq.garrisonTransitionTimer = 0;
        sq.garrisonDoorCooldown = 0;
        for (const sol of sq.soldiers) {
          if (sol.state === 'alive') sol.action = 'exiting';
        }
      }
    }
    sq.garrisonId = null;
    sq.order = 'idle';
  }

  private disembarkVehicle(v: Vehicle) {
    if (v.inWater) {
      this.notify('Aguarde o blindado sair da água para desembarcar o pelotão.', 'warn');
      return;
    }
    for (const sqId of v.passengerSquadIds) {
      const sq = this.squads.find((s) => s.id === sqId);
      if (!sq) continue;
      sq.embarkedVehicleId = null;
      const dropX = v.x - Math.cos(v.angle) * 42;
      const dropY = v.y - Math.sin(v.angle) * 42;
      sq.x = dropX;
      sq.y = dropY;
      sq.targetX = dropX;
      sq.targetY = dropY;
      sq.order = 'idle';
      sq.selected = true;
      for (let i = 0; i < sq.soldiers.length; i++) {
        const sol = sq.soldiers[i];
        if (sol.state !== 'dead') {
          sol.x = dropX + ((i % 5) - 2) * 14;
          sol.y = dropY + Math.floor(i / 5) * 14;
        }
      }
    }
    v.passengerSquadIds = [];
  }

  private spawnPing(x: number, y: number, color: string) {
    this.particles.push({
      x,
      y,
      vx: 0,
      vy: 0,
      size: 6,
      endSize: 38,
      color,
      alpha: 0.9,
      life: 0.45,
      maxLife: 0.45,
      kind: 'ring',
    });
  }

  /** HUD label for the current rain phase. */
  public weatherLabel(): string {
    if (this.config.weather !== 'chuva') return 'Limpo';
    if (this.rainIntensity < 0.18) return 'Trégua da chuva';
    if (this.rainIntensity < 0.6) return 'Garoa';
    return 'Chuva forte';
  }

  /** Sight-range multiplier in rain (fog of war + spotting): -28% at full downpour. */
  public rainVisionFactor(): number {
    return 1 - 0.28 * this.rainIntensity;
  }

  /** Mud speed multiplier by surface. Paved roads hold up; dirt roads and
   *  open ground bog wheeled vehicles down far more than tracked ones. */
  public mudSpeedFactor(x: number, y: number, kind: 'infantry' | 'wheeled' | 'tracked'): number {
    if (this.groundWetness <= 0.02) return 1;
    const surface = roadSurfaceAt(x, y);
    const penalty =
      kind === 'infantry'
        ? surface === 'paved'
          ? 0.05
          : surface === 'dirt'
          ? 0.15
          : 0.21
        : kind === 'wheeled'
        ? surface === 'paved'
          ? 0.06
          : surface === 'dirt'
          ? 0.32
          : 0.28
        : surface === 'paved'
        ? 0.03
        : surface === 'dirt'
        ? 0.16
        : 0.14;
    return 1 - penalty * this.groundWetness;
  }

  // Rain phases, soil wetness and trench flooding/drainage. Fill is slow
  // (~2 min of downpour to the 0.55 warning, ~3.5 min to brim-full), the
  // lull drains naturally, and engineers with a 'drain' order (or idle
  // beside the trench) bail it out roughly 3x faster than the rain fills.
  private updateWeatherAndFlooding(dt: number) {
    if (this.config.weather === 'chuva') {
      this.rainPhaseTimer -= dt;
      if (this.rainPhaseTimer <= 0) {
        if (this.rainPhase === 'forte') {
          this.rainPhase = 'tregua';
          this.rainTarget = 0.05;
          this.rainPhaseTimer = 55 + Math.random() * 30;
          this.notify('Chuva deu trégua — trincheiras alagadas começam a drenar.', 'info');
        } else if (this.rainPhase === 'tregua') {
          this.rainPhase = 'garoa';
          this.rainTarget = 0.45;
          this.rainPhaseTimer = 70 + Math.random() * 40;
          this.notify('Garoa voltou. Lama e valas seguem encharcando devagar.', 'info');
        } else {
          this.rainPhase = 'forte';
          this.rainTarget = 0.9 + Math.random() * 0.1;
          this.rainPhaseTimer = 130 + Math.random() * 60;
          this.notify('Chuva apertou de novo — trincheiras vão alagar.', 'warn');
        }
      }
      // Smooth toward the phase target (~25s to swing), no instant on/off.
      const swing = 0.04 * dt;
      this.rainIntensity += Math.max(-swing, Math.min(swing, this.rainTarget - this.rainIntensity));
    } else {
      this.rainIntensity = Math.max(0, this.rainIntensity - 0.04 * dt);
    }
    this.groundWetness = Math.max(
      0,
      Math.min(1, this.groundWetness + (this.rainIntensity / 85 - (1 - this.rainIntensity) / 260) * dt)
    );


    // Engineers able to drain right now: alive, on a drain order or idle
    // beside the work, not pinned by suppression. Same rule for the AI.
    const drainers: Array<{ team: TeamId; x: number; y: number }> = [];
    for (const sq of this.squads) {
      if (sq.surrendered || sq.embarkedVehicleId !== null || sq.garrisonId !== null) continue;
      if (sq.order !== 'drain' && sq.order !== 'idle') continue;
      for (const sol of sq.soldiers) {
        if (sol.state === 'alive' && sol.role === 'engenheiro' && sol.suppressed <= 0.72) {
          drainers.push({ team: sq.team, x: sol.x, y: sol.y });
        }
      }
    }

    const stepFlood = (flood: number, progress: number, engineers: number): number => {
      const depthFactor = 0.35 + 0.65 * Math.min(1, progress / 100);
      const fill = (this.rainIntensity * dt * depthFactor) / 150;
      const seepage = (flood * dt) / 300;
      const lullDrain =
        this.rainIntensity < 0.25 ? (((0.25 - this.rainIntensity) / 0.25) * dt) / 110 : 0;
      const engineerDrain =
        engineers > 0 ? Math.min(0.012, 0.003 + engineers * 0.0018) * dt : 0;
      return Math.max(0, Math.min(1, flood + fill - seepage - lullDrain - engineerDrain));
    };

    for (const seg of this.trenchSegments) {
      const mx = (seg.x1 + seg.x2) * 0.5;
      const my = (seg.y1 + seg.y2) * 0.5;
      let engineers = 0;
      for (const d of drainers) {
        if (d.team !== seg.team) continue;
        if (Math.hypot(d.x - mx, d.y - my) > seg.length * 0.5 + 90) continue;
        if (this.pointToSegmentInfo(d.x, d.y, seg.x1, seg.y1, seg.x2, seg.y2).dist <= 75) engineers++;
      }
      seg.drainingWorkers = Math.min(8, engineers);
      seg.flood = stepFlood(seg.flood, seg.progress, seg.drainingWorkers);
      if (seg.team === 'player') {
        if (seg.flood >= 0.55 && !seg.floodWarned) {
          seg.floodWarned = true;
          this.notify(
            `Trincheira alagando (${Math.round(seg.flood * 100)}%) — moral e cobertura caem. Engenheiros drenam: clique direito na vala com a Engenharia.`,
            'warn'
          );
          this.spawnPing(mx, my, '#7fa6b8');
        } else if (seg.flood < 0.35) {
          seg.floodWarned = false;
        }
      }
    }

    for (const b of this.buildings) {
      if (b.kind !== 'trincheira') continue;
      let engineers = 0;
      for (const d of drainers) {
        if (d.team === b.team && Math.hypot(d.x - b.x, d.y - b.y) <= Math.max(b.width, b.height) * 0.5 + 55) {
          engineers++;
        }
      }
      b.drainingWorkers = Math.min(8, engineers);
      b.flood = stepFlood(b.flood ?? 0, b.progress, b.drainingWorkers);
      if (b.team === 'player') {
        if (b.flood >= 0.55 && !b.floodWarned) {
          b.floodWarned = true;
          this.notify(
            `Trincheira alagando (${Math.round(b.flood * 100)}%) — deixe engenheiros ao lado dela para drenar.`,
            'warn'
          );
          this.spawnPing(b.x, b.y, '#7fa6b8');
        } else if (b.flood < 0.35) {
          b.floodWarned = false;
        }
      }
    }

    // Network drainage: bailing one stretch pulls water through the joins,
    // so connected ramais drain at 40% of the worked segment's rate.
    for (const seg of this.trenchSegments) {
      if (seg.drainingWorkers <= 0) continue;
      for (const otherId of seg.connectedTrenchIds) {
        const other = this.trenchSegments.find((t) => t.id === otherId);
        if (other) other.flood = Math.max(0, other.flood - 0.004 * dt);
      }
    }

    // Crater bowls pool rain into mud and dry slowly; engineers draining a
    // nearby trench (or idle beside the crater) bail the mud out too.
    for (const cr of this.craters) {
      const target = this.groundWetness * (0.35 + 0.65 * cr.depth);
      const rate = target > cr.mud ? dt / 90 : dt / 240;
      cr.mud = Math.max(0, Math.min(1, cr.mud + Math.sign(target - cr.mud) * Math.min(Math.abs(target - cr.mud), rate)));
      for (const d of drainers) {
        if (Math.hypot(d.x - cr.x, d.y - cr.y) <= cr.radius + 70) {
          cr.mud = Math.max(0, cr.mud - 0.006 * dt);
          break;
        }
      }
    }

    // Drain order complete: stand down instead of bailing a dry ditch.
    for (const sq of this.squads) {
      if (sq.order !== 'drain' || sq.targetTrenchId === null) continue;
      const seg = this.trenchSegments.find((t) => t.id === sq.targetTrenchId);
      if (!seg || seg.flood <= 0.02) {
        sq.order = 'idle';
        sq.targetTrenchId = null;
        if (seg && sq.team === 'player') {
          sq.speechText = 'Trincheira drenada!';
          sq.speechTimer = 2.2;
        }
      }
    }
  }

  // Main fixed simulation tick
  public update(rawDt: number) {
    if (this.paused || this.gameOver) return;
    const dt = Math.min(0.05, rawDt) * this.speedMultiplier;
    this.time += dt;
    // Half the old rate: 1 game hour = 250s at 1x, so 08:30 -> 18:30 dusk takes ~42 min.
    this.timeOfDay = (this.timeOfDay + dt * 0.004) % 24;

    this.updateEconomyAndBuildings(dt);
    this.updateFarms(dt);
    this.updateWeatherAndFlooding(dt);
    this.updateSquads(dt);
    this.updateVehicles(dt);
    this.applyUnitSeparation(dt);
    this.updateAircraft(dt);
    this.updateFpvDrones(dt);
    this.updateProjectiles(dt);
    this.updateParticlesAndSmokes(dt);
    this.updateIntelReveals(dt);
    this.updateCapturePointsAndTickets(dt);
    this.updateCivilians(dt);
    updateAmbientLife(this.ambient, dt, this.time, this.projectiles);
    this.updateAICommander(dt);

    this.fogTick++;
    if (this.fogTick % 4 === 0) {
      this.updateFogOfWar();
    }

    this.checkVictory();
  }

  private updateEconomyAndBuildings(dt: number) {
    for (const team of ['player', 'enemy'] as const) {
      const econ = this.economy[team];
      econ.nationDropCooldown = Math.max(0, econ.nationDropCooldown - dt);

      for (const key of Object.keys(this.airCooldowns[team])) {
        this.airCooldowns[team][key] = Math.max(0, this.airCooldowns[team][key] - dt);
      }

      const galpoes = this.buildings.filter((b) => b.team === team && b.kind === 'galpao' && b.progress >= 100).length;
      const pistas = this.buildings.filter((b) => b.team === team && b.kind === 'pista' && b.progress >= 100).length;
      const fabricas = this.buildings.filter((b) => b.team === team && b.kind === 'fabrica_municao' && b.progress >= 100);

      econ.maxSupply = 700 + galpoes * 200;
      econ.fuelIncomePerMin = 10 + pistas * 8;
      econ.fuel = Math.min(300, econ.fuel + (econ.fuelIncomePerMin / 60) * dt);

      // Food upkeep scales with army size: 0.32/min per living soldier.
      // Starving only blocks recruiting/refining (food floors at 0), no death spiral.
      const aliveSoldiers = this.squads
        .filter((sq) => sq.team === team)
        .reduce((sum, sq) => sum + sq.soldiers.filter((sol) => sol.state === 'alive').length, 0);
      econ.foodUpkeepPerMin = aliveSoldiers * 0.32;
      econ.food = Math.max(0, econ.food - (econ.foodUpkeepPerMin / 60) * dt);

      // Decay recent physical convoy rate tracker smoothly (60s rolling average)
      this.convoyRateTracker[team] = Math.max(0, this.convoyRateTracker[team] * Math.exp(-dt / 45));
      econ.foodIncomePerMin = Math.max(0, econ.foodIncomePerMin * Math.exp(-dt / 45));

      // Munition factories refine physically delivered Food -> extra Supply (NO passive free supply trickle!)
      let factoryRatePerMin = 0;
      for (const _fab of fabricas) {
        if (econ.food > 0.5) {
          const foodConsumed = Math.min(econ.food, (16 / 60) * dt);
          econ.food -= foodConsumed;
          // Display the rate actually refined (was a flat +20 even when the
          // food stock ran dry mid-second and almost nothing was converted).
          factoryRatePerMin += dt > 0 ? (foodConsumed / dt) * 60 : 0;
          econ.supply = Math.min(econ.maxSupply, econ.supply + foodConsumed);
        }
      }
      econ.supplyIncomePerMin = Math.round(factoryRatePerMin + this.convoyRateTracker[team]);
    }

    if (this.rebelDiplomacy.bribeCooldown > 0) {
      this.rebelDiplomacy.bribeCooldown = Math.max(0, this.rebelDiplomacy.bribeCooldown - dt);
    }

    // Update worker-only building construction, production queues, and defensive turrets
    for (const b of this.buildings) {
      if (b.progress < 100) {
        const spec = BUILDING_SPECS[b.kind];
        const econBonus = b.team === 'player' && this.config.philosophy === 'economica' ? 1.2 : 1.0;

        let activeWorkers = 0;
        let totalWorkerWeight = 0;
        let pausedUnderFire = false;

        for (const sq of this.squads) {
          if (sq.team !== b.team || sq.surrendered || sq.isRetreating || sq.embarkedVehicleId !== null || sq.garrisonId !== null) {
            continue;
          }
          const assignedToThis = sq.order === 'build' && sq.targetBuildingId === b.id;
          const idleNearby = sq.order === 'idle' && Math.hypot(sq.x - b.x, sq.y - b.y) < 120;
          if (!assignedToThis && !idleNearby) continue;

          for (const sol of sq.soldiers) {
            if (sol.state !== 'alive') continue;
            const d = Math.hypot(sol.x - b.x, sol.y - b.y);
            if (d > Math.max(b.width, b.height) * 0.65 + 75) continue;

            const pauseThresh =
              sol.trait === 'nervoso'
                ? 0.22
                : sol.trait === 'calmo_sob_fogo' || sol.trait === 'veterano_trincheira'
                ? 0.72
                : 0.45;
            if (sol.suppressed > pauseThresh) {
              pausedUnderFire = true;
              continue;
            }

            const rankMult = sol.rank === 'recruta' ? 0.62 : sol.rank === 'experiente' ? 1.0 : 1.55;
            const roleMult = sol.role === 'engenheiro' ? 1.85 : 1.0;
            const traitMult = sol.trait === 'veterano_trincheira' ? 1.25 : 1.0;
            activeWorkers++;
            totalWorkerWeight += rankMult * roleMult * traitMult;
          }
        }

        b.activeWorkers = activeWorkers;
        b.underFirePaused = pausedUnderFire && activeWorkers === 0;

        if (activeWorkers > 0) {
          const workerFactor = Math.min(2.4, totalWorkerWeight * 0.22);
          const rate =
            (100 / Math.max(2, spec.buildTime)) *
            econBonus *
            workerFactor *
            (b.kind === 'trincheira' ? 1 - 0.3 * (b.flood ?? 0) : 1);
          b.progress = Math.min(100, b.progress + rate * dt);
          b.hp = Math.min(b.maxHp, b.hp + (b.maxHp * 0.75 * rate * dt) / 100);
          if (b.progress >= 100) {
            if (b.team === 'player') {
              this.notify(`${b.name} concluída e operacional.`, 'success');
            }
            for (const sq of this.squads) {
              if (sq.order === 'build' && sq.targetBuildingId === b.id) {
                sq.order = 'idle';
                sq.targetBuildingId = null;
              }
            }
          }
        }
        continue;
      }

      b.activeWorkers = 0;
      b.underFirePaused = false;

      // Production queue
      if (b.productionQueue.length > 0) {
        const item = b.productionQueue[0];
        item.remaining -= dt;
        if (item.remaining <= 0 && item.type === 'vehicle' && (b.team === 'player' || b.team === 'enemy')) {
          // Item 2: finished hull, no crew = it does NOT leave the
          // workshop. Slots were reserved at queue time, so this only
          // bites when a quartel was lost meanwhile (capacity shrank) —
          // the vehicle waits, finished, until men/capacity exist again.
          const u = this.getPersonnelUsage(b.team);
          const othersReserved = u.total - item.personnel;
          if (u.barracksOperational === 0 || othersReserved + item.personnel > u.capacity) {
            item.remaining = 0;
            item.waitingCrew = true;
            if (b.team === 'player' && !item.waitingNotified) {
              item.waitingNotified = true;
              this.notify(
                `${item.label} pronto na Oficina, mas SEM TRIPULAÇÃO (${item.personnel} homens) — não sai sem gente do Quartel (${u.total}/${u.capacity}).`,
                'warn'
              );
            }
          } else {
            item.waitingCrew = false;
          }
        }
        if (item.remaining <= 0 && !item.waitingCrew) {
          b.productionQueue.shift();
          const spawnX = b.x + (b.rallyX >= b.x ? b.width * 0.6 + 22 : -(b.width * 0.6 + 22));
          const spawnY = b.y + 12;
          if (item.type === 'squad') {
            this.spawnSquad(b.team, item.key as SquadKind, spawnX, spawnY, b.rallyX, b.rallyY);
            if (b.team === 'player') this.notify(`${item.label} pronto e marchando para o Rally.`, 'info');
          } else {
            const factionId = b.team === 'player' ? this.config.playerFaction : this.config.enemyFaction;
            const vSpec = FACTIONS[factionId].vehicles.find((v) => v.id === item.key);
            if (vSpec) {
              this.spawnVehicle(b.team as 'player' | 'enemy', vSpec, spawnX, spawnY, b.rallyX, b.rallyY);
              if (b.team === 'player') this.notify(`${item.label} saiu da Oficina.`, 'info');
            }
          }
        }
      }

      // Medical station healing
      if (b.kind === 'estacao_medica') {
        b.workTimer += dt;
        if (b.workTimer >= 1.0) {
          b.workTimer = 0;
          for (const sq of this.squads) {
            if (sq.team !== b.team || sq.embarkedVehicleId !== null) continue;
            if (Math.hypot(sq.x - b.x, sq.y - b.y) <= 180) {
              sq.moral = Math.min(100, sq.moral + 6);
              for (const sol of sq.soldiers) {
                if (sol.state === 'downed') {
                  sol.state = 'alive';
                  sol.hp = sol.maxHp * 0.65;
                } else if (sol.state === 'alive' && sol.hp < sol.maxHp) {
                  sol.hp = Math.min(sol.maxHp, sol.hp + 12);
                }
              }
            }
          }
        }
      }

      // Defensive turrets (posto_mg & bunker_aa): finite ammunition, same
      // rule for player and enemy AI. A dry post does not fire at all.
      if (b.kind === 'posto_mg' || b.kind === 'bunker_aa') {
        this.updateTurretAmmo(b, dt);
        b.fireCooldown = Math.max(0, b.fireCooldown - dt);
        if (b.fireCooldown <= 0) {
          if ((b.turretAmmo ?? 0) < 1) {
            b.fireCooldown = 0.3; // dry: re-check soon, no free shots
          } else if (b.kind === 'posto_mg') {
            const droneTarget = this.fpvDrones.find(
              (d) => this.areHostile(b.team, d.team) && Math.hypot(d.x - b.x, d.y - b.y) <= 295
            );
            if (droneTarget) {
              b.fireCooldown = 0.22;
              b.turretAmmo = Math.max(0, (b.turretAmmo ?? 0) - 1);
              this.fireProjectile(b.team, b.x, b.y, droneTarget.x, droneTarget.y, 12, 0, 0, 'tracer_mg', true, undefined, droneTarget.id, 1, { buildingId: b.id });
            } else {
              const target = this.findNearestGroundEnemy(b.team, b.x, b.y, 275 * (1 - 0.15 * this.rainIntensity));
              if (target) {
                b.fireCooldown = 0.25;
                b.turretAmmo = Math.max(0, (b.turretAmmo ?? 0) - 1);
                this.fireProjectile(b.team, b.x, b.y, target.x, target.y, 13, 3, 0, 'tracer_mg', false, undefined, undefined, 1, { buildingId: b.id });
              }
            }
          } else {
            const airTarget = this.aircraft.find(
              (a) => a.alive && this.areHostile(b.team, a.team) && Math.hypot(a.x - b.x, a.y - b.y) <= 490
            );
            if (airTarget) {
              b.fireCooldown = 1.1;
              b.turretAmmo = Math.max(0, (b.turretAmmo ?? 0) - 1);
              this.fireProjectile(b.team, b.x, b.y, airTarget.x, airTarget.y, 48, 40, 22, 'aa_missile', true, airTarget.id, undefined, 1, { buildingId: b.id });
            } else {
              const droneTarget = this.fpvDrones.find(
                (d) => this.areHostile(b.team, d.team) && Math.hypot(d.x - b.x, d.y - b.y) <= 430
              );
              if (droneTarget) {
                b.fireCooldown = 0.85;
                b.turretAmmo = Math.max(0, (b.turretAmmo ?? 0) - 1);
                this.fireProjectile(b.team, b.x, b.y, droneTarget.x, droneTarget.y, 32, 0, 12, 'aa_missile', true, undefined, droneTarget.id, 1, { buildingId: b.id });
              }
            }
          }
        }
      }
    }

    // Update worker-only drawn trench segments + wire belts
    this.updateTrenchSegments(dt);
    this.updateWireSegments(dt);

    // Update dedicated supply convoys for Mini Bases Avançadas (FOBs)
    this.updateFobSupplyLines(dt);

    // Remove destroyed buildings
    for (let i = this.buildings.length - 1; i >= 0; i--) {
      const b = this.buildings[i];
      if (b.hp <= 0) {
        this.spawnExplosion(b.x, b.y, 55);
        for (const seg of this.trenchSegments) {
          seg.connectedBuildingIds = seg.connectedBuildingIds.filter((id) => id !== b.id);
        }
        if (b.team === 'player') {
          this.notify(`ALERTA: ${b.name} foi destruída!`, 'danger');
        }
        this.buildings.splice(i, 1);
      }
    }
  }

  private updateTrenchSegments(dt: number) {
    for (let ti = this.trenchSegments.length - 1; ti >= 0; ti--) {
      const seg = this.trenchSegments[ti];
      if (seg.hp <= 0) {
        // A collapsed stretch breaks the network: recompute components so
        // protected movement stops at the gap until a ramal reconnects it.
        this.trenchSegments.splice(ti, 1);
        this.recomputeTrenchNetworks();
        if (seg.team === 'player') {
          this.notify('Trecho de trincheira desabou sob bombardeio — rede cortada nesse ponto!', 'danger');
          this.spawnPing((seg.x1 + seg.x2) * 0.5, (seg.y1 + seg.y2) * 0.5, '#e07b72');
        }
        continue;
      }

      if (seg.progress >= 100) {
        seg.activeWorkers = 0;
        seg.underFirePaused = false;
        continue;
      }

      let activeWorkers = 0;
      let totalWorkerWeight = 0;
      let pausedUnderFire = false;

      for (const sq of this.squads) {
        if (sq.team !== seg.team || sq.surrendered || sq.isRetreating || sq.embarkedVehicleId !== null || sq.garrisonId !== null) {
          continue;
        }
        const assigned = sq.order === 'dig' && sq.targetTrenchId === seg.id;
        const idleNearby = sq.order === 'idle' && this.pointToSegmentInfo(sq.x, sq.y, seg.x1, seg.y1, seg.x2, seg.y2).dist < 95;
        if (!assigned && !idleNearby) continue;

        for (const sol of sq.soldiers) {
          if (sol.state !== 'alive') continue;
          const info = this.pointToSegmentInfo(sol.x, sol.y, seg.x1, seg.y1, seg.x2, seg.y2);
          if (info.dist > 115) continue;

          const pauseThresh =
            sol.trait === 'nervoso'
              ? 0.22
              : sol.trait === 'calmo_sob_fogo' || sol.trait === 'veterano_trincheira'
              ? 0.72
              : 0.45;
          if (sol.suppressed > pauseThresh) {
            pausedUnderFire = true;
            continue;
          }

          const rankMult = sol.rank === 'recruta' ? 0.62 : sol.rank === 'experiente' ? 1.0 : 1.55;
          const roleMult = sol.role === 'engenheiro' ? 1.85 : 1.0;
          const traitMult = sol.trait === 'veterano_trincheira' ? 1.45 : 1.0;
          activeWorkers++;
          totalWorkerWeight += rankMult * roleMult * traitMult;
        }
      }

      seg.activeWorkers = activeWorkers;
      seg.underFirePaused = pausedUnderFire && activeWorkers === 0;

      if (activeWorkers > 0) {
        const workerFactor = Math.min(2.6, totalWorkerWeight * 0.24);
        const rate = (100 / 14) * workerFactor * (1 - 0.3 * seg.flood); // bailing while digging
        seg.progress = Math.min(100, seg.progress + rate * dt);
        seg.hp = Math.min(seg.maxHp, seg.hp + (seg.maxHp * 0.78 * rate * dt) / 100);
        if (seg.progress >= 100) {
          if (seg.team === 'player') {
            this.notify('Linha de trincheira concluída! Cobertura direcional ativa.', 'success');
          }
          for (const sq of this.squads) {
            if (sq.order === 'dig' && sq.targetTrenchId === seg.id) {
              sq.order = 'idle';
            }
          }
        }
      }
    }
  }

  /** Wire belts: built like trenches (engineers fastest, suppression pauses
   *  work), cut only by engineers standing at the belt. A belt at hp<=0 is
   *  gone (artillery/tracked vehicles also tear it — see splash/vehicles). */
  private updateWireSegments(dt: number) {
    for (let wi = this.wireSegments.length - 1; wi >= 0; wi--) {
      const wire = this.wireSegments[wi];
      if (wire.hp <= 0) {
        this.wireSegments.splice(wi, 1);
        for (const sq of this.squads) {
          if (sq.targetWireId === wire.id) {
            sq.targetWireId = null;
            if (sq.order === 'wire' || sq.order === 'cut_wire') sq.order = 'idle';
          }
        }
        if (wire.team === 'player') {
          this.notify('Arame farpado destruído — a linha ficou aberta nesse trecho!', 'warn');
          this.spawnPing((wire.x1 + wire.x2) * 0.5, (wire.y1 + wire.y2) * 0.5, '#e8b34b');
        }
        continue;
      }

      let builders = 0;
      let builderWeight = 0;
      let cutters = 0;
      let paused = false;
      for (const sq of this.squads) {
        if (sq.surrendered || sq.isRetreating || sq.embarkedVehicleId !== null || sq.garrisonId !== null) continue;
        const building =
          sq.team === wire.team &&
          ((sq.order === 'wire' && sq.targetWireId === wire.id) ||
            (sq.order === 'idle' &&
              this.pointToSegmentInfo(sq.x, sq.y, wire.x1, wire.y1, wire.x2, wire.y2).dist < 80));
        const cutting = sq.order === 'cut_wire' && sq.targetWireId === wire.id;
        if (!building && !cutting) continue;
        for (const sol of sq.soldiers) {
          if (sol.state !== 'alive') continue;
          const info = this.pointToSegmentInfo(sol.x, sol.y, wire.x1, wire.y1, wire.x2, wire.y2);
          const pauseThresh =
            sol.trait === 'nervoso' ? 0.22
            : sol.trait === 'calmo_sob_fogo' || sol.trait === 'veterano_trincheira' ? 0.72
            : 0.45;
          if (building && wire.progress < 100) {
            if (info.dist > 100) continue;
            if (sol.suppressed > pauseThresh) { paused = true; continue; }
            builders++;
            builderWeight +=
              (sol.rank === 'recruta' ? 0.62 : sol.rank === 'experiente' ? 1.0 : 1.55) *
              (sol.role === 'engenheiro' ? 1.85 : 1.0);
          } else if (cutting) {
            // Only engineers with cutters, right at the belt, under the
            // same suppression rule — cutting wire in the open is exposed work.
            if (sol.role !== 'engenheiro' || info.dist > 34) continue;
            if (sol.suppressed > pauseThresh) { paused = true; continue; }
            cutters++;
          }
        }
      }
      wire.activeWorkers = builders + cutters;
      wire.underFirePaused = paused && builders + cutters === 0;

      if (builders > 0 && wire.progress < 100) {
        const rate = (100 / 9) * Math.min(2.6, builderWeight * 0.24);
        wire.progress = Math.min(100, wire.progress + rate * dt);
        wire.hp = Math.min(wire.maxHp, wire.hp + (wire.maxHp * 0.78 * rate * dt) / 100);
        if (wire.progress >= 100) {
          if (wire.team === 'player') this.notify('Arame farpado pronto — atacante enrosca lento e exposto.', 'success');
          for (const sq of this.squads) {
            if (sq.order === 'wire' && sq.targetWireId === wire.id) sq.order = 'idle';
          }
        }
      }
      if (cutters > 0) {
        // ~14s for a full engineer squad at the belt; progress unravels too.
        const cutRate = Math.min(3.2, cutters * 0.55);
        wire.hp -= (wire.maxHp / 14) * cutRate * dt;
        wire.progress = Math.max(0, wire.progress - (100 / 14) * cutRate * dt);
        if (Math.random() < dt * 2 && this.particles.length < 340) {
          const t = Math.random();
          this.particles.push({
            x: wire.x1 + (wire.x2 - wire.x1) * t,
            y: wire.y1 + (wire.y2 - wire.y1) * t,
            vx: (Math.random() - 0.5) * 30, vy: -14 - Math.random() * 16,
            size: 1.7, endSize: 0.8, color: '#fbbf24', alpha: 0.9,
            life: 0.3, maxLife: 0.3, kind: 'spark',
          });
        }
      }
    }
  }

  // Finite ammunition for posto_mg (240 rounds, ~60s of sustained fire) and
  // bunker_aa (24 missiles). Resupply mirrors the squad chain and is fully
  // symmetric (enemy AI posts obey the same numbers): best single source
  // wins, no stacking. Rates are % of the post's load per second.
  //   supply hub (HQ/Galpão/Quartel/Fábrica, 240m)  1.25%/s, free like squads
  //   stocked FOB (265m)                            1.05%/s, drains fobAmmo (even isolated, until dry)
  //   farm/FOB convoy truck alongside (140m)        0.9%/s, eats truck cargo
  //   Engenharia squad alongside (95m)              0.75%/s, paid from squad ammo
  //   any other infantry alongside (95m)            0.45%/s, paid from squad ammo
  // AUDIT (playtest 15/12, item 4): the old rates (9/9/7/6/3 %/s) ALL beat
  // the posto_mg's consumption (1 round per 0.25s cooldown = 4 rounds/s =
  // 1.67%/s of 240): even plain infantry alongside refilled 7.2 rounds/s, so
  // the counter stayed pinned at 240/240 under fire and low/empty warnings
  // could never trigger. Every source now refills SLOWER than sustained
  // fire (hub 3.0, FOB 2.52, convoy 2.16, engenharia 1.8, infantaria 1.08
  // rounds/s vs 4.0 consumed): the belt visibly drains while shooting, a
  // feeder only stretches the post's endurance, and a full refill from
  // empty takes ~80s at a hub to ~220s from infantry hands — resupply is a
  // between-waves job, not an instant top-up. Same for AA (0.91 missiles/s
  // consumed vs at most 0.30/s refilled).
  // Squads keep a reserve (engenharia 25, others 40) so feeding a post never
  // disarms its own defenders. Field resupply (everything except the hub)
  // slows up to -35% in heavy rain: wet belts and missiles handled in mud.
  private updateTurretAmmo(b: Building, dt: number) {
    const max = b.turretMaxAmmo ?? 0;
    if (max <= 0) return;
    if (b.turretAmmo === undefined) b.turretAmmo = max;
    const ratio = b.turretAmmo / max;

    // One clear warning per dip (reset after a real resupply past 40%).
    if (ratio > 0.4) {
      b.turretAmmoLowWarned = false;
      b.turretAmmoEmptyWarned = false;
    } else if (b.turretAmmo < 1 && !b.turretAmmoEmptyWarned) {
      b.turretAmmoEmptyWarned = true;
      b.turretAmmoLowWarned = true;
      this.spawnPing(b.x, b.y, '#e07b72');
      if (b.team === 'player') {
        tacticalAudio.playAlert();
        this.notify(
          `${b.name} SEM MUNIÇÃO — não atira e fica vulnerável. Reabasteça com FOB/comboio ao lado ou infantaria/engenharia junto ao posto.`,
          'danger'
        );
      } else if (b.team === 'enemy' && this.isVisibleTo('player', b.x, b.y)) {
        this.notify(`${b.name} inimiga sem munição — janela para avançar!`, 'success');
      }
    } else if (ratio <= 0.25 && !b.turretAmmoLowWarned) {
      b.turretAmmoLowWarned = true;
      if (b.team === 'player') {
        this.notify(
          `${b.name} com munição baixa (${Math.floor(b.turretAmmo)}/${max}). Planeje FOB, comboio ou infantaria ao lado.`,
          'warn'
        );
      }
    }

    if (b.turretAmmo >= max) {
      b.turretResupplySource = null;
      return;
    }

    const rainFactor = 1 - 0.35 * this.rainIntensity;
    let ratePctPerSec = 0;
    let source: string | null = null;
    let pay: ((addedPct: number) => void) | null = null;
    let maxAddedPct = Infinity;

    const nearHub = this.buildings.some(
      (hb) =>
        hb.team === b.team &&
        hb.progress >= 100 &&
        (hb.kind === 'hq' || hb.kind === 'galpao' || hb.kind === 'quartel' || hb.kind === 'fabrica_municao') &&
        Math.hypot(hb.x - b.x, hb.y - b.y) < 240
    );
    if (nearHub) {
      ratePctPerSec = 1.25;
      source = 'Galpão/Quartel';
    } else {
      const fob = this.buildings.find(
        (fb) =>
          fb.team === b.team &&
          fb.kind === 'base_avancada' &&
          fb.progress >= 100 &&
          fb.fobSupply &&
          fb.fobSupply.fobAmmo >= 10 &&
          Math.hypot(fb.x - b.x, fb.y - b.y) <= 265
      );
      if (fob?.fobSupply) {
        const fobSupply = fob.fobSupply;
        ratePctPerSec = 1.05 * rainFactor;
        source = 'FOB';
        pay = (addedPct) => {
          fobSupply.fobAmmo = Math.max(0, fobSupply.fobAmmo - addedPct * 0.22);
        };
      } else {
        // Convoy truck alongside: farm truck with cargo, or the FOB truck
        // hauling its load forward. The cargo it hands over is cargo that
        // will not be delivered as food/supply — a real trade.
        const farmTruck = this.farms.find(
          (f) =>
            f.ownerTeam === b.team &&
            f.truck.state !== 'destroyed' &&
            f.truck.cargo > 0.5 &&
            Math.hypot(f.truck.x - b.x, f.truck.y - b.y) < 140
        );
        const fobTruck = this.buildings.find(
          (fb) =>
            fb.team === b.team &&
            fb.kind === 'base_avancada' &&
            fb.fobSupply &&
            fb.fobSupply.truckState === 'to_fob' &&
            fb.fobSupply.cargo > 0.5 &&
            Math.hypot(fb.fobSupply.truckX - b.x, fb.fobSupply.truckY - b.y) < 140
        );
        if (farmTruck || fobTruck?.fobSupply) {
          ratePctPerSec = 0.9 * rainFactor;
          source = 'Comboio';
          const cargoOf = () => (farmTruck ? farmTruck.truck.cargo : fobTruck!.fobSupply!.cargo);
          maxAddedPct = cargoOf() / 0.045;
          pay = (addedPct) => {
            if (farmTruck) farmTruck.truck.cargo = Math.max(0, farmTruck.truck.cargo - addedPct * 0.045);
            else if (fobTruck?.fobSupply)
              fobTruck.fobSupply.cargo = Math.max(0, fobTruck.fobSupply.cargo - addedPct * 0.045);
          };
        } else {
          // Infantry alongside hands over belts/missiles from its own stock.
          const feeder = this.squads
            .filter(
              (sq) =>
                sq.team === b.team &&
                !sq.surrendered &&
                sq.embarkedVehicleId === null &&
                sq.soldiers.some((sol) => sol.state === 'alive') &&
                Math.hypot(sq.x - b.x, sq.y - b.y) < 95 &&
                sq.ammo > (sq.kind === 'suprimento' ? 15 : sq.kind === 'engenharia' ? 25 : 40)
            )
            .sort((s1, s2) => {
              const e1 = s1.kind === 'suprimento' ? 0 : s1.kind === 'engenharia' ? 1 : 2;
              const e2 = s2.kind === 'suprimento' ? 0 : s2.kind === 'engenharia' ? 1 : 2;
              return e1 - e2 || Math.hypot(s1.x - b.x, s1.y - b.y) - Math.hypot(s2.x - b.x, s2.y - b.y);
            })[0];
          if (feeder) {
            const engineer = feeder.kind === 'engenharia';
            const supplierKind = feeder.kind === 'suprimento';
            const reserve = supplierKind ? 15 : engineer ? 25 : 40;
            const costPerPct = supplierKind ? 0.1 : engineer ? 0.18 : 0.23;
            ratePctPerSec = (supplierKind ? 1.0 : engineer ? 0.75 : 0.45) * rainFactor;
            source = supplierKind ? 'Suprimento' : engineer ? 'Engenharia' : 'Infantaria';
            maxAddedPct = (feeder.ammo - reserve) / costPerPct;
            pay = (addedPct) => {
              feeder.ammo = Math.max(reserve, feeder.ammo - addedPct * costPerPct);
            };
          }
        }
      }
    }

    b.turretResupplySource = source;
    if (ratePctPerSec <= 0) return;
    const addedPct = Math.min(ratePctPerSec * dt, ((max - b.turretAmmo) / max) * 100, maxAddedPct);
    if (addedPct <= 0) return;
    b.turretAmmo = Math.min(max, b.turretAmmo + (addedPct / 100) * max);
    if (pay) pay(addedPct);
  }

  // A dry defensive post cannot keep heads down: it takes +35% damage until
  // resupplied. Detail with consequence, same for both sides.
  private turretDamageMult(b: Building): number {
    return (b.kind === 'posto_mg' || b.kind === 'bunker_aa') && (b.turretAmmo ?? 1) < 1 ? 1.35 : 1;
  }

  // ---- Rodada 2: physical, cuttable logistics --------------------------
  // Convoys drive the road network hauling paid-for cargo. A hostile force
  // sitting on the route, stronger than the escort covering it, interdicts
  // the line: the driver holds position, the FOB lives off its remaining
  // stock (ammo + fuel drain by real consumption plus garrison upkeep),
  // and squads/turrets/vehicles only rearm/refuel while stock lasts.
  // Escort is real combat power near the block point or the truck, so
  // sending troops with the convoy genuinely keeps the road open. Every
  // rule is symmetric: the enemy AI pays, waits, holds and dries out
  // exactly like the player.

  /** Combat power a squad/vehicle contributes to blocking or escorting a
   *  road. Dry squads still physically block, at half weight. */
  private roadPowerOfSquad(sq: Squad): number {
    const alive = sq.soldiers.filter((sol) => sol.state === 'alive').length;
    let power = alive;
    if (sq.kind === 'engenharia') power *= 0.6;
    else if (sq.kind === 'fpv_squad' || sq.kind === 'morteiros') power *= 0.8;
    if (sq.ammo < 10) power *= 0.5;
    return power;
  }

  /** Who controls a convoy route right now. Finds the strongest hostile
   *  cluster sitting on the road (the block point), then counts the escort
   *  covering that point or the truck itself. Samples near the endpoints
   *  are excluded so a base garrison / FOB assault does not by itself cut
   *  the line — the enemy must sit on the road between them. */
  private evaluateRouteControl(
    team: 'player' | 'enemy',
    route: Array<{ x: number; y: number }>,
    truckX: number,
    truckY: number,
    endA: { x: number; y: number },
    endB: { x: number; y: number }
  ): { escortPower: number; interdictPower: number; blockX: number | null; blockY: number | null; ambushPower: number } {
    const samples = routeSamples(route).filter(
      (pt) => Math.hypot(pt.x - endA.x, pt.y - endA.y) > 215 && Math.hypot(pt.x - endB.x, pt.y - endB.y) > 195
    );
    interface Unit { x: number; y: number; power: number; hostile: boolean }
    const units: Unit[] = [];
    for (const sq of this.squads) {
      if (sq.surrendered || sq.embarkedVehicleId !== null) continue;
      const hostile = this.areHostile(team, sq.team);
      if (!hostile && sq.team !== team) continue;
      units.push({ x: sq.x, y: sq.y, power: this.roadPowerOfSquad(sq), hostile });
    }
    for (const v of this.vehicles) {
      const hostile = this.areHostile(team, v.team);
      if (!hostile && v.team !== team) continue;
      units.push({ x: v.x, y: v.y, power: 8, hostile });
    }

    // Strongest hostile cluster on the road = block point.
    let blockX: number | null = null;
    let blockY: number | null = null;
    let interdictPower = 0;
    for (const u of units) {
      if (!u.hostile || u.power <= 0) continue;
      let nearest: { x: number; y: number } | null = null;
      let nearestD = Infinity;
      for (const pt of samples) {
        const d = Math.hypot(pt.x - u.x, pt.y - u.y);
        if (d < nearestD) { nearestD = d; nearest = pt; }
      }
      if (!nearest || nearestD > 245) continue;
      let local = 0;
      for (const o of units) {
        if (o.hostile && Math.hypot(o.x - nearest.x, o.y - nearest.y) <= 330) local += o.power;
      }
      if (local > interdictPower) {
        interdictPower = local;
        blockX = nearest.x;
        blockY = nearest.y;
      }
    }

    // Ambush right at the truck counts even off the sampled route.
    let ambushPower = 0;
    for (const u of units) {
      if (u.hostile && Math.hypot(u.x - truckX, u.y - truckY) <= 310) ambushPower += u.power;
    }

    let escortPower = 0;
    for (const u of units) {
      if (u.hostile) continue;
      const nearTruck = Math.hypot(u.x - truckX, u.y - truckY) <= 330;
      const nearBlock = blockX !== null && Math.hypot(u.x - blockX, u.y - (blockY ?? 0)) <= 440;
      if (nearTruck || nearBlock) escortPower += u.power;
    }
    return { escortPower, interdictPower, blockX, blockY, ambushPower };
  }

  /** Drive a truck along its road route. Paved avenue is fastest, dirt
   *  slower, the off-road apron legs slowest; mud still applies on top. */
  private driveConvoy(
    m: { x: number; y: number; angle: number },
    route: Array<{ x: number; y: number }>,
    idx: number,
    baseSpeed: number,
    dt: number
  ): number {
    let i = Math.min(idx, Math.max(0, route.length - 1));
    while (i < route.length - 1 && Math.hypot(route[i].x - m.x, route[i].y - m.y) < 34) i++;
    const wp = route[i];
    if (!wp) return i;
    const dx = wp.x - m.x;
    const dy = wp.y - m.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 2) {
      const targetAngle = Math.atan2(dy, dx);
      let turn = targetAngle - m.angle;
      while (turn > Math.PI) turn -= Math.PI * 2;
      while (turn < -Math.PI) turn += Math.PI * 2;
      const maxTurn = 2.4 * dt;
      m.angle += Math.max(-maxTurn, Math.min(maxTurn, turn));
      const surface = roadSurfaceAt(m.x, m.y);
      const surfaceFactor = surface === 'paved' ? 1.14 : surface === 'dirt' ? 0.94 : 0.8;
      const speed = baseSpeed * surfaceFactor * this.mudSpeedFactor(m.x, m.y, 'wheeled');
      const step = Math.min(dist, speed * dt);
      m.x += Math.cos(m.angle) * step;
      m.y += Math.sin(m.angle) * step;
    }
    return i;
  }

  private updateFobSupplyLines(dt: number) {
    for (const b of this.buildings) {
      if (b.kind !== 'base_avancada' || b.progress < 100 || !b.fobSupply) continue;
      const fob = b.fobSupply;
      const team = b.team as 'player' | 'enemy';
      const hub =
        this.buildings.find((hb) => hb.team === b.team && hb.kind === 'galpao' && hb.progress >= 100) ||
        this.buildings.find((hb) => hb.team === b.team && hb.kind === 'hq');
      const econ = this.economy[team];
      fob.underAttackTimer = Math.max(0, fob.underAttackTimer - dt);
      fob.attackWarnCooldown = Math.max(0, fob.attackWarnCooldown - dt);
      fob.loadWaitTimer = Math.max(0, fob.loadWaitTimer - dt);

      // Taking fire: alert state for HUD/minimap/renderer + throttled warning.
      if (fob.truckState !== 'destroyed' && fob.truckHp < fob.lastTruckHp - 0.5) {
        fob.underAttackTimer = 6;
        if (fob.attackWarnCooldown <= 0) {
          fob.attackWarnCooldown = 25;
          if (team === 'player') {
            this.spawnPing(fob.truckX, fob.truckY, '#e07b72');
            tacticalAudio.playAlert();
            this.notify(
              `Comboio da FOB sob ataque! Carga ${Math.round(fob.cargo)} (Mun ${Math.round(fob.cargoAmmo)} · Comb ${Math.round(fob.cargoFuel)}) — envie escolta ou ele não chega.`,
              'danger'
            );
          } else if (this.isVisibleTo('player', fob.truckX, fob.truckY)) {
            this.notify('Comboio da FOB inimiga sob fogo — carga em risco!', 'success');
          }
        }
      }
      fob.lastTruckHp = fob.truckHp;

      if (fob.truckState !== 'destroyed' && fob.truckHp <= 0) {
        const lostAmmo = Math.round(fob.cargoAmmo);
        const lostFuel = Math.round(fob.cargoFuel);
        fob.truckState = 'destroyed';
        fob.cargo = 0;
        fob.cargoAmmo = 0;
        fob.cargoFuel = 0;
        fob.held = false;
        fob.respawnTimer = 32;
        this.spawnExplosion(fob.truckX, fob.truckY, 32);
        this.stats.convoysIntercepted++;
        if (team === 'player') {
          this.notify(
            `Comboio da FOB destruído! Carga perdida (Mun ${lostAmmo} · Comb ${lostFuel}) e caminhão de reposição custa 35 Supply — FOB isolada até lá.`,
            'danger'
          );
        } else {
          this.notify(
            `Comboio da FOB inimiga interceptado! Carga perdida (Mun ${lostAmmo} · Comb ${lostFuel}) — a FOB deles vai secar.`,
            'success'
          );
        }
      }

      // Route control: who sits on the road vs who escorts it.
      const wasCut = fob.supplyCut;
      let interdictedNow = false;
      if (hub && fob.truckState !== 'destroyed') {
        if (fob.route.length === 0) fob.route = roadRoute(hub.x, hub.y, b.x, b.y);
        const ctrl = this.evaluateRouteControl(team, fob.route, fob.truckX, fob.truckY, hub, b);
        fob.escortPower = ctrl.escortPower;
        fob.interdictPower = Math.max(ctrl.interdictPower, ctrl.ambushPower);
        fob.blockX = ctrl.blockX;
        fob.blockY = ctrl.blockY;
        interdictedNow = fob.interdictPower >= 6 && fob.interdictPower > fob.escortPower + 2;
      } else {
        fob.escortPower = 0;
        fob.interdictPower = 0;
        fob.blockX = null;
        fob.blockY = null;
      }
      if (interdictedNow) {
        fob.interdictTimer = Math.min(6, fob.interdictTimer + dt);
        fob.clearTimer = 0;
      } else {
        fob.clearTimer += dt;
        fob.interdictTimer = Math.max(0, fob.interdictTimer - dt * 2);
      }
      // Cut needs 4s of sustained interdiction; once cut it reopens after
      // 3s clear (escort superiority or blockers gone) — no long tail.
      const cutByInterdiction =
        (interdictedNow && fob.interdictTimer >= 4) ||
        (wasCut && fob.cutReason === 'interdicted' && fob.clearTimer < 3);
      fob.supplyCut = fob.truckState === 'destroyed' || !hub || cutByInterdiction;
      fob.cutReason =
        fob.truckState === 'destroyed' ? 'truck_destroyed' : !hub ? 'no_hub' : cutByInterdiction ? 'interdicted' : 'none';
      if (fob.supplyCut) fob.cutTimer += dt;
      else fob.cutTimer = 0;

      if (fob.supplyCut && !wasCut && fob.cutReason === 'interdicted') {
        if (team === 'player') {
          if (fob.blockX !== null) this.spawnPing(fob.blockX, fob.blockY ?? b.y, '#e07b72');
          tacticalAudio.playAlert();
          this.notify(
            `FOB ISOLADA: inimigo posicionado na rota do comboio. Estoque drenando (Mun ${Math.round(fob.fobAmmo)}% · Comb ${Math.round(fob.fobFuel)}) — limpe a estrada ou escolte o comboio.`,
            'danger'
          );
        } else if (this.isVisibleTo('player', b.x, b.y) || (fob.blockX !== null && this.isVisibleTo('player', fob.blockX, fob.blockY ?? b.y))) {
          this.notify('Linha da FOB inimiga cortada — estoque deles drenando!', 'success');
        }
      } else if (!fob.supplyCut && wasCut && fob.cutReason === 'none') {
        if (team === 'player') {
          this.notify('Rota da FOB reaberta — comboio volta a circular.', 'success');
        }
      }

      // Isolated stock drains: garrison upkeep on top of real consumption
      // (squad rearm / turret feed / vehicle refuel below and elsewhere).
      if (fob.supplyCut) {
        fob.fobAmmo = Math.max(0, fob.fobAmmo - 0.55 * dt);
        fob.fobFuel = Math.max(0, fob.fobFuel - 0.35 * dt);
      }

      // Truck state machine.
      const destDist =
        fob.truckState === 'to_fob'
          ? Math.hypot(b.x - fob.truckX, b.y - fob.truckY)
          : hub
          ? Math.hypot(hub.x - fob.truckX, hub.y - fob.truckY)
          : Infinity;
      const wasHeld = fob.held;
      fob.held =
        (fob.truckState === 'to_fob' || fob.truckState === 'to_city') &&
        interdictedNow &&
        destDist > 160;
      if (fob.held && !wasHeld && !fob.heldWarned) {
        fob.heldWarned = true;
        if (team === 'player') {
          this.spawnPing(fob.truckX, fob.truckY, '#e5c158');
          this.notify(
            'Comboio da FOB parado: estrada bloqueada por força inimiga maior que a escolta. Limpe a rota ou reforce a escolta.',
            'warn'
          );
        } else if (this.isVisibleTo('player', fob.truckX, fob.truckY)) {
          this.notify('Comboio inimigo parado — estrada bloqueada pela sua força!', 'success');
        }
      }
      if (!fob.held) fob.heldWarned = false;

      if (fob.truckState === 'destroyed') {
        fob.respawnTimer -= dt;
        if (fob.respawnTimer <= 0 && hub) {
          // Replacement truck is paid for; a broke economy waits (both sides).
          if (econ.supply >= 35) {
            econ.supply -= 35;
            fob.truckState = 'at_city';
            fob.truckHp = fob.truckMaxHp;
            fob.lastTruckHp = fob.truckMaxHp;
            fob.cargo = 0;
            fob.cargoAmmo = 0;
            fob.cargoFuel = 0;
            fob.truckX = hub.x;
            fob.truckY = hub.y;
            fob.route = roadRoute(hub.x, hub.y, b.x, b.y);
            fob.routeIdx = 0;
            fob.routeDest = null;
            if (team === 'player') this.notify('Caminhão de reposição da FOB pronto no Galpão/HQ (-35 Supply).', 'info');
          } else if (team === 'player' && fob.loadWaitTimer <= 0) {
            fob.loadWaitTimer = 30;
            this.notify('Sem Supply (35) para o caminhão de reposição da FOB — ela segue isolada.', 'warn');
          }
        }
      } else if (!hub) {
        // No hub: truck waits where it is; line stays cut (no_hub).
      } else if (fob.truckState === 'at_city') {
        const distHub = Math.hypot(hub.x - fob.truckX, hub.y - fob.truckY);
        if (distHub > 40) {
          if (fob.routeDest !== 'hub') {
            fob.route = roadRoute(fob.truckX, fob.truckY, hub.x, hub.y);
            fob.routeIdx = 0;
            fob.routeDest = 'hub';
          }
          if (!fob.held) {
            const m = { x: fob.truckX, y: fob.truckY, angle: fob.truckAngle };
            fob.routeIdx = this.driveConvoy(m, fob.route, fob.routeIdx, 88, dt);
            fob.truckX = m.x; fob.truckY = m.y; fob.truckAngle = m.angle;
          }
        } else {
          // Load only what the FOB actually lacks, paid from the economy:
          // 0.5 Supply per ammo unit, 0.35 fuel-stock per fuel unit. A
          // destroyed convoy therefore costs real resources and time.
          const wantAmmo = Math.max(0, Math.min(28, fob.maxFobAmmo - fob.fobAmmo) - fob.cargoAmmo);
          const wantFuel = Math.max(0, Math.min(14, fob.maxFobFuel - fob.fobFuel) - fob.cargoFuel);
          const want = wantAmmo + wantFuel;
          const dispatchWorthwhile = want >= 18 || (fob.fobAmmo < 30 && want >= 10) || fob.cargo >= 16;
          fob.waitingStock = false;
          if (dispatchWorthwhile && want > 0.05) {
            const loadRate = 15 * dt;
            let loaded = 0;
            const ammoLoad = Math.min(wantAmmo, loadRate * (wantAmmo / want), econ.supply / 0.5);
            if (ammoLoad > 0) {
              fob.cargoAmmo += ammoLoad;
              econ.supply = Math.max(0, econ.supply - ammoLoad * 0.5);
              loaded += ammoLoad;
            }
            const fuelLoad = Math.min(wantFuel, loadRate * (wantFuel / want), econ.fuel / 0.35);
            if (fuelLoad > 0) {
              fob.cargoFuel += fuelLoad;
              econ.fuel = Math.max(0, econ.fuel - fuelLoad * 0.35);
              loaded += fuelLoad;
            }
            fob.cargo = fob.cargoAmmo + fob.cargoFuel;
            const remainingWant = want - loaded;
            if (loaded <= 0.0001 || remainingWant <= 0.05) {
              if (fob.cargo >= 16) {
                fob.truckState = 'to_fob';
                fob.route = roadRoute(hub.x, hub.y, b.x, b.y);
                fob.routeIdx = 0;
                fob.routeDest = 'fob';
                if (team === 'player' && fob.supplyCut) {
                  this.notify(
                    `Comboio da FOB saiu com carga ${Math.round(fob.cargo)} — a rota está cortada, ele vai parar antes da emboscada sem escolta.`,
                    'warn'
                  );
                }
              } else {
                fob.waitingStock = true;
                if (team === 'player' && fob.loadWaitTimer <= 0) {
                  fob.loadWaitTimer = 30;
                  this.notify(
                    'Comboio da FOB aguardando estoque no Galpão/HQ: falta Supply/Combustível para uma carga que valha a viagem.',
                    'warn'
                  );
                }
              }
            }
          } else if (fob.cargo >= 16) {
            fob.truckState = 'to_fob';
            fob.route = roadRoute(hub.x, hub.y, b.x, b.y);
            fob.routeIdx = 0;
            fob.routeDest = 'fob';
          }
          if (fob.truckState === 'at_city' && fob.routeDest !== null) {
            fob.route = roadRoute(hub.x, hub.y, b.x, b.y);
            fob.routeDest = null;
            fob.routeIdx = 0;
          }
        }
      } else if (fob.truckState === 'to_fob') {
        if (!fob.held) {
          const m = { x: fob.truckX, y: fob.truckY, angle: fob.truckAngle };
          fob.routeIdx = this.driveConvoy(m, fob.route, fob.routeIdx, 84, dt);
          fob.truckX = m.x; fob.truckY = m.y; fob.truckAngle = m.angle;
        }
        if (destDist < 64) {
          const wasIsolated = fob.supplyCut;
          fob.fobAmmo = Math.min(fob.maxFobAmmo, fob.fobAmmo + fob.cargoAmmo);
          fob.fobFuel = Math.min(fob.maxFobFuel, fob.fobFuel + fob.cargoFuel);
          const delivered = Math.round(fob.cargo);
          fob.cargo = 0;
          fob.cargoAmmo = 0;
          fob.cargoFuel = 0;
          fob.truckState = 'to_city';
          fob.route = roadRoute(b.x, b.y, hub.x, hub.y);
          fob.routeIdx = 0;
          fob.routeDest = 'hub';
          if (team === 'player') {
            this.notify(
              wasIsolated
                ? `Comboio chegou à FOB (+${delivered} de carga) — estoque Mun ${Math.round(fob.fobAmmo)}% · Comb ${Math.round(fob.fobFuel)}.`
                : `Comboio entregou na FOB (+${delivered}): Mun ${Math.round(fob.fobAmmo)}% · Comb ${Math.round(fob.fobFuel)}.`,
              'success'
            );
          }
        }
      } else if (fob.truckState === 'to_city') {
        if (!fob.held) {
          const m = { x: fob.truckX, y: fob.truckY, angle: fob.truckAngle };
          fob.routeIdx = this.driveConvoy(m, fob.route, fob.routeIdx, 94, dt);
          fob.truckX = m.x; fob.truckY = m.y; fob.truckAngle = m.angle;
        }
        if (destDist < 58) {
          fob.truckState = 'at_city';
          fob.route = roadRoute(hub.x, hub.y, b.x, b.y);
          fob.routeIdx = 0;
          fob.routeDest = null;
        }
      }

      // Forward resupply from stock / isolated garrison suffering. Stock
      // is spent whether or not the line is cut; when it dries, squads
      // near the FOB stop rearming, bleed morale and ration ammo.
      for (const sq of this.squads) {
        if (sq.team !== b.team || sq.surrendered || sq.embarkedVehicleId !== null) continue;
        if (Math.hypot(sq.x - b.x, sq.y - b.y) <= 265) {
          if (fob.fobAmmo >= 8) {
            if (sq.ammo < sq.maxAmmo) {
              sq.ammo = Math.min(sq.maxAmmo, sq.ammo + 10 * dt);
              fob.fobAmmo = Math.max(0, fob.fobAmmo - 1.4 * dt);
            }
          } else if (fob.supplyCut) {
            if (sq.ammo > 25) sq.ammo = Math.max(25, sq.ammo - 2.2 * dt);
            sq.moral = Math.max(8, sq.moral - 1.8 * dt);
            for (const sol of sq.soldiers) {
              if (sol.state === 'alive') sol.moral = Math.max(8, sol.moral - 2.0 * dt);
            }
          }
        }
      }
    }
  }

  private updateFarms(dt: number) {
    for (const farm of this.farms) {
      // Capture farm ownership by nearby ground presence if neutral
      if (farm.ownerTeam === 'neutral') {
        const playerNear = this.squads.some((s) => s.team === 'player' && Math.hypot(s.x - farm.x, s.y - farm.y) < 160);
        const enemyNear = this.squads.some((s) => s.team === 'enemy' && Math.hypot(s.x - farm.x, s.y - farm.y) < 160);
        if (playerNear && !enemyNear) {
          farm.ownerTeam = 'player';
          this.notify(`${farm.name} capturada! Comboio de alimento ativo.`, 'success');
        } else if (enemyNear && !playerNear) {
          farm.ownerTeam = 'enemy';
        }
      }

      // Harvester moves back and forth across crop rows
      const h = farm.harvester;
      h.phase += dt * 0.42;
      const rowOffset = Math.sin(h.phase * 2.0) * (farm.width * 0.36);
      const colOffset = Math.cos(h.phase * 0.5) * (farm.height * 0.25);
      const nextX = farm.x + rowOffset;
      const nextY = farm.y + colOffset;
      h.angle = Math.atan2(nextY - h.y, nextX - h.x);
      h.x = nextX;
      h.y = nextY;

      const ownerBonus =
        farm.ownerTeam === 'player'
          ? (this.config.philosophy === 'economica' ? 1.3 : 1.0) +
            this.buildings.filter((b) => b.team === 'player' && b.kind === 'fazenda' && b.progress >= 100).length * 0.25
          : farm.ownerTeam === 'enemy'
          ? 1.0 +
            this.buildings.filter((b) => b.team === 'enemy' && b.kind === 'fazenda' && b.progress >= 100).length * 0.25
          : 1.0;

      // Tighter opening: ~48 food/min per farm (was 84) so scarcity bites
      // before the first big spend, not only after it.
      h.storedFood = Math.min(90, h.storedFood + dt * 0.8 * ownerBonus);

      // Convoy truck logic (Rodada 2: road route, ambush hold, escort
      // counters interdiction — same rules as the FOB convoy).
      const t = farm.truck;
      t.underAttackTimer = Math.max(0, t.underAttackTimer - dt);
      t.attackWarnCooldown = Math.max(0, t.attackWarnCooldown - dt);
      if (t.state !== 'destroyed' && t.hp < t.lastHp - 0.5) {
        t.underAttackTimer = 6;
        if (t.attackWarnCooldown <= 0) {
          t.attackWarnCooldown = 25;
          if (farm.ownerTeam === 'player') {
            this.spawnPing(t.x, t.y, '#e07b72');
            tacticalAudio.playAlert();
            this.notify(
              `Comboio da ${farm.name} sob ataque! Carga ${Math.round(t.cargo)} de alimento — envie escolta ou a economia atrasa.`,
              'danger'
            );
          } else if (farm.ownerTeam === 'enemy' && this.isVisibleTo('player', t.x, t.y)) {
            this.notify('Comboio logístico inimigo sob fogo — carga em risco!', 'success');
          }
        }
      }
      t.lastHp = t.hp;
      if (t.state === 'destroyed') {
        t.respawnTimer -= dt;
        if (t.respawnTimer <= 0) {
          t.state = 'at_farm';
          t.hp = t.maxHp;
          t.lastHp = t.maxHp;
          t.cargo = 0;
          t.held = false;
          t.route = [];
          t.x = farm.x + 60;
          t.y = farm.y + 70;
        }
        continue;
      }

      if (t.hp <= 0) {
        const lostCargo = Math.round(t.cargo);
        t.state = 'destroyed';
        t.cargo = 0; // Destroyed convoy loses all cargo — zero supply delivered!
        t.held = false;
        t.respawnTimer = 28;
        this.spawnExplosion(t.x, t.y, 35);
        this.stats.convoysIntercepted++;
        if (farm.ownerTeam === 'player') {
          this.notify(
            `Comboio da ${farm.name} foi emboscado! Carga de ${lostCargo} perdida e reposição em 28s — economia atrasada.`,
            'danger'
          );
        } else if (farm.ownerTeam === 'enemy') {
          this.notify(`Comboio logístico inimigo interceptado — carga de ${lostCargo} perdida!`, 'success');
        }
        continue;
      }

      if (farm.ownerTeam === 'neutral') continue;

      const dropBuilding =
        this.buildings.find((b) => b.team === farm.ownerTeam && b.kind === 'galpao' && b.progress >= 100) ||
        this.buildings.find((b) => b.team === farm.ownerTeam && b.kind === 'hq');

      if (!dropBuilding) continue;
      const farmTeam = farm.ownerTeam as 'player' | 'enemy';
      const loadPoint = { x: farm.x + 80, y: farm.y + 65 };

      // Route control for the loaded leg (and the empty return): a hostile
      // force on the road stronger than the escort stops the driver.
      if (t.state === 'to_base' || t.state === 'to_farm') {
        if (t.route.length === 0) {
          t.route =
            t.state === 'to_base'
              ? roadRoute(loadPoint.x, loadPoint.y, dropBuilding.x, dropBuilding.y)
              : roadRoute(dropBuilding.x, dropBuilding.y, loadPoint.x, loadPoint.y);
          t.routeIdx = 0;
        }
        const ctrl = this.evaluateRouteControl(farmTeam, t.route, t.x, t.y, loadPoint, dropBuilding);
        t.escortPower = ctrl.escortPower;
        t.interdictPower = Math.max(ctrl.interdictPower, ctrl.ambushPower);
        t.blockX = ctrl.blockX;
        t.blockY = ctrl.blockY;
        const destPoint = t.state === 'to_base' ? dropBuilding : loadPoint;
        const destDist = Math.hypot(destPoint.x - t.x, destPoint.y - t.y);
        const wasHeld = t.held;
        t.held = t.interdictPower >= 6 && t.interdictPower > t.escortPower + 2 && destDist > 160;
        if (t.held && !wasHeld && !t.heldWarned) {
          t.heldWarned = true;
          if (farmTeam === 'player') {
            this.spawnPing(t.x, t.y, '#e5c158');
            this.notify(
              `Comboio da ${farm.name} parado: estrada bloqueada por força inimiga maior que a escolta. Limpe a rota ou reforce a escolta.`,
              'warn'
            );
          } else if (this.isVisibleTo('player', t.x, t.y)) {
            this.notify('Comboio inimigo parado — estrada bloqueada pela sua força!', 'success');
          }
        }
        if (!t.held) t.heldWarned = false;
      } else {
        t.held = false;
        t.interdictPower = 0;
        t.escortPower = 0;
        t.blockX = null;
        t.blockY = null;
      }

      if (t.state === 'at_farm') {
        const dx = loadPoint.x - t.x;
        const dy = loadPoint.y - t.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 14) {
          t.angle = Math.atan2(dy, dx);
          const mud76 = 76 * this.mudSpeedFactor(t.x, t.y, 'wheeled');
          t.x += Math.cos(t.angle) * mud76 * dt;
          t.y += Math.sin(t.angle) * mud76 * dt;
        } else if (h.storedFood >= 18) {
          const load = Math.min(t.maxCargo - t.cargo, h.storedFood);
          t.cargo += load;
          h.storedFood -= load;
          if (t.cargo >= t.maxCargo * 0.72) {
            t.state = 'to_base';
            t.route = roadRoute(loadPoint.x, loadPoint.y, dropBuilding.x, dropBuilding.y);
            t.routeIdx = 0;
          }
        }
      } else if (t.state === 'to_base') {
        if (!t.held) {
          const m = { x: t.x, y: t.y, angle: t.angle };
          t.routeIdx = this.driveConvoy(m, t.route, t.routeIdx, 82, dt);
          t.x = m.x; t.y = m.y; t.angle = m.angle;
        }
        if (!t.held && Math.random() < 0.35) {
          this.particles.push({
            x: t.x - Math.cos(t.angle) * 18,
            y: t.y - Math.sin(t.angle) * 18,
            vx: (Math.random() - 0.5) * 8,
            vy: (Math.random() - 0.5) * 8,
            size: 4,
            endSize: 11,
            color: '#9c7853',
            alpha: 0.45,
            life: 0.55,
            maxLife: 0.55,
            kind: 'dust',
          });
        }
        if (Math.hypot(dropBuilding.x - t.x, dropBuilding.y - t.y) < 64) {
          const team = farmTeam;
          const centerPoint = this.capturePoints.find((cp) => cp.id === 'B');
          const centerBonus = centerPoint?.owner === team ? 1.3 : 1.0;
          const deliveredFood = Math.round(t.cargo);
          // Physical chain only: cargo converts ~1:1, center B gives its stated +30%.
          const deliveredSupply = Math.round(t.cargo * 0.6 * centerBonus);

          this.economy[team].food = Math.min(260, this.economy[team].food + deliveredFood);
          this.economy[team].supply = Math.min(
            this.economy[team].maxSupply,
            this.economy[team].supply + deliveredSupply
          );
          this.convoyRateTracker[team] += deliveredSupply;

          // Rolling food income (same decay as the supply tracker); was set
          // to the raw cargo size for the player only and never decayed.
          this.economy[team].foodIncomePerMin += deliveredFood;
          if (team === 'player') {
            this.stats.foodHarvested += deliveredFood;
          }
          t.cargo = 0;
          t.state = 'to_farm';
          t.route = roadRoute(dropBuilding.x, dropBuilding.y, loadPoint.x, loadPoint.y);
          t.routeIdx = 0;
        }
      } else if (t.state === 'to_farm') {
        if (!t.held) {
          const m = { x: t.x, y: t.y, angle: t.angle };
          t.routeIdx = this.driveConvoy(m, t.route, t.routeIdx, 92, dt);
          t.x = m.x; t.y = m.y; t.angle = m.angle;
        }
        if (Math.hypot(loadPoint.x - t.x, loadPoint.y - t.y) < 30) {
          t.state = 'at_farm';
          t.route = [];
          t.routeIdx = 0;
        }
      }
    }
  }

  private steerAroundRiver(x: number, y: number, tx: number, ty: number, amphibious: boolean): { x: number; y: number } {
    if (amphibious) return { x: tx, y: ty };
    const riverX = getRiverCenterX(y);
    const targetRiverX = getRiverCenterX(ty);
    const crossingWestToEast = x < riverX - 35 && tx > targetRiverX + 35;
    const crossingEastToWest = x > riverX + 35 && tx < targetRiverX - 35;

    if ((crossingWestToEast || crossingEastToWest) && !isOnBridge(x, y)) {
      // Pick closest bridge
      const b0 = BRIDGES[0];
      const b1 = BRIDGES[1];
      const d0 = Math.hypot(x - b0.x, y - b0.y) + Math.hypot(tx - b0.x, ty - b0.y);
      const d1 = Math.hypot(x - b1.x, y - b1.y) + Math.hypot(tx - b1.x, ty - b1.y);
      const bridge = d0 < d1 ? b0 : b1;
      const bx = getRiverCenterX(bridge.y);
      const entrySide = x < bx ? -95 : 95;
      if (Math.abs(y - bridge.y) > 42 || Math.abs(x - bx) > 100) {
        return { x: bx + (Math.abs(y - bridge.y) > 45 ? entrySide : 0), y: bridge.y };
      }
    }
    return { x: tx, y: ty };
  }

  // How much suppression (0..1) a soldier shrugs off before accuracy, fire rate
  // and advance break down. Veterans and calm/high-courage traits hold far
  // longer than nervous recruits.
  private suppressionTolerance(sol: Soldier): number {
    let tol = sol.rank === 'veterano' ? 0.72 : sol.rank === 'experiente' ? 0.55 : 0.38;
    tol += (sol.courage - 55) / 220;
    if (sol.trait === 'calmo_sob_fogo' || sol.trait === 'veterano_trincheira') tol += 0.12;
    else if (sol.trait === 'nervoso') tol -= 0.14;
    else if (sol.trait === 'protetor_esquadrao') tol += 0.04;
    return Math.max(0.2, Math.min(0.9, tol));
  }

  // Item 5 (lista David): medo individual 0..1 — o soldado teme pela vida.
  // Recruta nervoso de moral baixa ~0.9 (busca cobertura ao VER o inimigo,
  // hesita no avanço, quebra cedo); veterano calmo ~0.1 (segura a posição,
  // só encosta na cobertura ao lado). Nunca vira covarde inútil: ordem
  // 'move' continua obedecida e o recuo individual segue com cooldown.
  private fearFactor(sol: Soldier): number {
    let fear = sol.rank === 'veterano' ? 0.18 : sol.rank === 'experiente' ? 0.38 : 0.62;
    if (sol.trait === 'nervoso') fear += 0.22;
    else if (sol.trait === 'calmo_sob_fogo') fear -= 0.18;
    else if (sol.trait === 'veterano_trincheira') fear -= 0.12;
    else if (sol.trait === 'protetor_esquadrao') fear -= 0.06;
    fear += (55 - sol.courage) / 160;
    fear += (70 - sol.moral) / 220;
    return Math.max(0.05, Math.min(0.95, fear));
  }

  private updateSquads(dt: number) {
    for (let si = this.squads.length - 1; si >= 0; si--) {
      const sq = this.squads[si];
      sq.smokeCooldown = Math.max(0, sq.smokeCooldown - dt);
      if (sq.speechTimer > 0) {
        sq.speechTimer -= dt;
        if (sq.speechTimer <= 0) sq.speechText = null;
      }

      // Check alive/downed soldiers
      const aliveSoldiers = sq.soldiers.filter((s) => s.state === 'alive');
      const activeSoldiers = sq.soldiers.filter((s) => s.state !== 'dead');

      if (activeSoldiers.length === 0) {
        if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
        this.squads.splice(si, 1);
        continue;
      }

      // If embarked in vehicle, sync position to vehicle
      if (sq.embarkedVehicleId !== null) {
        const veh = this.vehicles.find((v) => v.id === sq.embarkedVehicleId);
        if (!veh) {
          sq.embarkedVehicleId = null;
        } else {
          sq.x = veh.x;
          sq.y = veh.y;
          continue;
        }
      }

      // Surrendered squad: kneel, raise weapons, wave white flag, can be captured/escorted or escape
      if (sq.surrendered) {
        if (sq.garrisonId !== null) this.ungarrisonSquad(sq, true);
        // Incapacitated prisoners without medical help still die on the same clock
        for (const dSol of sq.soldiers) {
          if (dSol.state !== 'downed') continue;
          dSol.downedTimer -= dt;
          if (dSol.downedTimer <= 0) {
            dSol.state = 'dead';
            dSol.deathTime = this.time;
            this.recordCasualty(sq.team);
          }
        }
        sq.selected = false;
        sq.isRetreating = false;

        // Check capture by non-surrendered player or enemy ground squad within 90px
        if (sq.prisonerOwner === null) {
          const capturer = this.squads.find(
            (other) =>
              !other.surrendered &&
              (other.team === 'player' || other.team === 'enemy') &&
              other.team !== sq.team &&
              other.embarkedVehicleId === null &&
              other.soldiers.some((s) => s.state === 'alive') &&
              Math.hypot(other.x - sq.x, other.y - sq.y) < 92
          );
          if (capturer) {
            sq.prisonerOwner = capturer.team;
            sq.prisonerEscapeTimer = 28;
            sq.speechText = 'Prisioneiro capturado!';
            sq.speechTimer = 2.6;
            // Simple immediate reward on capture; the bigger philosophy bonus
            // still comes only when the escort delivers them to Galpão/HQ.
            const captureSupply = aliveSoldiers.length * 6;
            if (capturer.team === 'player' || capturer.team === 'enemy') {
              const econ = this.economy[capturer.team];
              econ.supply = Math.min(econ.maxSupply, econ.supply + captureSupply);
            }
            if (capturer.team === 'player') {
              this.notify(`${sq.name} capturado (+${captureSupply} Supply)! Escoltando para a base.`, 'success');
              tacticalAudio.playOrder();
            }
          } else {
            const hasGuard = this.squads.some(
              (other) =>
                !other.surrendered &&
                other.team !== sq.team &&
                other.embarkedVehicleId === null &&
                Math.hypot(other.x - sq.x, other.y - sq.y) < 185
            );
            if (hasGuard) {
              sq.prisonerEscapeTimer = 28;
            } else {
              sq.prisonerEscapeTimer -= dt;
              if (sq.prisonerEscapeTimer <= 0) {
                if (this.isVisibleTo('player', sq.x, sq.y)) {
                  this.notify(`Prisioneiros de ${sq.name} escaparam por falta de escolta!`, 'warn');
                }
                this.squads.splice(si, 1);
                continue;
              }
            }
          }
        } else {
          // Escorted toward prisonerOwner's Galpão or HQ
          const guardPresent = this.squads.some(
            (other) =>
              !other.surrendered &&
              other.team === sq.prisonerOwner &&
              other.embarkedVehicleId === null &&
              Math.hypot(other.x - sq.x, other.y - sq.y) < 230
          );
          const dropBuilding =
            this.buildings.find((b) => b.team === sq.prisonerOwner && b.kind === 'galpao' && b.progress >= 100) ||
            this.buildings.find((b) => b.team === sq.prisonerOwner && b.kind === 'hq');

          if (guardPresent || (dropBuilding && Math.hypot(dropBuilding.x - sq.x, dropBuilding.y - sq.y) < 340)) {
            sq.prisonerEscapeTimer = 28;
          } else {
            sq.prisonerEscapeTimer -= dt;
            if (sq.prisonerEscapeTimer <= 0) {
              if (sq.prisonerOwner === 'player' || this.isVisibleTo('player', sq.x, sq.y)) {
                this.notify(`Prisioneiros escoltados fugiram sem vigilância!`, 'warn');
              }
              this.squads.splice(si, 1);
              continue;
            }
          }

          if (dropBuilding) {
            const wp = this.steerAroundRiver(sq.x, sq.y, dropBuilding.x, dropBuilding.y, false);
            const pdx = wp.x - sq.x;
            const pdy = wp.y - sq.y;
            const pdist = Math.hypot(pdx, pdy);
            if (pdist > 14) {
              const step = Math.min(pdist, 36 * dt);
              sq.x += (pdx / pdist) * step;
              sq.y += (pdy / pdist) * step;
            }
            if (Math.hypot(dropBuilding.x - sq.x, dropBuilding.y - sq.y) < 130 && !sq.prisonerRewarded) {
              sq.prisonerRewarded = true;
              this.rewardCapturedPrisoners(sq.prisonerOwner, aliveSoldiers.length);
              this.squads.splice(si, 1);
              continue;
            }
          }
        }

        // Arrange kneeling/marching prisoners cleanly around squad center
        for (let i = 0; i < aliveSoldiers.length; i++) {
          const sol = aliveSoldiers[i];
          sol.action = 'surrendered';
          const a = (i / Math.max(1, aliveSoldiers.length)) * Math.PI * 2 + (sq.id % 5) * 0.4;
          const r = 10 + (i % 2) * 8;
          const tx = sq.x + Math.cos(a) * r;
          const ty = sq.y + Math.sin(a) * r;
          const sdx = tx - sol.x;
          const sdy = ty - sol.y;
          const sd = Math.hypot(sdx, sdy);
          if (sd > 2) {
            const step = Math.min(sd, 38 * dt);
            sol.x += (sdx / sd) * step;
            sol.y += (sdy / sd) * step;
            sol.walkPhase += dt * 7;
            sol.angle = Math.atan2(sdy, sdx);
          }
        }
        continue;
      }

      // Rebel return-to-post behavior: react to ANY hostile force entering alertRadius, return to post when clear
      if (sq.team === 'rebel') {
        const threat = this.findNearestGroundEnemy('rebel', sq.homePostX, sq.homePostY, sq.alertRadius);
        if (threat) {
          sq.targetX = threat.x;
          sq.targetY = threat.y;
          sq.order = 'attack_move';
        } else if (Math.hypot(sq.x - sq.homePostX, sq.y - sq.homePostY) > 45) {
          sq.targetX = sq.homePostX;
          sq.targetY = sq.homePostY;
          sq.order = 'move';
        } else {
          sq.order = 'idle';
        }
      }

      // Ammo is finite: NO passive regen out of combat. Resupply only at a
      // friendly HQ/Galpão/Quartel/Fábrica (240m, 12/s), at a stocked FOB
      // (handled in updateFobSupplyLines via its truck line), or — rebels
      // only — from the crate at their own post when no enemy is near.
      const nearSupplyHub = this.buildings.some(
        (b) =>
          b.team === sq.team &&
          b.progress >= 100 &&
          (b.kind === 'hq' || b.kind === 'galpao' || b.kind === 'quartel' || b.kind === 'fabrica_municao') &&
          Math.hypot(b.x - sq.x, b.y - sq.y) < 240
      );
      const nearCutFob = this.buildings.some(
        (b) =>
          b.team === sq.team &&
          b.kind === 'base_avancada' &&
          b.progress >= 100 &&
          b.fobSupply &&
          b.fobSupply.fobAmmo < 8 &&
          Math.hypot(b.x - sq.x, b.y - sq.y) < 265
      );
      const enemyNear = this.findNearestGroundEnemy(sq.team, sq.x, sq.y, 260);
      // Wider threat picture for individual decisions (cover side, breaking,
      // medic evacuation) — only paid for when somebody is actually under fire.
      const squadThreat =
        enemyNear ??
        (aliveSoldiers.some((s) => s.suppressed > 0.12)
          ? this.findNearestGroundEnemy(sq.team, sq.x, sq.y, 480)
          : null);
      if (nearSupplyHub) {
        sq.ammo = Math.min(sq.maxAmmo, sq.ammo + 12 * dt);
      }
      // Item 3: tropa de suprimento/logística — transfere munição do
      // próprio estoque aos pelotões amigos próximos (físico e finito:
      // quando o estoque dele seca, ele precisa voltar ao hub/FOB).
      // Fora de fogo, comida/água também levantam a moral devagar.
      if (!sq.surrendered && sq.embarkedVehicleId === null && sq.team !== 'rebel') {
        const supplier = this.squads.find(
          (o) =>
            o.id !== sq.id &&
            o.team === sq.team &&
            !o.surrendered &&
            o.embarkedVehicleId === null &&
            o.ammo > 18 &&
            o.soldiers.some((sol) => sol.state === 'alive' && sol.role === 'suprimento') &&
            Math.hypot(o.x - sq.x, o.y - sq.y) < 180
        );
        if (supplier) {
          if (sq.ammo < sq.maxAmmo) {
            const gain = Math.min(6 * dt, sq.maxAmmo - sq.ammo, (supplier.ammo - 18) / 0.55);
            if (gain > 0) {
              sq.ammo += gain;
              supplier.ammo -= gain * 0.55;
            }
          }
          if (!enemyNear && sq.moral < 100) sq.moral = Math.min(100, sq.moral + 0.5 * dt);
        }
      }
      if (
        sq.team === 'rebel' &&
        !enemyNear &&
        Math.hypot(sq.x - sq.homePostX, sq.y - sq.homePostY) < 95
      ) {
        sq.ammo = Math.min(sq.maxAmmo, sq.ammo + 4 * dt);
      }

      // One clear warning per dip (reset after a real resupply past 35%).
      if (sq.ammo > 35) {
        sq.ammoLowWarned = false;
        sq.ammoEmptyWarned = false;
      } else if (sq.team === 'player' && sq.ammo <= 0.5 && !sq.ammoEmptyWarned) {
        sq.ammoEmptyWarned = true;
        sq.ammoLowWarned = true;
        sq.speechText = 'Sem munição!';
        sq.speechTimer = 3;
        this.notify(
          `${sq.name} SEM MUNIÇÃO — não atira. Volte a Galpão/Quartel/Fábrica ou a uma FOB abastecida.`,
          'danger'
        );
      } else if (sq.team === 'player' && sq.ammo <= 20 && !sq.ammoLowWarned) {
        sq.ammoLowWarned = true;
        sq.speechText = 'Munição baixa!';
        sq.speechTimer = 2.6;
        this.notify(`${sq.name} com munição baixa (${Math.round(sq.ammo)}%). Planeje o retorno ao Galpão/Quartel/Fábrica ou FOB.`, 'warn');
      }

      // Morale surrender check (broken moral, out of ammo, or vastly
      // outnumbered/surrounded), rolled on a 0.5s decision tick per squad.
      // Applies to player squads too: broken and surrounded, they can give up.
      sq.surrenderCheckTimer -= dt;
      if (sq.surrenderCheckTimer <= 0) {
        sq.surrenderCheckTimer = 0.5;
        if (aliveSoldiers.length > 0 && sq.kind !== 'comandante') {
          const surrenderChance = this.computeSurrenderChancePerSec(sq, aliveSoldiers.length);
          if (surrenderChance > 0 && Math.random() < surrenderChance * 0.5) {
            this.surrenderSquad(sq);
            continue;
          }
        }
      }

      // Garrisoned squad behavior (windows + firing)
      if (sq.garrisonId !== null) {
        const ub = this.urbanBuildings.find((u) => u.id === sq.garrisonId);
        if (!ub || ub.damageState === 'ruina') {
          this.ungarrisonSquad(sq, true); // collapsed: scatter, no door file
        } else {
          sq.x = ub.x;
          sq.y = ub.y;
          for (let wi = 0; wi < aliveSoldiers.length; wi++) {
            const sol = aliveSoldiers[wi];
            sol.recoilTimer = Math.max(0, sol.recoilTimer - dt);
            sol.grenadeTimer = Math.max(0, sol.grenadeTimer - dt);
            sol.grenadeCooldown = Math.max(0, sol.grenadeCooldown - dt);
            // Rodada Q: espalhados pelos cômodos (interior NW do footprint),
            // visíveis no cutaway e perto das aberturas sul/leste.
            sol.x = ub.x + ((wi % 5) - 2) * (ub.width * 0.17);
            sol.y = ub.y + (wi < 5 ? -ub.height * 0.26 : ub.height * 0.02);
            sol.inCover = true;
            sol.trenchFlood = 0;
            sol.inTrench = false;
            sol.inCrater = false;
            sol.inWire = false;
            sol.mudDepth = 0;
            sol.floodExposure = Math.max(0, sol.floodExposure - dt * 0.6);
            sol.action = 'garrisoning';
            sol.crouched = sol.suppressed > 0.5;
            this.updateSoldierCombat(sq, sol, dt, true);
          }
          continue;
        }
      }

      // Exiting: file through the door one man at a time. The queue waits
      // inside (under the roof), the head crosses to the exit point, men
      // already out take a slot south of the door and can fire. A pending
      // order (move/attack set after ungarrison) only starts once the
      // last man is out — the squad never teleports through the wall.
      if (sq.garrisonTransition === 'exiting') {
        sq.garrisonDoorCooldown = Math.max(0, sq.garrisonDoorCooldown - dt);
        // Drop dead/downed from the file so it can never jam.
        sq.garrisonQueue = sq.garrisonQueue.filter((id) =>
          sq.soldiers.some((sol) => sol.id === id && sol.state === 'alive')
        );
        if (sq.garrisonQueue.length === 0 && sq.garrisonTransitionTimer > 0) {
          // Instant scatter (surrender/ruin): short cosmetic timer only.
          sq.garrisonTransitionTimer -= dt;
          if (sq.garrisonTransitionTimer <= 0) sq.garrisonTransition = 'none';
        } else if (sq.garrisonQueue.length === 0) {
          sq.garrisonTransition = 'none';
        } else {
          const doorX = sq.garrisonDoorX;
          const doorY = sq.garrisonDoorY;
          let outSlot = 0;
          for (const sol of aliveSoldiers) {
            sol.recoilTimer = Math.max(0, sol.recoilTimer - dt);
            sol.suppressed = Math.max(0, sol.suppressed - dt * 0.35);
            const qi = sq.garrisonQueue.indexOf(sol.id);
            if (qi === -1) {
              // Already out: fan into slots clear of the doorway.
              const tx = doorX + ((outSlot % 4) - 1.5) * 17;
              const ty = doorY + 34 + Math.floor(outSlot / 4) * 16;
              outSlot++;
              const dx = tx - sol.x;
              const dy = ty - sol.y;
              const d = Math.hypot(dx, dy);
              if (d > 3) {
                sol.angle = Math.atan2(dy, dx);
                sol.x += (dx / d) * Math.min(d, 58 * dt);
                sol.y += (dy / d) * Math.min(d, 58 * dt);
                sol.walkPhase += dt * 9;
                sol.action = 'exiting';
              } else {
                sol.action = 'idle';
              }
              if (sq.stance !== 'furtiva') this.updateSoldierCombat(sq, sol, dt, false);
              continue;
            }
            // In the file: head crosses the threshold, the rest shuffle up
            // to staging points inside, spaced so nobody stacks.
            const isHead = qi === 0;
            const tx = isHead ? doorX : doorX + (qi % 2 === 0 ? -9 : 9);
            const ty = isHead
              ? sq.garrisonDoorCooldown > 0
                ? doorY - 8
                : doorY + 16
              : doorY - 12 - qi * 11;
            const dx = tx - sol.x;
            const dy = ty - sol.y;
            const d = Math.hypot(dx, dy);
            sol.action = 'exiting';
            if (isHead && sq.garrisonDoorCooldown <= 0 && sol.y > doorY + 6) {
              // Crossed the threshold: next man may come through.
              sq.garrisonQueue.shift();
              sq.garrisonDoorCooldown = 0.28;
              sol.action = 'idle';
            } else if (d > 2.5) {
              // Only the head may pass the doorway line, and only when the
              // door cooldown has cleared — strictly one at a time.
              const mayCross = !isHead || sq.garrisonDoorCooldown <= 0 || sol.y > doorY - 4;
              if (mayCross) {
                sol.angle = Math.atan2(dy, dx);
                const spd = isHead ? 88 : 64;
                sol.x += (dx / d) * Math.min(d, spd * dt);
                sol.y += (dy / d) * Math.min(d, spd * dt);
                sol.walkPhase += dt * 10;
              }
            } else if (isHead && sq.garrisonDoorCooldown <= 0) {
              sq.garrisonQueue.shift();
              sq.garrisonDoorCooldown = 0.28;
              sol.action = 'idle';
            }
          }
          if (sq.garrisonQueue.length === 0) sq.garrisonTransition = 'none';
          continue;
        }
      }
      // An entering file abandoned by a fresh order dissolves cleanly
      // instead of leaving the squad stuck in the doorway fade.
      if (sq.garrisonTransition === 'entering' && sq.order !== 'garrison') {
        sq.garrisonTransition = 'none';
        sq.garrisonQueue = [];
      }

      // Check embark order arrival
      if (sq.order === 'embark' && sq.targetVehicleId !== null) {
        const veh = this.vehicles.find((v) => v.id === sq.targetVehicleId);
        if (!veh || veh.passengerSquadIds.length >= veh.spec.capacity) {
          sq.order = 'idle';
          sq.targetVehicleId = null;
        } else {
          sq.targetX = veh.x;
          sq.targetY = veh.y;
          if (Math.hypot(sq.x - veh.x, sq.y - veh.y) < 38) {
            sq.embarkedVehicleId = veh.id;
            veh.passengerSquadIds.push(sq.id);
            sq.selected = false;
            sq.order = 'idle';
            sq.targetVehicleId = null;
            veh.selected = true;
            this.notify(`Esquadrão embarcou em ${veh.spec.name}.`, 'info');
            continue;
          }
        }
      }

      // Check garrison order arrival through front doorway
      if (sq.order === 'garrison' && sq.targetBuildingId !== null) {
        const ub = this.urbanBuildings.find((u) => u.id === sq.targetBuildingId);
        if (!ub || ub.damageState === 'ruina' || ub.garrisonSquadIds.length > 0) {
          sq.order = 'idle';
          sq.garrisonTransition = 'none';
          sq.garrisonQueue = [];
          sq.targetBuildingId = null;
        } else {
          const doorX = ub.x;
          const doorY = ub.y + ub.height * 0.5 + 10;
          sq.garrisonDoorX = doorX;
          sq.garrisonDoorY = doorY;
          sq.targetX = doorX;
          sq.targetY = doorY;
          const distDoor = Math.hypot(sq.x - doorX, sq.y - doorY);
          if (distDoor < 30) {
            if (sq.garrisonTransition !== 'entering') {
              sq.garrisonTransition = 'entering';
              sq.garrisonTransitionTimer = 0;
              sq.garrisonDoorCooldown = 0;
              // Nearest the door enters first; the rest form a file behind
              // him instead of piling onto the threshold together.
              sq.garrisonQueue = [...aliveSoldiers]
                .sort((a, b) => Math.hypot(a.x - doorX, a.y - doorY) - Math.hypot(b.x - doorX, b.y - doorY))
                .map((sol) => sol.id);
            }
            sq.garrisonDoorCooldown = Math.max(0, sq.garrisonDoorCooldown - dt);
            sq.garrisonQueue = sq.garrisonQueue.filter((id) =>
              sq.soldiers.some((sol) => sol.id === id && sol.state === 'alive')
            );
            let insideSlot = 0;
            for (const sol of aliveSoldiers) {
              sol.recoilTimer = Math.max(0, sol.recoilTimer - dt);
              sol.suppressed = Math.max(0, sol.suppressed - dt * 0.35);
              const qi = sq.garrisonQueue.indexOf(sol.id);
              if (qi === -1) {
                // Already inside: take an interior slot (same layout the
                // garrison block uses) and cover the door from within.
                const wi = insideSlot++;
                sol.x = ub.x + ((wi % 5) - 2) * (ub.width * 0.17);
                sol.y = ub.y + (wi < 5 ? -ub.height * 0.26 : ub.height * 0.02);
                sol.inCover = true;
                sol.action = 'garrisoning';
                if (sq.stance !== 'furtiva') this.updateSoldierCombat(sq, sol, dt, true);
                continue;
              }
              const isHead = qi === 0;
              const tx = isHead ? doorX : doorX + (qi % 2 === 0 ? -9 : 9);
              const ty = isHead
                ? sq.garrisonDoorCooldown > 0
                  ? doorY + 8
                  : doorY - 14
                : doorY + 14 + qi * 13;
              const sdx = tx - sol.x;
              const sdy = ty - sol.y;
              const sd = Math.hypot(sdx, sdy);
              sol.action = 'entering';
              if (isHead && sq.garrisonDoorCooldown <= 0 && sol.y < doorY - 6) {
                sq.garrisonQueue.shift();
                sq.garrisonDoorCooldown = 0.28;
              } else if (sd > 2.5) {
                const mayCross = !isHead || sq.garrisonDoorCooldown <= 0 || sol.y < doorY + 4;
                if (mayCross) {
                  sol.angle = Math.atan2(sdy, sdx);
                  const spd = isHead ? 88 : 64;
                  sol.x += (sdx / sd) * Math.min(sd, spd * dt);
                  sol.y += (sdy / sd) * Math.min(sd, spd * dt);
                  sol.walkPhase += dt * 10;
                }
              } else if (isHead && sq.garrisonDoorCooldown <= 0) {
                sq.garrisonQueue.shift();
                sq.garrisonDoorCooldown = 0.28;
              }
            }
            if (sq.garrisonQueue.length === 0) {
              sq.garrisonId = ub.id;
              sq.garrisonTransition = 'none';
              ub.garrisonSquadIds.push(sq.id);
              ub.ownerTeam = sq.team;
              sq.order = 'idle';
              sq.targetBuildingId = null;
            }
            continue;
          }
        }
      }

      // Moral recovery, commander aura & veteran calming aura for nearby recruits
      const hasCmdAura = this.squads.some(
        (other) =>
          !other.surrendered &&
          other.team === sq.team &&
          other.kind === 'comandante' &&
          other.embarkedVehicleId === null &&
          Math.hypot(other.x - sq.x, other.y - sq.y) < 230
      );
      // Flooded-trench misery: exposure builds over ~45s standing in the
      // water, then morale drains (floored, so flooding alone never breaks
      // or surrenders a squad — it just makes holding the line costly).
      const floodedAlive = aliveSoldiers.filter((s) => s.trenchFlood > 0.35);
      const floodedFrac = aliveSoldiers.length > 0 ? floodedAlive.length / aliveSoldiers.length : 0;
      const avgFlood =
        floodedAlive.length > 0
          ? floodedAlive.reduce((sum, s) => sum + s.trenchFlood, 0) / floodedAlive.length
          : 0;
      if (!nearCutFob && !enemyNear) {
        const recovery = dt * (hasCmdAura ? 6.5 : 2.6) * (1 - 0.72 * floodedFrac);
        sq.moral = Math.min(100, sq.moral + recovery);
      }
      // Mud on the march + recent shelling grind squad morale down (floored
      // like flooding: misery alone never surrenders a squad, it makes the
      // next burst the one that breaks them). Deep dry trench shelters both.
      const mudFrac =
        aliveSoldiers.length > 0
          ? aliveSoldiers.filter((s) => s.mudDepth > 0.45 && !s.inTrench).length / aliveSoldiers.length
          : 0;
      const shelled = aliveSoldiers.filter((s) => s.bombardmentTimer > 0);
      const shelledFrac = aliveSoldiers.length > 0 ? shelled.length / aliveSoldiers.length : 0;
      const avgShell =
        shelled.length > 0
          ? shelled.reduce((sum, s) => sum + s.bombardmentIntensity, 0) / shelled.length
          : 0;
      if (mudFrac >= 0.5 && sq.order !== 'idle') {
        sq.moral = Math.max(Math.min(34, sq.moral), sq.moral - dt * 0.55 * mudFrac);
      }
      if (shelledFrac >= 0.4) {
        sq.moral = Math.max(
          Math.min(16, sq.moral),
          sq.moral - dt * 1.5 * avgShell * shelledFrac
        );
      }
      if (floodedFrac >= 0.4) {
        const exposure = Math.min(1, Math.max(...floodedAlive.map((s) => s.floodExposure)) / 45);
        // Floor at 28 for the flood drain only — never raise morale that
        // combat already pushed below it.
        sq.moral = Math.max(
          Math.min(28, sq.moral),
          sq.moral - dt * 1.05 * avgFlood * floodedFrac * exposure
        );
      }

      const veterans = aliveSoldiers.filter((s) => s.rank === 'veterano');
      for (const sol of aliveSoldiers) {
        if (sol.rank === 'recruta') {
          const nearVet = veterans.some((v) => Math.hypot(v.x - sol.x, v.y - sol.y) < 95);
          if (nearVet) {
            sol.moral = Math.min(100, sol.moral + 2.6 * dt);
            sol.suppressed = Math.max(0, sol.suppressed - 0.18 * dt);
          }
        }
        if (sol.suppressed > 0.25) {
          const moralDrop =
            sol.trait === 'nervoso' ? 3.2 : sol.trait === 'calmo_sob_fogo' ? 0.5 : 1.4;
          sol.moral = Math.max(5, sol.moral - moralDrop * dt);
        } else if (!nearCutFob && sol.trenchFlood <= 0.35) {
          sol.moral = Math.min(100, sol.moral + 2.2 * dt);
        }
        if (sol.bombardmentTimer > 0) {
          // Exposed under shellfire his nerve goes first; chest-deep in a
          // dry trench he mostly just flinches.
          const shelter = sol.inTrench && sol.trenchFlood < 0.4 ? 0.25 : sol.inCrater || sq.garrisonId !== null ? 0.55 : 1;
          const traitMult =
            sol.trait === 'nervoso' ? 1.4 : sol.trait === 'calmo_sob_fogo' || sol.trait === 'veterano_trincheira' ? 0.55 : 1;
          sol.moral = Math.max(
            Math.min(10, sol.moral),
            sol.moral - dt * 1.9 * sol.bombardmentIntensity * shelter * traitMult
          );
        }
        if (sol.mudDepth > 0.5 && !sol.inTrench && sq.order !== 'idle') {
          sol.moral = Math.max(Math.min(30, sol.moral), sol.moral - dt * 0.5 * sol.mudDepth);
        }
        if (sol.trenchFlood > 0.35) {
          const exposure = Math.min(1, sol.floodExposure / 45);
          const traitMult =
            sol.trait === 'veterano_trincheira' ? 0.45 : sol.trait === 'calmo_sob_fogo' ? 0.7 : sol.trait === 'nervoso' ? 1.35 : 1;
          sol.moral = Math.max(
            Math.min(18, sol.moral),
            sol.moral - dt * (0.4 + 0.85 * sol.trenchFlood) * exposure * traitMult
          );
        }
      }

      if (sq.moral < 22 && !sq.isRetreating && sq.team !== 'rebel') {
        sq.isRetreating = true;
        const retreatBase =
          sq.team === 'player'
            ? this.config.playerSide === 'west'
              ? this.westBase
              : this.eastBase
            : this.config.playerSide === 'west'
            ? this.eastBase
            : this.westBase;
        sq.targetX = retreatBase.x;
        sq.targetY = retreatBase.y;
        sq.order = 'move';
        sq.targetBuildingId = null;
        sq.targetTrenchId = null;
        sq.speechText = 'Moral baixa! Recuando!';
        sq.speechTimer = 2.6;
      } else if (sq.isRetreating && sq.moral > 55) {
        sq.isRetreating = false;
      }

      // Update downed soldiers & medic / drag rescue
      const medic = aliveSoldiers.find((s) => s.role === 'medico');
      const downedList = sq.soldiers.filter((s) => s.state === 'downed');

      for (const dSol of downedList) {
        dSol.downedTimer -= dt;
        if (dSol.downedTimer <= 0) {
          dSol.state = 'dead';
            dSol.deathTime = this.time;
          this.recordCasualty(sq.team);
        }
      }

      // Target coordinates for build / dig orders
      let activeWorkBuilding: Building | null = null;
      let activeDigTrench: TrenchSegment | null = null;
      let activeDrainTrench: TrenchSegment | null = null;
      if (sq.order === 'build' && sq.targetBuildingId !== null) {
        activeWorkBuilding = this.buildings.find((b) => b.id === sq.targetBuildingId && b.progress < 100) ?? null;
        if (!activeWorkBuilding) {
          sq.order = 'idle';
          sq.targetBuildingId = null;
        } else {
          sq.targetX = activeWorkBuilding.x;
          sq.targetY = activeWorkBuilding.y;
        }
      } else if (sq.order === 'dig' && sq.targetTrenchId !== null) {
        activeDigTrench = this.trenchSegments.find((t) => t.id === sq.targetTrenchId && t.progress < 100) ?? null;
        if (!activeDigTrench) {
          sq.order = 'idle';
          sq.targetTrenchId = null;
        } else {
          sq.targetX = (activeDigTrench.x1 + activeDigTrench.x2) * 0.5;
          sq.targetY = (activeDigTrench.y1 + activeDigTrench.y2) * 0.5;
        }
      } else if (sq.order === 'drain' && sq.targetTrenchId !== null) {
        activeDrainTrench =
          this.trenchSegments.find((t) => t.id === sq.targetTrenchId && t.flood > 0.02) ?? null;
        if (!activeDrainTrench) {
          sq.order = 'idle';
          sq.targetTrenchId = null;
        } else {
          sq.targetX = (activeDrainTrench.x1 + activeDrainTrench.x2) * 0.5;
          sq.targetY = (activeDrainTrench.y1 + activeDrainTrench.y2) * 0.5;
        }
      }
      const activeWorkTrench = activeDigTrench ?? activeDrainTrench;
      // Wire work (build own belt / cut a belt): same work-order shape.
      let activeWorkWire: WireSegment | null = null;
      if ((sq.order === 'wire' || sq.order === 'cut_wire') && sq.targetWireId !== null) {
        activeWorkWire =
          this.wireSegments.find(
            (w) => w.id === sq.targetWireId && (sq.order === 'cut_wire' || w.progress < 100)
          ) ?? null;
        if (!activeWorkWire) {
          sq.order = 'idle';
          sq.targetWireId = null;
        } else {
          sq.targetX = (activeWorkWire.x1 + activeWorkWire.x2) * 0.5;
          sq.targetY = (activeWorkWire.y1 + activeWorkWire.y2) * 0.5;
        }
      }

      // Squad center & movement
      const tpl = getSquadTemplateForFaction(sq.kind, sq.faction);
      let squadSpeed = tpl.speed;
      if (sq.isRetreating) squadSpeed *= 1.24;
      // Rain on the march + mud underfoot (surface-dependent) + wading out
      // of a flooded trench: the squad center slows with its soldiers.
      squadSpeed *= 1 - 0.05 * this.rainIntensity;
      // Mud holds the march: wet soil by surface, plus the mud actually
      // under the men's boots (crater bowls, flooded ditch). Inside a dry
      // trench network the duckboards keep them out of the worst of it.
      const onTrenchPath = sq.trenchPath.length > 0 && sq.trenchPathIdx < sq.trenchPath.length;
      squadSpeed *= onTrenchPath
        ? 1 - (1 - this.mudSpeedFactor(sq.x, sq.y, 'infantry')) * 0.35
        : this.mudSpeedFactor(sq.x, sq.y, 'infantry');
      if (aliveSoldiers.length > 0) {
        const meanFlood =
          aliveSoldiers.reduce((sum, s) => sum + s.trenchFlood, 0) / aliveSoldiers.length;
        squadSpeed *= 1 - 0.25 * meanFlood;
        const meanMud =
          aliveSoldiers.reduce((sum, s) => sum + s.mudDepth, 0) / aliveSoldiers.length;
        squadSpeed *= 1 - 0.22 * meanMud;
        // Entangled in hostile wire the whole squad crawls; own wire has
        // known gaps and only checks the pace.
        const wireFrac =
          aliveSoldiers.filter((s) => s.inWire).length / aliveSoldiers.length;
        if (wireFrac > 0) squadSpeed *= 1 - 0.55 * wireFrac;
      }

      // Protected movement: follow the trench-network route waypoint by
      // waypoint; the final target stays sq.targetX/Y for arrival/orders.
      let waypoint = this.steerAroundRiver(sq.x, sq.y, sq.targetX, sq.targetY, false);
      let pathRemaining = 0;
      if (onTrenchPath && (sq.order === 'move' || sq.order === 'attack_move')) {
        while (
          sq.trenchPathIdx < sq.trenchPath.length - 1 &&
          Math.hypot(sq.trenchPath[sq.trenchPathIdx].x - sq.x, sq.trenchPath[sq.trenchPathIdx].y - sq.y) <= 20
        ) {
          sq.trenchPathIdx++;
        }
        waypoint = sq.trenchPath[sq.trenchPathIdx];
        for (let pi = sq.trenchPathIdx; pi < sq.trenchPath.length; pi++) {
          const from = pi === sq.trenchPathIdx ? sq : sq.trenchPath[pi - 1];
          pathRemaining += Math.hypot(sq.trenchPath[pi].x - from.x, sq.trenchPath[pi].y - from.y);
        }
      } else if (sq.trenchPath.length > 0 && sq.order !== 'move' && sq.order !== 'attack_move') {
        sq.trenchPath = [];
        sq.trenchPathIdx = 0;
      }
      const dxSq = waypoint.x - sq.x;
      const dySq = waypoint.y - sq.y;
      const distSq = Math.hypot(dxSq, dySq);
      const finalDist = Math.hypot(sq.targetX - sq.x, sq.targetY - sq.y);

      // Pause advance during attack_move if enemy in effective range of the squad
      let engagePause = false;
      if (sq.order === 'attack_move' && aliveSoldiers.length > 0) {
        const maxRange = aliveSoldiers.reduce(
          (m, s) => Math.max(m, s.role === 'fpv' ? 420 : ROLE_STATS[s.role].range),
          175
        );
        const engageDist = Math.min(390, maxRange * 0.88);
        const threat = this.findNearestGroundEnemy(sq.team, sq.x, sq.y, engageDist);
        if (threat) engagePause = true;
        // Heavy suppression pins the squad: average suppression past the
        // squad's average tolerance (rank/courage/trait) stops the advance
        // until it decays. A plain 'move' order is never overridden.
        if (!engagePause && aliveSoldiers.length > 0) {
          let suppSum = 0;
          let tolSum = 0;
          for (const s of aliveSoldiers) {
            suppSum += s.suppressed;
            tolSum += this.suppressionTolerance(s);
          }
          if (suppSum / aliveSoldiers.length > tolSum / aliveSoldiers.length) engagePause = true;
        }
      }

      const stopDist = activeWorkBuilding ? Math.max(activeWorkBuilding.width, activeWorkBuilding.height) * 0.55 + 24 : activeWorkTrench || activeWorkWire ? 28 : 14;
      const travelDist = pathRemaining > 0 ? pathRemaining : distSq;
      const isMoving =
        travelDist > stopDist &&
        distSq > 2 &&
        (sq.order === 'move' ||
          sq.order === 'garrison' ||
          sq.order === 'embark' ||
          sq.order === 'build' ||
          sq.order === 'dig' ||
          sq.order === 'drain' ||
          sq.order === 'wire' ||
          sq.order === 'cut_wire' ||
          (sq.order === 'attack_move' && !engagePause));

      if (isMoving) {
        const step = Math.min(distSq, squadSpeed * dt);
        sq.x += (dxSq / distSq) * step;
        sq.y += (dySq / distSq) * step;
      } else if (finalDist <= 16 && (sq.order === 'move' || sq.order === 'attack_move')) {
        sq.order = 'idle';
        sq.trenchPath = [];
        sq.trenchPathIdx = 0;
      }

      // Choose optional drag rescuer (protetor or closest soldier if downed comrade is out of cover)
      let draggerId: number | null = null;
      let dragPatient: Soldier | null = null;
      if (downedList.length > 0 && sq.order !== 'move') {
        // Most urgent casualty first, not merely the first in the roster.
        dragPatient = [...downedList].sort((a, b) => a.downedTimer - b.downedTimer)[0];
        const protector =
          aliveSoldiers.find((s) => s.role !== 'medico' && s.trait === 'protetor_esquadrao') ??
          aliveSoldiers.find((s) => s.role !== 'medico');
        if (protector) {
          const protDist = Math.hypot(protector.x - dragPatient.x, protector.y - dragPatient.y);
          const medicDist = medic ? Math.hypot(medic.x - dragPatient.x, medic.y - dragPatient.y) : Infinity;
          // The medic owns the casualty; a comrade only drags when there is
          // no medic, or he is right there while the medic is far away —
          // never two men hauling the same patient in opposite directions.
          if (!medic || (protDist < 62 && medicDist > 140)) {
            draggerId = protector.id;
          }
        }
      }

      // Rank among squads sharing this build/dig job, so their soldiers
      // interleave around the site/trench instead of overlapping 1:1
      let workRank = 0;
      let workCount = 1;
      if (activeWorkBuilding || activeWorkTrench || activeWorkWire) {
        const peers = this.squads.filter(
          (o) =>
            o.team === sq.team &&
            (activeWorkBuilding
              ? o.order === 'build' && o.targetBuildingId === activeWorkBuilding.id
              : activeWorkWire
              ? (o.order === 'wire' || o.order === 'cut_wire') && o.targetWireId === activeWorkWire.id
              : (o.order === 'dig' || o.order === 'drain') && o.targetTrenchId === activeWorkTrench!.id)
        );
        workCount = Math.max(1, peers.length);
        workRank = Math.max(0, peers.findIndex((o) => o.id === sq.id));
      }

      // Update individual soldiers with natural organic scatter
      const moveAngle = distSq > 4 ? Math.atan2(dySq, dxSq) : (sq.team === 'enemy' ? Math.PI : 0);
      const cols = Math.min(4, Math.max(2, Math.ceil(sq.soldiers.length / 2)));

      for (let i = 0; i < sq.soldiers.length; i++) {
        const sol = sq.soldiers[i];
        if (sol.state !== 'alive') continue;

        // Suppression shakes off slower standing in floodwater; a man who
        // broke and is falling back shakes it off faster once moving rearward.
        sol.suppressed = Math.max(
          0,
          sol.suppressed -
            dt * (sol.inCover ? 0.62 : 0.35) * (1 - 0.45 * sol.trenchFlood) *
              (1 - 0.3 * sol.mudDepth) *
              (sol.bombardmentTimer > 0 ? 1 - 0.45 * sol.bombardmentIntensity : 1) *
              (sol.fallBackTimer > 0 ? 1.7 : 1)
        );
        sol.recoilTimer = Math.max(0, sol.recoilTimer - dt);
        sol.grenadeTimer = Math.max(0, sol.grenadeTimer - dt);
        sol.grenadeCooldown = Math.max(0, sol.grenadeCooldown - dt);
        sol.jumpTimer = Math.max(0, sol.jumpTimer - dt);
        sol.dragTargetId = null;
        // Suppression changes the body first: past ~60% of his tolerance he
        // crouches/kneels (renderer pose), moves slower and aims worse
        // (combat spread/rate/hesitation read the same tolerance).
        const solTol = this.suppressionTolerance(sol);
        const solFear = this.fearFactor(sol);
        sol.crouched = sol.suppressed > Math.max(0.3, solTol * 0.6) && sol.fallBackTimer <= 0;
        // Ao VER o inimigo de perto (antes do primeiro tiro), o homem
        // medroso já se abaixa; o veterano fica de pé mirando.
        if (
          !sol.crouched &&
          squadThreat &&
          solFear > 0.58 &&
          sol.role !== 'medico' &&
          sol.role !== 'fpv' &&
          sol.role !== 'morteiro' &&
          sol.fallBackTimer <= 0 &&
          Math.hypot(sol.x - squadThreat.x, sol.y - squadThreat.y) < 240
        ) {
          sol.crouched = true;
        }
        sol.fallBackCooldown = Math.max(0, sol.fallBackCooldown - dt);
        if (sol.fallBackTimer > 0) {
          sol.fallBackTimer = Math.max(0, sol.fallBackTimer - dt);
          sol.moral = Math.min(100, sol.moral + 1.6 * dt);
          sol.brokenTimer = 0;
        } else if (
          sol.suppressed > solTol + 0.28 &&
          sol.moral < 52 &&
          sol.fallBackCooldown <= 0 &&
          !sq.isRetreating &&
          sq.order !== 'move' &&
          sol.role !== 'medico'
        ) {
          // Pinned past tolerance with morale cracking: he breaks on his
          // own and falls back toward the squad/rear. Nervous recruits go
          // first; calm veterans hold far longer. Squad retreat (moral<22)
          // and surrender remain the squad-level outcomes above this.
          sol.brokenTimer += dt;
          const breakAfter =
            (sol.trait === 'nervoso' ? 1.3 : sol.trait === 'calmo_sob_fogo' || sol.rank === 'veterano' ? 3.4 : 2.2) *
            // Medo individual (rank/traço/coragem/moral): nervoso quebra
            // ~40% mais cedo, veterano firme segura ~20% mais.
            Math.max(0.55, 1.25 - solFear * 0.65) *
            // Shelling breaks men faster than rifle fire; deep trench holds
            // them, open ground and wire do not.
            (sol.bombardmentTimer > 0
              ? sol.inTrench && sol.trenchFlood < 0.4
                ? 1.25
                : 1 - 0.45 * sol.bombardmentIntensity
              : 1);
          if (sol.brokenTimer >= breakAfter) {
            sol.fallBackTimer = 2.4;
            sol.fallBackCooldown = 14;
            sol.brokenTimer = 0;
            sol.coverTargetX = null;
            sol.coverTargetY = null;
            if (sq.team === 'player' && sq.speechTimer <= 0) {
              sq.speechText = 'Recuando! Cobertura!';
              sq.speechTimer = 1.8;
            }
          }
        } else {
          sol.brokenTimer = Math.max(0, sol.brokenTimer - dt * 2);
        }

        // Medic rescue logic: own squad first (most urgent casualty),
        // otherwise the nearest incapacitated friendly within 190px.
        // A patient claimed via healingTargetId is not chased by two medics.
        // Evacuation: a casualty lying in the open under fire is dragged to
        // cover (or a nearby medical station) before treatment — treating
        // in the open is only for when he is already covered or critical.
        if (sol.role === 'medico' && sq.order !== 'move') {
          let patient: Soldier | null =
            [...downedList].sort((a, b) => a.downedTimer - b.downedTimer)[0] ?? null;
          if (!patient) {
            let bestDist = 190;
            for (const other of this.squads) {
              if (other.team !== sq.team || other.surrendered || other.embarkedVehicleId !== null || other.garrisonId !== null) continue;
              for (const cand of other.soldiers) {
                if (cand.state !== 'downed') continue;
                const claimed = this.squads.some((ms) =>
                  ms.soldiers.some((m) => m.state === 'alive' && m.role === 'medico' && m.id !== sol.id && m.healingTargetId === cand.id)
                );
                if (claimed) continue;
                const d = Math.hypot(cand.x - sol.x, cand.y - sol.y);
                if (d < bestDist) {
                  bestDist = d;
                  patient = cand;
                }
              }
            }
          }
          if (patient) {
            sol.healingTargetId = patient.id;
            if (sol.evacPatientId !== patient.id) {
              sol.evacPatientId = patient.id;
              sol.evacTargetX = null;
              sol.evacTargetY = null;
            }
            const pdx = patient.x - sol.x;
            const pdy = patient.y - sol.y;
            const pdist = Math.hypot(pdx, pdy);
            if (pdist > 14) {
              // Pinned medic: he ducks instead of sprinting across open
              // ground — unless the casualty is about to bleed out.
              if (sol.suppressed > solTol + 0.3 && patient.downedTimer > 4) {
                sol.action = 'idle';
                sol.crouched = true;
                continue;
              }
              sol.angle = Math.atan2(pdy, pdx);
              const medicSpeed = squadSpeed * 1.25 * (1 - sol.suppressed * 0.35);
              sol.x += Math.cos(sol.angle) * medicSpeed * dt;
              sol.y += Math.sin(sol.angle) * medicSpeed * dt;
              sol.walkPhase += dt * 12;
              sol.action = 'running';
            } else {
              // At the casualty: pick an evacuation destination once.
              if (sol.evacTargetX === null && patient.downedTimer > 3.5 && !patient.inCover) {
                const threatNear =
                  squadThreat !== null &&
                  Math.hypot(patient.x - squadThreat.x, patient.y - squadThreat.y) < 320;
                if (threatNear || sol.suppressed > 0.15) {
                  const cover = this.findNearestCover(patient.x, patient.y, 150, i, sq.x, sq.y, {
                    threat: squadThreat,
                    selfId: sol.id,
                    team: sq.team,
                  });
                  if (cover && Math.hypot(cover.x - patient.x, cover.y - patient.y) > 24) {
                    sol.evacTargetX = cover.x;
                    sol.evacTargetY = cover.y;
                  } else {
                    // No cover in reach: haul him to a nearby medical
                    // station instead (its aura revives/heals on arrival).
                    const station = this.buildings
                      .filter(
                        (b) =>
                          b.team === sq.team &&
                          b.kind === 'estacao_medica' &&
                          b.progress >= 100 &&
                          Math.hypot(b.x - patient.x, b.y - patient.y) < 185
                      )
                      .sort(
                        (a, b) =>
                          Math.hypot(a.x - patient.x, a.y - patient.y) -
                          Math.hypot(b.x - patient.x, b.y - patient.y)
                      )[0];
                    if (station) {
                      sol.evacTargetX = station.x;
                      sol.evacTargetY = station.y + station.height * 0.5 + 18;
                    }
                  }
                }
              }
              if (sol.evacTargetX !== null && sol.evacTargetY !== null && patient.downedTimer > 3.5) {
                // Dragging evacuation: slow, backward, buys the casualty
                // time but does not stabilize him like treatment does.
                sol.action = 'dragging';
                sol.dragTargetId = patient.id;
                sol.workAnimPhase += dt * 6;
                patient.downedTimer += dt * 0.5;
                const cdx = sol.evacTargetX - sol.x;
                const cdy = sol.evacTargetY - sol.y;
                const cdist = Math.hypot(cdx, cdy);
                if (cdist > 12) {
                  const pull = Math.min(cdist, 30 * dt);
                  sol.x += (cdx / cdist) * pull;
                  sol.y += (cdy / cdist) * pull;
                  patient.x = sol.x - (cdx / cdist) * 10;
                  patient.y = sol.y - (cdy / cdist) * 10;
                  sol.angle = Math.atan2(-cdy, -cdx);
                  sol.walkPhase += dt * 6.5;
                } else {
                  sol.evacTargetX = null;
                  sol.evacTargetY = null;
                  patient.inCover = true;
                }
              } else {
                sol.evacTargetX = null;
                sol.evacTargetY = null;
                sol.action = 'dragging';
                sol.dragTargetId = patient.id;
                const healSpeed = sq.team === 'player' && this.config.philosophy === 'humanitaria' ? 2.0 : 1.0;
                patient.downedTimer += dt * (1 + healSpeed);
                if (Math.random() < 0.2) {
                  this.particles.push({
                    x: patient.x,
                    y: patient.y - 6,
                    vx: 0,
                    vy: -14,
                    size: 4,
                    endSize: 2,
                    color: '#4ade80',
                    alpha: 0.9,
                    life: 0.5,
                    maxLife: 0.5,
                    kind: 'heal',
                  });
                }
                if (patient.downedTimer >= 15) {
                  patient.state = 'alive';
                  patient.hp = patient.maxHp * 0.65;
                  patient.crouched = false;
                  patient.brokenTimer = 0;
                  sol.healingTargetId = null;
                  sol.evacPatientId = null;
                  sq.speechText = 'Ferido resgatado!';
                  sq.speechTimer = 1.6;
                }
              }
            }
            continue;
          }
          sol.healingTargetId = null;
          sol.evacPatientId = null;
          sol.evacTargetX = null;
          sol.evacTargetY = null;
        }

        if (sol.role === 'medico' && sq.order === 'move') sol.healingTargetId = null;

        // Comrade drag-to-cover logic
        if (sol.id === draggerId && dragPatient) {
          const pdx = dragPatient.x - sol.x;
          const pdy = dragPatient.y - sol.y;
          const pdist = Math.hypot(pdx, pdy);
          if (pdist > 15) {
            sol.angle = Math.atan2(pdy, pdx);
            sol.x += Math.cos(sol.angle) * squadSpeed * 1.1 * dt;
            sol.y += Math.sin(sol.angle) * squadSpeed * 1.1 * dt;
            sol.walkPhase += dt * 10;
            sol.action = 'running';
          } else {
            sol.action = 'dragging';
            sol.dragTargetId = dragPatient.id;
            sol.workAnimPhase += dt * 6;
            dragPatient.downedTimer += dt * 0.45; // dragging buys time, does not stabilize forever
            const safeCover = this.findNearestCover(sol.x, sol.y, 130, i) ?? { x: sq.x, y: sq.y };
            const cdx = safeCover.x - sol.x;
            const cdy = safeCover.y - sol.y;
            const cdist = Math.hypot(cdx, cdy);
            if (cdist > 10) {
              const pull = Math.min(cdist, 26 * dt);
              const px = (cdx / cdist) * pull;
              const py = (cdy / cdist) * pull;
              sol.x += px;
              sol.y += py;
              dragPatient.x = sol.x - (cdx / cdist) * 10;
              dragPatient.y = sol.y - (cdy / cdist) * 10;
              sol.angle = Math.atan2(-cdy, -cdx); // faces dragged comrade while walking backward
              sol.walkPhase += dt * 6.5;
            }
          }
          continue;
        }

        // Calculate desired organic or work position
        let desiredX: number;
        let desiredY: number;

        if (activeWorkBuilding && !isMoving) {
          const a = ((i + workRank * sq.soldiers.length) / Math.max(1, sq.soldiers.length * workCount)) * Math.PI * 2;
          const rx = activeWorkBuilding.width * 0.52 + 16;
          const ry = activeWorkBuilding.height * 0.52 + 16;
          desiredX = activeWorkBuilding.x + Math.cos(a) * rx;
          desiredY = activeWorkBuilding.y + Math.sin(a) * ry;
        } else if (activeWorkWire && !isMoving) {
          // Spread along the belt; cutters kneel right at the wire, builders
          // work from their own side.
          const t =
            0.06 +
            0.88 * ((workRank + (i + 0.5) / Math.max(1, sq.soldiers.length)) / workCount);
          const sideDist = sq.order === 'cut_wire' ? 10 : 16;
          const side = ((i + workRank) % 2 === 0 ? 1 : -1) * sideDist;
          desiredX = activeWorkWire.x1 + (activeWorkWire.x2 - activeWorkWire.x1) * t + activeWorkWire.normalX * side;
          desiredY = activeWorkWire.y1 + (activeWorkWire.y2 - activeWorkWire.y1) * t + activeWorkWire.normalY * side;
        } else if (activeWorkTrench && !isMoving) {
          const t =
            0.06 +
            0.88 * ((workRank + (i + 0.5) / Math.max(1, sq.soldiers.length)) / workCount);
          // Drain crews work from the lip (24px out, clear of the water);
          // diggers stand closer to the cut.
          const sideDist = activeDrainTrench ? 24 : 14;
          const side = ((i + workRank) % 2 === 0 ? 1 : -1) * sideDist;
          desiredX = activeWorkTrench.x1 + (activeWorkTrench.x2 - activeWorkTrench.x1) * t + activeWorkTrench.normalX * side;
          desiredY = activeWorkTrench.y1 + (activeWorkTrench.y2 - activeWorkTrench.y1) * t + activeWorkTrench.normalY * side;
        } else {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const seed = sq.id * 17.3 + i * 29.7;
          const stagger = row % 2 === 1 ? 8 : -5;
          const jitterX = Math.sin(seed) * 7.5;
          const jitterY = Math.cos(seed * 1.37) * 6.5;
          const localX = (col - (cols - 1) / 2) * 23 + stagger + jitterX;
          const localY = (row - 0.5) * 21 + jitterY;
          const cosA = Math.cos(moveAngle - Math.PI / 2);
          const sinA = Math.sin(moveAngle - Math.PI / 2);
          desiredX = sq.x + localX * cosA - localY * sinA;
          desiredY = sq.y + localX * sinA + localY * cosA;
        }

        // Formation/work slots never target a rooftop: push the desired
        // point out of any building footprint before steering to it.
        if (!activeWorkTrench && !activeWorkWire) {
          const pushed = this.pushPointOutOfBuildings(desiredX, desiredY);
          desiredX = pushed.x;
          desiredY = pushed.y;
        }

        const prevInCover = sol.inCover;
        sol.inCover = false;
        sol.directionalCover = 0;

        // Autonomous cover seeking, fine-grained per soldier: he picks his
        // own nearby cover (trench, wall, sandbag post, barricade) inside
        // the squad order — on the shielded side of the threat, without
        // stealing a teammate's exact spot (reservation in findNearestCover),
        // leashed to the squad. Stationary/in-position men seek freely;
        // a man marching under heavy fire veers to cover beside his slot
        // without abandoning the advance; a plain move order is obeyed.
        sol.coverDecisionTimer -= dt;
        const underFire = sol.suppressed > 0.12;
        // Inimigo à vista (ainda sem tiro): já conta para buscar proteção,
        // na medida do medo de cada um.
        const threatDist = squadThreat
          ? Math.hypot(sol.x - squadThreat.x, sol.y - squadThreat.y)
          : Infinity;
        const threatVisible = threatDist < 360;
        const veerToCover =
          isMoving &&
          sq.order === 'attack_move' &&
          !sq.isRetreating &&
          (sol.suppressed > Math.max(0.45, solTol) ||
            // Marchando e viu o inimigo de perto: o medroso desvia para a
            // cobertura ao lado do slot sem abandonar o avanço; o firme segue.
            (threatDist < 260 && solFear > 0.55 && !prevInCover));
        if ((isMoving && !veerToCover) || activeWorkBuilding || activeWorkTrench || activeWorkWire || sol.fallBackTimer > 0) {
          sol.coverTargetX = null;
          sol.coverTargetY = null;
        } else {
          if (sol.coverDecisionTimer <= 0) {
            sol.coverDecisionTimer = veerToCover ? 0.35 : 0.55;
            // Already settled in cover: hold instead of drifting back to
            // formation between bursts; already covered at his slot (in a
            // trench/wall the squad was ordered into): don't leave it.
            const settled =
              sol.coverTargetX !== null &&
              sol.coverTargetY !== null &&
              Math.hypot(sol.x - sol.coverTargetX, sol.y - sol.coverTargetY) < 24;
            const coveredAtSlot =
              prevInCover &&
              sol.coverTargetX === null &&
              Math.hypot(sol.x - desiredX, sol.y - desiredY) < 26;
            if (!settled && !coveredAtSlot) {
              const roleBias =
                sol.role === 'sniper' || sol.role === 'mg' || sol.role === 'rocket' || sol.role === 'rebelde_rpg'
                  ? 25
                  : sol.role === 'medico'
                  ? -15
                  : 0;
              const seekRadius = veerToCover
                ? 62
                : underFire
                ? 95 + sol.suppressed * 55 + solFear * 35 + roleBias
                : threatVisible
                ? 55 + solFear * 85 + roleBias
                : 42 + roleBias;
              const cover = this.findNearestCover(desiredX, desiredY, seekRadius, i, sq.x, sq.y, {
                threat: squadThreat,
                selfId: sol.id,
                team: sq.team,
                preferTrench:
                  sol.trait === 'veterano_trincheira' || sol.role === 'mg' || sol.role === 'rocket',
              });
              // In peacetime only step to cover that is right beside his
              // slot — no wandering off formation for a distant wall. Com
              // inimigo à vista, o medroso aceita cobertura mais longe do
              // slot; o veterano só encosta na que está ao lado.
              const acceptDist = underFire
                ? Infinity
                : threatVisible
                ? 34 + solFear * 70
                : 38;
              if (cover && Math.hypot(cover.x - desiredX, cover.y - desiredY) <= acceptDist) {
                sol.coverTargetX = cover.x;
                sol.coverTargetY = cover.y;
              } else {
                sol.coverTargetX = null;
                sol.coverTargetY = null;
              }
            }
          }
          if (sol.coverTargetX !== null && sol.coverTargetY !== null) {
            desiredX = sol.coverTargetX;
            desiredY = sol.coverTargetY;
            sol.inCover = Math.hypot(sol.x - desiredX, sol.y - desiredY) < 22;
          }
        }
        // Broken man falling back: rearward from the threat, past the squad
        // center, spread laterally so two broken men don't stack. He does
        // not fire while falling back (combat gate below).
        if (sol.fallBackTimer > 0) {
          let awayX: number;
          let awayY: number;
          if (squadThreat) {
            const ad = Math.hypot(sq.x - squadThreat.x, sq.y - squadThreat.y) || 1;
            awayX = (sq.x - squadThreat.x) / ad;
            awayY = (sq.y - squadThreat.y) / ad;
          } else {
            const home =
              sq.team === 'player'
                ? this.config.playerSide === 'west'
                  ? this.westBase
                  : this.eastBase
                : this.config.playerSide === 'west'
                ? this.eastBase
                : this.westBase;
            const ad = Math.hypot(home.x - sq.x, home.y - sq.y) || 1;
            awayX = (home.x - sq.x) / ad;
            awayY = (home.y - sq.y) / ad;
          }
          const lateral = ((i % 3) - 1) * 16;
          desiredX = sq.x + awayX * 78 - awayY * lateral;
          desiredY = sq.y + awayY * 78 + awayX * lateral;
          const pushed = this.pushPointOutOfBuildings(desiredX, desiredY);
          desiredX = pushed.x;
          desiredY = pushed.y;
          sol.inCover = false;
        }
        // Standing inside a completed drawn trench or prefabricated trench
        // gives cover — degraded by flooding (he must stand higher in the
        // water to see/shoot, and the parapet slumps into mud).
        sol.trenchFlood = 0;
        sol.inTrench = false;
        for (const seg of this.trenchSegments) {
          if (seg.progress < 100) continue;
          const segDist = this.pointToSegmentInfo(sol.x, sol.y, seg.x1, seg.y1, seg.x2, seg.y2).dist;
          if (segDist <= 22) {
            sol.inCover = true;
            // Sunk chest-deep only over the pit itself (half-width ~11.5);
            // on the parapet edge he still gets cover standing up.
            sol.inTrench = segDist <= 15;
            sol.trenchFlood = seg.flood;
            sol.directionalCover = 1 - 0.45 * seg.flood;
            break;
          }
        }
        if (sol.trenchFlood === 0) {
          for (const b of this.buildings) {
            if (
              b.kind === 'trincheira' &&
              b.progress >= 100 &&
              Math.abs(sol.x - b.x) <= b.width * 0.55 &&
              Math.abs(sol.y - b.y) <= b.height * 0.75
            ) {
              sol.inCover = true;
              sol.inTrench = Math.abs(sol.x - b.x) <= b.width * 0.52 && Math.abs(sol.y - b.y) <= b.height * 0.62;
              sol.trenchFlood = b.flood ?? 0;
              break;
            }
          }
        }
        if (sol.trenchFlood > 0.35) {
          sol.floodExposure = Math.min(180, sol.floodExposure + dt);
        } else {
          sol.floodExposure = Math.max(0, sol.floodExposure - dt * 0.6);
        }
        // Shell crater: shallow cover when he drops into the bowl (never as
        // good as the deep trench), muddy floor that holds his boots.
        sol.inCrater = false;
        sol.craterDepth = 0;
        let craterMud = 0;
        for (const cr of this.craters) {
          const cd = Math.hypot(sol.x - cr.x, sol.y - cr.y);
          if (cd <= cr.radius * 0.92) {
            sol.inCrater = true;
            sol.craterDepth = cr.depth * (1 - (cd / Math.max(1, cr.radius)) * 0.45);
            craterMud = Math.max(craterMud, cr.mud);
            if (!sol.inTrench) sol.inCover = true;
            break;
          }
        }
        // Barbed wire: finished belt entangles him. Hostile wire strips his
        // cover (he is upright, snagged, in the open) unless he is already
        // down in a trench/crater; own wire only checks his pace.
        sol.inWire = false;
        let wireHostile = false;
        for (const w of this.wireSegments) {
          if (w.progress < 100) continue;
          if (this.pointToSegmentInfo(sol.x, sol.y, w.x1, w.y1, w.x2, w.y2).dist <= 13) {
            sol.inWire = true;
            wireHostile = this.areHostile(sq.team, w.team);
            break;
          }
        }
        if (sol.inWire && wireHostile && !sol.inTrench && !sol.inCrater) {
          sol.inCover = false;
          sol.crouched = false; // snagged upright: cannot duck into cover
          sol.suppressed = Math.min(1, sol.suppressed + dt * 0.1);
        }
        // Pular obstaculo: cruzar a borda da trincheira (entrar/sair)
        // ou entrar no arame em movimento dispara a animacao de pulo.
        if (
          (isMoving || sol.fallBackTimer > 0) &&
          sol.jumpTimer <= 0 &&
          (sol.inTrench !== sol.wasInTrench || (sol.inWire && !sol.wasInWire))
        ) {
          sol.jumpTimer = 0.55;
        }
        sol.wasInTrench = sol.inTrench;
        sol.wasInWire = sol.inWire;
        // Mud underfoot: soaked open soil, crater mud, flooded ditch water.
        const surface = roadSurfaceAt(sol.x, sol.y);
        const soilMud =
          surface === 'paved' ? this.groundWetness * 0.12
          : surface === 'dirt' ? this.groundWetness * 0.55
          : this.groundWetness * 0.42;
        sol.mudDepth = Math.max(
          0,
          Math.min(1, Math.max(soilMud, craterMud * 0.9, sol.trenchFlood * 0.85))
        );
        // Recent shelling still shaking him (bombardment morale, Rodada 3).
        if (sol.bombardmentTimer > 0) {
          sol.bombardmentTimer = Math.max(0, sol.bombardmentTimer - dt);
          if (sol.bombardmentTimer === 0) sol.bombardmentIntensity = 0;
          else sol.bombardmentIntensity = Math.max(0, sol.bombardmentIntensity - dt * 0.05);
        }
        for (const sm of this.smokes) {
          if (Math.hypot(sol.x - sm.x, sol.y - sm.y) <= sm.radius) {
            sol.inCover = true;
            break;
          }
        }

        const sdx = desiredX - sol.x;
        const sdy = desiredY - sol.y;
        const sdist = Math.hypot(sdx, sdy);
        const sprinting =
          sol.fallBackTimer > 0 || (isMoving && (sq.isRetreating || sq.order === 'move'));

        if (sdist > 3) {
          // Catch-up term: every living soldier keeps up with the squad center
          // instead of trailing behind in a clump.
          const catchUp = isMoving ? Math.min(70, sdist * 1.1) : 0;
          // Wading: up to -38% inside a brim-full trench.
          const wadeFactor = 1 - 0.38 * sol.trenchFlood;
          // Mud grips boots, crater rims must be climbed, hostile wire
          // snags every step (own wire: known gaps, half the check).
          const terrainFactor =
            (1 - 0.3 * sol.mudDepth) *
            (sol.inCrater && !sol.inTrench ? 1 - 0.22 * sol.craterDepth : 1) *
            (sol.inWire ? (wireHostile ? 0.34 : 0.68) : 1);
          // Hesitação no avanço: rumo ao inimigo visível, o medroso
          // encurta o passo (até ~-27%); veterano quase não sente.
          // Ordem 'move' e recuo nunca hesitam — obediência intacta.
          let hesitationFactor = 1;
          if (sq.order === 'attack_move' && squadThreat && !sprinting && sdist > 1) {
            const td = Math.hypot(squadThreat.x - sol.x, squadThreat.y - sol.y) || 1;
            const toward = ((squadThreat.x - sol.x) / td) * (sdx / sdist) +
              ((squadThreat.y - sol.y) / td) * (sdy / sdist);
            if (toward > 0.3 && td < 360) {
              hesitationFactor = 1 - solFear * 0.3 * (1 - td / 360) * toward;
            }
          }
          const moveSpd =
            (squadSpeed * (sprinting ? 1.25 : medic && downedList.length > 0 ? 0.9 : 1.12) + catchUp) *
            wadeFactor *
            terrainFactor *
            hesitationFactor *
            // Crouched under suppression he shuffles; falling back he runs.
            (sol.crouched && !sprinting ? 0.7 : 1);
          const step = Math.min(sdist, moveSpd * dt);
          sol.x += (sdx / sdist) * step;
          sol.y += (sdy / sdist) * step;
          // Boot splashes in floodwater / deep mud instead of dust.
          if (
            (sol.trenchFlood > 0.3 || (this.groundWetness > 0.55 && roadSurfaceAt(sol.x, sol.y) !== 'paved')) &&
            Math.random() < dt * 2.4 &&
            this.particles.length < 340
          ) {
            this.particles.push({
              x: sol.x + (Math.random() - 0.5) * 6,
              y: sol.y + 3,
              vx: (Math.random() - 0.5) * 16,
              vy: -8 - Math.random() * 10,
              size: 1.8,
              endSize: 5.5,
              color: sol.trenchFlood > 0.3 ? '#8fb0b5' : '#4a3826',
              alpha: 0.55,
              life: 0.32,
              maxLife: 0.32,
              kind: sol.trenchFlood > 0.3 ? 'splash' : 'mud',
            });
          }
          sol.walkPhase += dt * (sprinting ? 13 : isMoving ? 10 : 7.5);
          if (isMoving || sdist > 8) {
            sol.angle = Math.atan2(sdy, sdx);
          }
          if (sq.garrisonTransition !== 'exiting') {
            sol.action = sprinting ? 'running' : 'walking';
          }
        } else if (sq.garrisonTransition !== 'exiting') {
          sol.action = isMoving ? (sprinting ? 'running' : 'walking') : 'idle';
        }

        // Building / Trench digging worker animations when positioned on-site
        const pauseThresh =
          sol.trait === 'nervoso'
            ? 0.22
            : sol.trait === 'calmo_sob_fogo' || sol.trait === 'veterano_trincheira'
            ? 0.72
            : 0.45;
        if ((activeWorkTrench || activeWorkWire) && sdist <= 28 && sol.suppressed <= pauseThresh) {
          sol.action = 'digging';
          sol.workAnimPhase += dt * 5.2;
          const workSeg = (activeWorkTrench ?? activeWorkWire)!;
          const info = this.pointToSegmentInfo(sol.x, sol.y, workSeg.x1, workSeg.y1, workSeg.x2, workSeg.y2);
          sol.angle = Math.atan2(info.cy - sol.y, info.cx - sol.x);
          if (Math.random() < 0.03 && this.particles.length < 340) {
            // Draining tosses water/mud out of the ditch; digging in soaked
            // ground throws mud clods, not dust.
            const wetWork = activeDrainTrench !== null || this.groundWetness > 0.35;
            this.particles.push({
              x: sol.x + Math.cos(sol.angle) * 6,
              y: sol.y + Math.sin(sol.angle) * 6,
              vx: (Math.random() - 0.5) * 18,
              vy: -12 - Math.random() * 14,
              size: 2.2,
              endSize: 4.5,
              color: activeDrainTrench ? '#7d9aa0' : wetWork ? '#4a3826' : '#735a40',
              alpha: 0.65,
              life: 0.35,
              maxLife: 0.35,
              kind: activeDrainTrench ? 'splash' : wetWork ? 'mud' : 'dust',
            });
          }
        } else if (activeWorkBuilding && sdist <= 32 && sol.suppressed <= pauseThresh) {
          const carryingCycle = Math.floor(this.time * 0.75 + sol.id) % 3 === 0;
          sol.action = carryingCycle ? 'carrying' : 'building';
          sol.workAnimPhase += dt * 8.0;
          sol.angle = Math.atan2(activeWorkBuilding.y - sol.y, activeWorkBuilding.x - sol.x);
        }

        // Building collision push-out for non-garrisoned soldiers
        this.pushOutOfBuildings(sol);

        // Combat (don't fire while carrying material unless under immediate close threat)
        if (
          sq.stance !== 'furtiva' &&
          !sq.isRetreating &&
          sol.fallBackTimer <= 0 &&
          sol.action !== 'digging' &&
          sol.action !== 'building' &&
          sol.action !== 'carrying'
        ) {
          this.updateSoldierCombat(sq, sol, dt, false);
        }
      }

      // Soldier-vs-soldier separation (intra- and inter-squad) and
      // soldier-vs-vehicle hull push-out run once per tick for the whole
      // field in applyUnitSeparation(), after squads and vehicles moved.
      // Final building push-out for everyone (also covers medic/dragger
      // paths that `continue` early),
      // and while the squad is marching every living man reads as marching
      // (trench exit used to show only 2 of 10 moving).
      for (const sol of sq.soldiers) {
        if (sol.state !== 'alive') continue;
        this.pushOutOfBuildings(sol);
        if (isMoving && sq.garrisonTransition !== 'exiting' && sol.action !== 'dragging') {
          sol.action = sq.isRetreating || sq.order === 'move' ? 'running' : 'walking';
        }
      }
    }
  }

  /** Minimum ground spacing between units, so the bigger semi-realistic
   *  soldier (~46 visual height, scale.ts) does not draw stacked on top of
   *  the man beside him. The sprite height is mostly vertical screen
   *  extent; the ground footprint (shoulders/pack/weapon) is ~0.565 of it,
   *  hence a ~26 centre-to-centre floor at the current scale instead of
   *  the old intra-squad-only 15. Purely positional: no order, target,
   *  damage or range rule reads this — squad centres never move here, so
   *  embark/garrison arrival checks (centre-based) cannot be trapped.
   *
   *  Soldier-vs-soldier uses a spatial hash (cell = minDist, 3x3
   *  neighbourhood), so the pass stays O(n) at 300+ men instead of the old
   *  per-squad O(n^2) that also missed other squads entirely. Corrections
   *  are accumulated Jacobi-style and applied once, capped per tick, so a
   *  deep stack parts smoothly over a few ticks instead of popping.
   *
   *  Protected states keep their exact behaviour:
   *  - embarked, garrisoned, entering/exiting the door file and
   *    surrendered squads are excluded outright (interior/door/prisoner
   *    layouts are deliberately tight and must never jam);
   *  - a man dragging/treating a casualty is an immovable anchor — the
   *    other man steps aside, the drag is never broken;
   *  - men in a trench, in cover, working (dig/build/carry) or a medic
   *    with a claimed patient only yield a fraction (mobility), so
   *    separation slides them along their post instead of evicting them;
   *  - vehicles never move here: only the soldier is pushed out of the
   *    oriented hull rect (visual dims from scale.ts, same class mapping
   *    as the renderer), never the vehicle off its order/path. A squad
   *    embarking on that vehicle and men sunk in a trench are exempt
   *    from the hull push, so boarding and trench occupancy hold. */
  private applyUnitSeparation(dt: number) {
    const minDist = Math.max(22, Math.min(30, SOLDIER_VISUAL_HEIGHT * 0.565));
    const soldierRadius = minDist * 0.5;

    type SepEntry = { sol: Soldier; sq: Squad; mobility: number; dx: number; dy: number };
    const entries: SepEntry[] = [];
    for (const sq of this.squads) {
      if (
        sq.embarkedVehicleId !== null ||
        sq.garrisonId !== null ||
        sq.garrisonTransition !== 'none' ||
        sq.surrendered
      ) {
        continue;
      }
      for (const sol of sq.soldiers) {
        if (sol.state !== 'alive') continue;
        let mobility = 1;
        if (sol.action === 'dragging' || sol.dragTargetId !== null) {
          mobility = 0; // anchor: never break a drag/treatment
        } else {
          if (sol.inTrench) mobility = Math.min(mobility, 0.3);
          else if (sol.inCover) mobility = Math.min(mobility, 0.5);
          if (sol.action === 'digging' || sol.action === 'building' || sol.action === 'carrying') {
            mobility = Math.min(mobility, 0.35);
          }
          if (sol.healingTargetId !== null) mobility = Math.min(mobility, 0.25);
        }
        entries.push({ sol, sq, mobility, dx: 0, dy: 0 });
      }
    }
    if (entries.length === 0) return;

    // --- Soldier vs soldier (intra- and inter-squad, all teams) --------
    const cell = minDist;
    const buckets = new Map<number, number[]>();
    const keyOf = (cx: number, cy: number) => (cx + 512) * 4096 + (cy + 512);
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      const k = keyOf(Math.floor(e.sol.x / cell), Math.floor(e.sol.y / cell));
      const bucket = buckets.get(k);
      if (bucket) bucket.push(idx);
      else buckets.set(k, [idx]);
    }
    const minDistSq = minDist * minDist;
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      const cx = Math.floor(a.sol.x / cell);
      const cy = Math.floor(a.sol.y / cell);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const bucket = buckets.get(keyOf(gx, gy));
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue; // each pair once
            const b = entries[j];
            const totalMobility = a.mobility + b.mobility;
            if (totalMobility <= 0) continue;
            const dx = b.sol.x - a.sol.x;
            const dy = b.sol.y - a.sol.y;
            const dSq = dx * dx + dy * dy;
            if (dSq >= minDistSq) continue;
            const d = Math.sqrt(dSq);
            let nx: number;
            let ny: number;
            if (d > 0.01) {
              nx = dx / d;
              ny = dy / d;
            } else {
              // Exact stack: deterministic split direction from the ids,
              // stable across ticks (no random jitter while parting).
              const ang = (((a.sol.id * 31 + b.sol.id * 17) % 360) * Math.PI) / 180;
              nx = Math.cos(ang);
              ny = Math.sin(ang);
            }
            // Soft correction: most of the overlap per tick, split by
            // mobility (the anchored/covered man yields least). Stiff
            // enough to hold ~minDist even when two squads share one
            // rally and their formation slots coincide; the per-tick cap
            // below is what prevents popping in a deep stack.
            const correction = (minDist - d) * 0.8;
            const aShare = (correction * a.mobility) / totalMobility;
            const bShare = (correction * b.mobility) / totalMobility;
            a.dx -= nx * aShare;
            a.dy -= ny * aShare;
            b.dx += nx * bShare;
            b.dy += ny * bShare;
          }
        }
      }
    }

    // --- Soldier vs vehicle hull (soldier yields, vehicle never does) --
    for (const v of this.vehicles) {
      if (v.hp <= 0) continue;
      // Same spec->visual class mapping as renderer.vehicleClass().
      const cls =
        v.spec.id === 'rebel_technical'
          ? 'pickup'
          : v.spec.id === 'centauro2'
          ? 'centauro'
          : v.spec.turretStyle === 'artillery'
          ? 'artillery'
          : v.spec.wheels === 0
          ? v.spec.turretStyle === 'tank'
            ? 'mbt'
            : 'ifv'
          : v.spec.wheels === 4
          ? 'recon'
          : v.spec.wheels === 6
          ? 'apc6'
          : 'apc8';
      const { len, wid } = vehicleVisualDims(cls);
      const halfLen = len * 0.5;
      const halfWid = wid * 0.5;
      const broadRadius = Math.hypot(halfLen, halfWid) + soldierRadius;
      const cosA = Math.cos(v.angle);
      const sinA = Math.sin(v.angle);
      for (const e of entries) {
        if (e.mobility <= 0 || e.sol.inTrench) continue;
        // Boarding this vehicle: let them reach the hull and embark.
        if (e.sq.order === 'embark' && e.sq.targetVehicleId === v.id) continue;
        const rx = e.sol.x - v.x;
        const ry = e.sol.y - v.y;
        if (rx * rx + ry * ry > broadRadius * broadRadius) continue;
        // World -> vehicle local frame (x = hull forward).
        const lx = rx * cosA + ry * sinA;
        const ly = -rx * sinA + ry * cosA;
        const clampedX = Math.max(-halfLen, Math.min(halfLen, lx));
        const clampedY = Math.max(-halfWid, Math.min(halfWid, ly));
        let pushLocalX = 0;
        let pushLocalY = 0;
        if (clampedX === lx && clampedY === ly) {
          // Centre inside the hull (disembark drop, vehicle drove over
          // him): exit through the nearest face, plus his radius. The
          // per-tick cap below spreads the exit over a few ticks.
          const penX = halfLen - Math.abs(lx);
          const penY = halfWid - Math.abs(ly);
          if (penX < penY) pushLocalX = (lx >= 0 ? 1 : -1) * (penX + soldierRadius);
          else pushLocalY = (ly >= 0 ? 1 : -1) * (penY + soldierRadius);
        } else {
          const ox = lx - clampedX;
          const oy = ly - clampedY;
          const od = Math.hypot(ox, oy);
          if (od >= soldierRadius || od < 0.001) continue;
          const push = (soldierRadius - od) * 0.8;
          pushLocalX = (ox / od) * push;
          pushLocalY = (oy / od) * push;
        }
        // A hull parts even covered/working men, just a touch slower.
        const factor = Math.max(0.6, e.mobility);
        e.dx += (pushLocalX * cosA - pushLocalY * sinA) * factor;
        e.dy += (pushLocalX * sinA + pushLocalY * cosA) * factor;
      }
    }

    // --- Apply once, capped, never onto a rooftop or off the map -------
    const maxStep = Math.max(1.1, 160 * dt);
    for (const e of entries) {
      if (e.dx === 0 && e.dy === 0) continue;
      const d = Math.hypot(e.dx, e.dy);
      const scale = d > maxStep ? maxStep / d : 1;
      e.sol.x = Math.max(16, Math.min(WORLD_WIDTH - 16, e.sol.x + e.dx * scale));
      e.sol.y = Math.max(16, Math.min(WORLD_HEIGHT - 16, e.sol.y + e.dy * scale));
      this.pushOutOfBuildings(e.sol);
    }
  }

  private updateSoldierCombat(sq: Squad, sol: Soldier, dt: number, garrisoned: boolean) {
    // Recharge FPV operator drone stock between launches
    if (sol.role === 'fpv') {
      const fpvSpec = FPV_SQUAD_SPECS[sq.faction];
      if (sol.droneStock < 1) {
        sol.droneRecharge += dt;
        if (sol.droneRecharge >= fpvSpec.droneReload) {
          sol.droneStock = 1;
          sol.droneRecharge = 0;
        }
      }
    }

    // Magazine reload animation & timing
    if (sol.reloadTimer > 0) {
      sol.reloadTimer = Math.max(0, sol.reloadTimer - dt);
      sol.action = 'reloading';
      if (sol.reloadTimer <= 0) {
        sol.ammoInMag = sol.maxMag;
      }
      return;
    }

    sol.fireCooldown = Math.max(0, sol.fireCooldown - dt);
    if (sol.recoilTimer > 0 && sol.action !== 'walking' && sol.action !== 'running') {
      sol.action = 'firing';
    }
    if (sol.fireCooldown > 0) return;

    // Suppression past the soldier's tolerance makes him duck instead of
    // firing, scaled by how far past it he is; veterans and calm traits
    // rarely reach this, nervous recruits spend the burst crouched.
    const tol = this.suppressionTolerance(sol);
    if (sol.suppressed > tol && Math.random() < Math.min(0.65, (sol.suppressed - tol) * 1.5)) {
      sol.fireCooldown = 0.28;
      sol.crouched = true;
      return;
    }

    const stats = ROLE_STATS[sol.role];
    // Rain cuts spotting/engagement range (mortars, firing indirect, least).
    const rainRangeFactor =
      sol.role === 'fpv'
        ? 1 - 0.18 * this.rainIntensity
        : stats.kind === 'mortar'
        ? 1 - 0.07 * this.rainIntensity
        : 1 - 0.15 * this.rainIntensity;
    const effectiveRange =
      (sol.role === 'fpv' ? 420 * (garrisoned ? 1.15 : 1.0) : stats.range * (garrisoned ? 1.2 : 1.0)) *
      rainRangeFactor;

    // Every firing path pays squad ammo — no free AA/MG anti-drone fire.
    if (sq.ammo <= 0.5) return;

    // Anti-air check first for MANPADS / rebelde_aa (aircraft + FPV drones)
    if (stats.antiAir) {
      const air = this.aircraft.find(
        (a) => a.alive && this.areHostile(sq.team, a.team) && Math.hypot(a.x - sol.x, a.y - sol.y) <= effectiveRange
      );
      if (air) {
        sol.angle = Math.atan2(air.y - sol.y, air.x - sol.x);
        sq.ammo = Math.max(0, sq.ammo - 1.2);
        sol.fireCooldown = 1 / stats.fireRate;
        sol.recoilTimer = 0.2;
        sol.action = 'firing';
        this.fireProjectile(sq.team, sol.x, sol.y, air.x, air.y, stats.damage, stats.antiArmor, stats.splash, 'aa_missile', true, air.id, undefined, 1, { soldierId: sol.id, squadId: sq.id });
        return;
      }

      const drone = this.fpvDrones.find(
        (d) => this.areHostile(sq.team, d.team) && Math.hypot(d.x - sol.x, d.y - sol.y) <= effectiveRange * 1.12
      );
      if (drone) {
        sol.angle = Math.atan2(drone.y - sol.y, drone.x - sol.x);
        sq.ammo = Math.max(0, sq.ammo - 1.2);
        sol.fireCooldown = 1 / (stats.fireRate * 1.15);
        sol.recoilTimer = 0.2;
        sol.action = 'firing';
        this.fireProjectile(sq.team, sol.x, sol.y, drone.x, drone.y, stats.damage, 0, 12, 'aa_missile', true, undefined, drone.id, 1, { soldierId: sol.id, squadId: sq.id });
        return;
      }
    }

    // Machine gunner engages low FPV drones with tracer fire (3-5 hits:
    // 6 dmg vs 16-28 drone HP). AA buildings/MANPADS already covered this.
    if (sol.role === 'mg') {
      const drone = this.fpvDrones.find(
        (d) => this.areHostile(sq.team, d.team) && Math.hypot(d.x - sol.x, d.y - sol.y) <= effectiveRange * 1.05
      );
      if (drone) {
        sol.angle = Math.atan2(drone.y - sol.y, drone.x - sol.x);
        sq.ammo = Math.max(0, sq.ammo - 0.22);
        sol.fireCooldown = 0.42;
        sol.recoilTimer = 0.16;
        sol.action = 'firing';
        this.fireProjectile(sq.team, sol.x, sol.y, drone.x, drone.y, 6, 0, 0, 'tracer_mg', true, undefined, drone.id, 1, { soldierId: sol.id, squadId: sq.id });
        return;
      }
    }

    // FPV operator launches low-flying FPV drone(s)
    if (sol.role === 'fpv') {
      if (sol.droneStock <= 0 || sq.ammo < 6) return; // a launch costs 6 ammo, paid in full
      const fpvTarget = this.findNearestFpvTarget(sq.team, sol.x, sol.y, effectiveRange);
      if (!fpvTarget) return;
      const fpvSpec = FPV_SQUAD_SPECS[sq.faction];
      sol.angle = Math.atan2(fpvTarget.y - sol.y, fpvTarget.x - sol.x);
      sol.droneStock = 0;
      sol.droneRecharge = 0;
      sol.fireCooldown = fpvSpec.droneReload * (0.9 + Math.random() * 0.2);
      sol.recoilTimer = 0.18;
      sq.ammo = Math.max(0, sq.ammo - 6);
      this.launchFpvDrone(sq, sol, fpvTarget);
      return;
    }

    // Ground target selection. AT men (rocket/RPG) pick armor first: a
    // vehicle well inside range outranks nearer infantry, and a building
    // never eats a rocket while anything else is in reach.
    const isAT = sol.role === 'rocket' || sol.role === 'rebelde_rpg';
    const target = this.findNearestGroundEnemy(sq.team, sol.x, sol.y, effectiveRange, isAT);
    if (!target) return;

    sol.angle = Math.atan2(target.y - sol.y, target.x - sol.x);
    // Tuned so a full squad in sustained fire empties in roughly a minute,
    // not ~20s: logistics bites, but a firefight is still fightable.
    sq.ammo = Math.max(0, sq.ammo - (stats.kind === 'mortar' || stats.kind === 'rocket' ? 0.9 : 0.22));

    const vetBonus = 1 + sq.veterancy * 0.12 + (sol.rank === 'veterano' ? 0.12 : sol.rank === 'experiente' ? 0.05 : -0.05);
    const philRate = sq.team === 'player' && this.config.philosophy === 'implacavel' ? 1.18 : 1.0;
    const suppFactor = 1 - sol.suppressed * (0.68 - tol * 0.48);
    sol.fireCooldown =
      (1 / (stats.fireRate * vetBonus * philRate * Math.max(0.35, suppFactor))) *
      (0.9 + Math.random() * 0.2) *
      (1 + 0.18 * sol.trenchFlood); // fumbling reloads standing in water
    sol.recoilTimer = 0.16;
    sol.action = 'firing';

    sol.ammoInMag--;
    if (sol.ammoInMag <= 0) {
      sol.reloadTimer = sol.role === 'mg' ? 2.1 : sol.role === 'rocket' || sol.role === 'morteiro' ? 2.3 : 1.5;
    }

    // Accuracy spread: recruits scatter more, veterans shoot tighter, and
    // suppression widens spread far more for low-tolerance soldiers
    // (nervous recruit ~+95% at full suppression, calm veteran ~+30%).
    const spreadMult =
      (1 / Math.max(0.55, sol.accuracy)) *
      (1 + sol.suppressed * (1.35 - tol)) *
      (1 + 0.18 * this.rainIntensity) *
      (1 + 0.25 * sol.trenchFlood);

    // Granada: o granadeiro ja lobava em arco (kind mortar) — agora
    // com animacao de arremesso. O fuzileiro, de perto e de vez em
    // quando, troca o tiro por uma granada de mao em arco (splash).
    const targetDist = Math.hypot(target.x - sol.x, target.y - sol.y);
    const handGrenade =
      sol.role === 'fuzileiro' &&
      sol.grenadeCooldown <= 0 &&
      targetDist < 175 &&
      Math.random() < 0.55;
    if (sol.role === 'granadeiro' || handGrenade) {
      sol.grenadeTimer = 0.9;
      sol.recoilTimer = 0; // sem clarão: o braço arremessa
      if (handGrenade) sol.grenadeCooldown = 16 + Math.random() * 14;
    }
    this.fireProjectile(
      sq.team,
      sol.x + Math.cos(sol.angle) * 10,
      sol.y + Math.sin(sol.angle) * 10,
      target.x,
      target.y,
      handGrenade ? 30 * vetBonus : stats.damage * vetBonus,
      handGrenade ? 8 : stats.antiArmor,
      handGrenade ? 40 : stats.splash,
      handGrenade ? 'mortar' : stats.kind,
      false,
      undefined,
      undefined,
      spreadMult,
      { soldierId: sol.id, squadId: sq.id }
    );

  }

  private updateVehicles(dt: number) {
    for (let vi = this.vehicles.length - 1; vi >= 0; vi--) {
      const v = this.vehicles[vi];
      if (v.hp <= 0) {
        this.spawnExplosion(v.x, v.y, 48);
        // Leave a burnt wreck where it died (visual only, no collision)
        this.vehicleWrecks.push({
          id: v.id,
          team: v.team,
          faction: v.faction,
          spec: v.spec,
          x: v.x,
          y: v.y,
          angle: v.angle,
          turretAngle: v.turretAngle,
          age: 0,
          maxAge: 150,
        });
        if (this.vehicleWrecks.length > 26) this.vehicleWrecks.shift();
        if (v.team === 'player') this.stats.playerVehiclesLost++;
        else if (v.team === 'enemy') this.stats.enemyVehiclesLost++;
        // A lost vehicle costs 3 tickets (Fronteira), like 6 soldiers.
        if (this.config.mode === 'fronteira') {
          if (v.team === 'player') this.playerTickets = Math.max(0, this.playerTickets - 3);
          else if (v.team === 'enemy') this.enemyTickets = Math.max(0, this.enemyTickets - 3);
        }
        // Eject passengers with heavy damage
        for (const sqId of v.passengerSquadIds) {
          const sq = this.squads.find((s) => s.id === sqId);
          if (sq) {
            sq.embarkedVehicleId = null;
            sq.x = v.x;
            sq.y = v.y;
            for (const s of sq.soldiers) {
              if (s.state === 'alive') s.hp *= 0.45;
            }
          }
        }
        this.vehicles.splice(vi, 1);
        continue;
      }

      v.inWater = isPointInRiver(v.x, v.y);

      // Refuel near HQ/Oficina/Galpão, paid from the team fuel stock:
      // 10 tank/s at 0.2 stock per tank unit, so a full 100 tank costs 20
      // stock — about 2 min of the base 10/min fuel income. Empty stock,
      // no refuel (rebel technical has no stock and never burns fuel).
      const nearSupport = this.buildings.some(
        (b) =>
          b.team === v.team &&
          b.progress >= 100 &&
          (b.kind === 'hq' || b.kind === 'oficina' || b.kind === 'galpao') &&
          Math.hypot(b.x - v.x, b.y - v.y) < 170
      );
      if (nearSupport && v.fuel < v.spec.fuelCapacity && (v.team === 'player' || v.team === 'enemy')) {
        const econ = this.economy[v.team];
        const added = Math.min(v.spec.fuelCapacity - v.fuel, dt * 10, econ.fuel / 0.2);
        if (added > 0) {
          v.fuel += added;
          econ.fuel = Math.max(0, econ.fuel - added * 0.2);
        }
      } else if (v.fuel < v.spec.fuelCapacity && (v.team === 'player' || v.team === 'enemy')) {
        // Forward refuel: a stocked FOB feeds vehicles from its own fuel
        // stock (brought by convoy). Isolated, that stock only drains.
        const fob = this.buildings.find(
          (b) =>
            b.team === v.team &&
            b.kind === 'base_avancada' &&
            b.progress >= 100 &&
            b.fobSupply &&
            b.fobSupply.fobFuel > 0.5 &&
            Math.hypot(b.x - v.x, b.y - v.y) < 190
        );
        if (fob?.fobSupply) {
          const added = Math.min(v.spec.fuelCapacity - v.fuel, dt * 8, fob.fobSupply.fobFuel / 0.22);
          if (added > 0) {
            v.fuel += added;
            fob.fobSupply.fobFuel = Math.max(0, fob.fobSupply.fobFuel - added * 0.22);
          }
        }
      }

      // One clear warning per dip (reset after refuelling past 35).
      if (v.fuel > 35) {
        v.fuelLowWarned = false;
        v.fuelEmptyWarned = false;
      } else if (v.team === 'player' && v.fuel <= 0 && !v.fuelEmptyWarned) {
        v.fuelEmptyWarned = true;
        v.fuelLowWarned = true;
        this.notify(
          `${v.spec.name} SEM COMBUSTÍVEL — marcha lenta (18%). Reabasteça no HQ/Oficina/Galpão ou numa FOB com estoque.`,
          'danger'
        );
      } else if (v.team === 'player' && v.fuel <= 20 && v.spec.fuelBurnPerSec > 0 && !v.fuelLowWarned) {
        v.fuelLowWarned = true;
        this.notify(`${v.spec.name} com combustível baixo (${Math.round(v.fuel)}%). Planeje HQ/Oficina/Galpão ou FOB abastecida.`, 'warn');
      }

      // Repair by nearby Engenharia squad
      const engNear = this.squads.some(
        (s) => s.team === v.team && s.kind === 'engenharia' && s.embarkedVehicleId === null && Math.hypot(s.x - v.x, s.y - v.y) < 95
      );
      if (engNear && v.hp < v.spec.maxHp) {
        v.hp = Math.min(v.spec.maxHp, v.hp + dt * 22);
      }

      // Rebel patrol vehicle defense around central market post
      if (v.team === 'rebel') {
        const anchorB = this.capturePoints[1];
        const threat = this.findNearestGroundEnemy('rebel', anchorB.x, anchorB.y - 120, 420);
        if (threat) {
          v.targetX = threat.x;
          v.targetY = threat.y;
          v.order = 'attack_move';
        } else if (Math.hypot(v.x - anchorB.x, v.y - (anchorB.y - 120)) > 45) {
          v.targetX = anchorB.x;
          v.targetY = anchorB.y - 120;
          v.order = 'move';
        } else {
          v.order = 'idle';
        }
      }

      // Movement
      const waypoint = this.steerAroundRiver(v.x, v.y, v.targetX, v.targetY, v.spec.amphibious);
      const dx = waypoint.x - v.x;
      const dy = waypoint.y - v.y;
      const dist = Math.hypot(dx, dy);

      let pauseForTarget = false;
      if (v.order === 'attack_move') {
        const enemy = this.findNearestGroundEnemy(v.team, v.x, v.y, v.spec.range * 0.85 * (1 - 0.15 * this.rainIntensity));
        if (enemy) pauseForTarget = true;
      }

      if (dist > 14 && !pauseForTarget) {
        v.isMoving = true;
        // Empty tank = limp-home crawl at 18% speed (no burn, no soft-lock
        // far from base); a full tank still only lasts ~2-5 min of driving
        // at the spec burn rates (0.34-0.75/s), so fuel stays a real limit.
        const dryMult = v.fuel > 0 ? 1.0 : 0.18;
        const mudMult = v.inWater
          ? 1.0
          : this.mudSpeedFactor(v.x, v.y, v.spec.wheels === 0 ? 'tracked' : 'wheeled');
        // Crater bowls bog vehicles (wheeled worst); wire wraps axles of
        // wheeled vehicles and checks them, tracked hulls crush through
        // and tear the belt down as they cross.
        let terrainMult = 1;
        for (const cr of this.craters) {
          if (Math.hypot(v.x - cr.x, v.y - cr.y) <= cr.radius) {
            terrainMult *= 1 - (v.spec.wheels === 0 ? 0.18 : 0.34) * cr.depth * (0.5 + 0.5 * cr.mud);
            break;
          }
        }
        for (const w of this.wireSegments) {
          if (w.progress < 100) continue;
          if (this.pointToSegmentInfo(v.x, v.y, w.x1, w.y1, w.x2, w.y2).dist <= 20) {
            if (v.spec.wheels === 0) {
              terrainMult *= 0.82;
              w.hp -= 26 * dt;
              w.progress = Math.max(0, Math.min(w.progress, (w.hp / w.maxHp) * 100));
            } else {
              terrainMult *= 0.45;
              w.hp -= 7 * dt;
            }
            break;
          }
        }
        const speedMult = (v.inWater ? 0.58 : 1.0) * dryMult * mudMult * terrainMult;
        const targetAngle = Math.atan2(dy, dx);
        v.angle = targetAngle;
        const step = Math.min(dist, v.spec.speed * speedMult * dt);
        v.x += Math.cos(v.angle) * step;
        v.y += Math.sin(v.angle) * step;
        if (v.fuel > 0) v.fuel = Math.max(0, v.fuel - v.spec.fuelBurnPerSec * dt);

        if (Math.random() < 0.3) {
          // Dust plume on dry ground; mud spray / bow splash when soaked.
          const wet = v.inWater || this.groundWetness > 0.3;
          this.particles.push({
            x: v.x - Math.cos(v.angle) * 32,
            y: v.y - Math.sin(v.angle) * 32,
            vx: (Math.random() - 0.5) * (wet ? 26 : 10),
            vy: (Math.random() - 0.5) * 10 - (wet ? 12 : 0),
            size: v.inWater ? 5 : 4,
            endSize: wet ? 8 : 13,
            color: v.inWater ? '#a8c8cc' : wet ? '#4a3826' : '#967452',
            alpha: 0.45,
            life: 0.5,
            maxLife: 0.5,
            kind: v.inWater ? 'splash' : wet ? 'mud' : 'dust',
          });
        }
      } else {
        v.isMoving = false;
        if (dist <= 16) v.order = 'idle';
      }

      // Combat
      v.fireCooldown = Math.max(0, v.fireCooldown - dt);
      if (v.fireCooldown <= 0) {
        // AA movel (Gepard/Avenger/Pantsir/HQ-17/ZU rebelde): ceu
        // primeiro — aeronave, depois FPV — antes de qualquer alvo
        // terrestre. Sem alvo aereo, cai no combate normal abaixo.
        if (v.spec.antiAir) {
          const aaRange = v.spec.range * (1 - 0.15 * this.rainIntensity);
          const air = this.aircraft.find(
            (a) => a.alive && this.areHostile(v.team, a.team) && Math.hypot(a.x - v.x, a.y - v.y) <= aaRange
          );
          const drone = air
            ? undefined
            : this.fpvDrones.find(
                (d) => this.areHostile(v.team, d.team) && Math.hypot(d.x - v.x, d.y - v.y) <= aaRange * 0.92
              );
          const airTarget = air ?? drone;
          if (airTarget) {
            v.turretAngle = Math.atan2(airTarget.y - v.y, airTarget.x - v.x);
            v.fireCooldown = 1 / v.spec.fireRate;
            this.fireProjectile(
              v.team, v.x, v.y, airTarget.x, airTarget.y,
              v.spec.damage * (1 + v.veterancy * 0.06), v.spec.antiArmor, 16,
              'aa_missile', true, air?.id, drone?.id, 1, { vehicleId: v.id }
            );
            continue;
          }
        }
        const target = this.findNearestGroundEnemy(v.team, v.x, v.y, v.spec.range * (1 - 0.15 * this.rainIntensity));
        if (target) {
          v.turretAngle = Math.atan2(target.y - v.y, target.x - v.x);
          v.fireCooldown = 1 / v.spec.fireRate;
          const pKind =
            v.spec.turretStyle === 'tank'
              ? 'shell'
              : v.spec.turretStyle === 'artillery'
              ? 'mortar'
              : 'tracer_mg';
          const splash = v.spec.turretStyle === 'tank' ? 28 : v.spec.turretStyle === 'artillery' ? 54 : 0;
          this.fireProjectile(
            v.team,
            v.x + Math.cos(v.turretAngle) * (v.spec.turretStyle === 'tank' || v.spec.turretStyle === 'artillery' ? 52 : v.spec.turretStyle === 'autocannon' ? 40 : 30),
            v.y + Math.sin(v.turretAngle) * (v.spec.turretStyle === 'tank' || v.spec.turretStyle === 'artillery' ? 52 : v.spec.turretStyle === 'autocannon' ? 40 : 30),
            target.x,
            target.y,
            v.spec.damage * (1 + v.veterancy * 0.06),
            v.spec.antiArmor,
            splash,
            pKind,
            false,
            undefined,
            undefined,
            1,
            { vehicleId: v.id }
          );
        } else {
          v.turretAngle = v.angle;
        }
      }
    }
  }

  private updateAircraft(dt: number) {
    for (let i = this.aircraft.length - 1; i >= 0; i--) {
      const a = this.aircraft[i];
      if (!a.alive || a.hp <= 0) {
        this.spawnExplosion(a.x, a.y, 45);
        this.stats.aircraftShotDown++;
        this.notify(`${a.spec.name} foi abatido por defesa antiaérea!`, a.team === 'player' ? 'danger' : 'success');
        this.aircraft.splice(i, 1);
        continue;
      }

      const destX = a.payloadDelivered ? a.endX : a.targetX;
      const destY = a.payloadDelivered ? a.endY : a.targetY;
      const dx = destX - a.x;
      const dy = destY - a.y;
      const dist = Math.hypot(dx, dy);

      a.angle = Math.atan2(dy, dx);
      a.x += Math.cos(a.angle) * a.spec.speed * dt;
      a.y += Math.sin(a.angle) * a.spec.speed * dt;

      if (!a.payloadDelivered && dist < 55) {
        a.payloadDelivered = true;
        this.deliverAircraftPayload(a);
      }

      if (a.payloadDelivered && (a.x < -250 || a.x > WORLD_WIDTH + 250)) {
        this.aircraft.splice(i, 1);
      }
    }
  }

  private deliverAircraftPayload(a: AircraftSortie) {
    if (a.spec.kind === 'supply') {
      const team = a.team as 'player' | 'enemy';
      const bonus = a.spec.id === 'c17' ? 190 : a.spec.id === 'y20' ? 195 : 180;
      this.economy[team].supply = Math.min(this.economy[team].maxSupply, this.economy[team].supply + bonus);
      this.spawnPing(a.targetX, a.targetY, '#4ade80');
      if (team === 'player') {
        this.notify(`Carga aérea entregue (+${bonus} Supply)!`, 'success');
      }
    } else if (a.spec.kind === 'radar') {
      this.spawnPing(a.targetX, a.targetY, '#38bdf8');
      if (a.team === 'player') {
        this.notify(`${a.spec.name}: varredura de radar ativa no setor.`, 'info');
      }
    } else {
      // Strike / CAS / Helicopter attack (explosion audio via spawnExplosion)
      for (let k = 0; k < 4; k++) {
        const bx = a.targetX + (Math.random() - 0.5) * a.spec.radius * 0.9;
        const by = a.targetY + (Math.random() - 0.5) * a.spec.radius * 0.9;
        this.applySplashDamage(a.team, bx, by, a.spec.radius * 0.72, a.spec.damage * 0.45, a.spec.damage * 0.6, 'shell');
        this.spawnExplosion(bx, by, 44);
      }
    }
  }

  private computeSurrenderChancePerSec(sq: Squad, aliveCount: number): number {
    let hostilePower = 0;
    let friendlyPower = aliveCount;

    for (const other of this.squads) {
      if (other.surrendered || other.embarkedVehicleId !== null) continue;
      const d = Math.hypot(other.x - sq.x, other.y - sq.y);
      if (d > 265) continue;
      const cnt = other.soldiers.filter((s) => s.state === 'alive').length;
      if (this.areHostile(sq.team, other.team)) hostilePower += cnt;
      else if (other.team === sq.team && other.id !== sq.id) friendlyPower += cnt;
    }

    for (const v of this.vehicles) {
      const d = Math.hypot(v.x - sq.x, v.y - sq.y);
      if (d > 265) continue;
      if (this.areHostile(sq.team, v.team)) hostilePower += 5;
      else if (v.team === sq.team) friendlyPower += 5;
    }

    if (hostilePower < 2) return 0;
    const ratio = hostilePower / Math.max(1, friendlyPower);

    const lowMorale = sq.moral < 22;
    const outOfAmmo = sq.ammo <= 2 && sq.moral < 48;
    const surrounded = ratio >= 2.5 && sq.moral < 42;
    // Sustained shelling of exposed men: broken nerve + hostile power near
    // is enough even before morale fully collapses. Men in a deep trench
    // do not count as exposed.
    const aliveNow = sq.soldiers.filter((s) => s.state === 'alive');
    const exposedShelled =
      aliveNow.length > 0 &&
      aliveNow.filter((s) => s.bombardmentTimer > 0 && !s.inTrench).length / aliveNow.length >= 0.5;
    const shelledBroken = exposedShelled && sq.moral < 34 && ratio >= 1.4;
    if (!lowMorale && !outOfAmmo && !surrounded && !shelledBroken) return 0;

    let rate = 0.2;
    const alive = sq.soldiers.filter((s) => s.state === 'alive');
    const avgCourage = alive.length > 0 ? alive.reduce((a, s) => a + s.courage, 0) / alive.length : 50;
    rate *= Math.max(0.45, Math.min(1.05, 1.25 - avgCourage / 100));
    if (ratio >= 3.0) rate *= 2.5;
    else if (ratio >= 2.0) rate *= 1.65;
    if (sq.ammo <= 2) rate *= 1.8;
    if (sq.moral < 12) rate *= 2.1;
    if (shelledBroken) rate *= 1.7;
    if (sq.team === 'player') rate *= 0.45;
    return rate;
  }

  private surrenderSquad(sq: Squad) {
    sq.surrendered = true;
    sq.isRetreating = false;
    sq.order = 'idle';
    sq.selected = false;
    if (sq.garrisonId !== null) this.ungarrisonSquad(sq, true);
    sq.prisonerOwner = null;
    sq.prisonerEscapeTimer = 28;
    sq.prisonerRewarded = false;
    sq.speechText = 'Rendição! Bandeira branca!';
    sq.speechTimer = 3.2;
    if (this.isVisibleTo('player', sq.x, sq.y) || sq.team === 'player') {
      this.notify(`${sq.name} baixou armas e se rendeu! Aproxime tropas para capturar.`, 'info');
    }
  }

  private rewardCapturedPrisoners(owner: TeamId, aliveCount: number) {
    if (owner === 'enemy') {
      this.economy.enemy.supply = Math.min(this.economy.enemy.maxSupply, this.economy.enemy.supply + 55);
      return;
    }
    if (owner !== 'player') return;

    this.stats.prisonersCaptured += aliveCount;
    const phil = this.config.philosophy;
    let supplyGain = 65;

    if (phil === 'humanitaria') {
      supplyGain = 75 + aliveCount * 10;
      for (const s of this.squads) {
        if (s.team === 'player' && !s.surrendered) {
          s.moral = Math.min(100, s.moral + 10);
        }
      }
      const enemyRef =
        this.buildings.find((b) => b.team === 'enemy') || this.squads.find((s) => s.team === 'enemy');
      if (enemyRef) {
        this.intelReveals.push({ team: 'player', x: enemyRef.x, y: enemyRef.y, radius: 280, timer: 10 });
      }
      this.notify(`Prisioneiros escoltados (+${supplyGain} Supply, +Moral e informação — Humanitária)!`, 'success');
    } else if (phil === 'tatica') {
      supplyGain = 50 + aliveCount * 6;
      const targets = [
        ...this.squads.filter((s) => s.team === 'enemy' && !s.surrendered).slice(0, 1),
        ...this.buildings.filter((b) => b.team === 'enemy' && b.kind !== 'hq').slice(0, 1),
      ];
      for (const t of targets) {
        this.intelReveals.push({ team: 'player', x: t.x, y: t.y, radius: 340, timer: 14 });
      }
      this.notify(`Inteligência tática extraída de prisioneiros (+${supplyGain} Supply e posição revelada)!`, 'success');
    } else if (phil === 'economica') {
      supplyGain = 65 + aliveCount * 8;
      this.notify(`Prisioneiros entregues ao Galpão (+${supplyGain} Supply — Econômica).`, 'success');
    } else {
      // Implacavel earns less capturing prisoners
      supplyGain = 25 + aliveCount * 3;
      this.notify(`Prisioneiros interrogados (+${supplyGain} Supply reduzido — Implacável).`, 'info');
    }

    this.economy.player.supply = Math.min(this.economy.player.maxSupply, this.economy.player.supply + supplyGain);
    tacticalAudio.playOrder();
  }

  private findNearestFpvTarget(
    team: TeamId,
    x: number,
    y: number,
    range: number
  ): { targetKind: FpvDrone['targetKind']; targetId: number; x: number; y: number } | null {
    let best: { targetKind: FpvDrone['targetKind']; targetId: number; x: number; y: number; score: number } | null = null;

    // Prefer light vehicles / trucks / garrisons first (modern FPV priority)
    for (const v of this.vehicles) {
      if (!this.areHostile(team, v.team)) continue;
      const d = Math.hypot(v.x - x, v.y - y);
      if (d > range) continue;
      const isLight = v.spec.wheels > 0 || v.spec.maxHp < 550;
      const score = d - (isLight ? 95 : 20);
      if (!best || score < best.score) {
        best = { targetKind: 'vehicle', targetId: v.id, x: v.x, y: v.y, score };
      }
    }

    for (const f of this.farms) {
      if (f.ownerTeam === 'neutral' || !this.areHostile(team, f.ownerTeam) || f.truck.state === 'destroyed') continue;
      const d = Math.hypot(f.truck.x - x, f.truck.y - y);
      if (d <= range) {
        const score = d - 70;
        if (!best || score < best.score) {
          best = { targetKind: 'truck', targetId: f.id, x: f.truck.x, y: f.truck.y, score };
        }
      }
    }

    for (const b of this.buildings) {
      if (b.kind !== 'base_avancada' || !b.fobSupply || !this.areHostile(team, b.team)) continue;
      if (b.fobSupply.truckState === 'destroyed') continue;
      const d = Math.hypot(b.fobSupply.truckX - x, b.fobSupply.truckY - y);
      if (d <= range) {
        const score = d - 75;
        if (!best || score < best.score) {
          best = { targetKind: 'fob_truck', targetId: b.id, x: b.fobSupply.truckX, y: b.fobSupply.truckY, score };
        }
      }
    }

    for (const ub of this.urbanBuildings) {
      if (ub.damageState === 'ruina' || ub.garrisonSquadIds.length === 0) continue;
      const hasHostile = ub.garrisonSquadIds.some((id) => {
        const s = this.squads.find((sq) => sq.id === id);
        return s && !s.surrendered && this.areHostile(team, s.team);
      });
      if (!hasHostile) continue;
      const d = Math.hypot(ub.x - x, ub.y - y);
      if (d <= range) {
        const score = d - 65;
        if (!best || score < best.score) {
          best = { targetKind: 'garrison', targetId: ub.id, x: ub.x, y: ub.y, score };
        }
      }
    }

    for (const sq of this.squads) {
      if (sq.surrendered || !this.areHostile(team, sq.team) || sq.embarkedVehicleId !== null || sq.garrisonId !== null) continue;
      const d = Math.hypot(sq.x - x, sq.y - y);
      if (d <= range) {
        const score = d;
        if (!best || score < best.score) {
          best = { targetKind: 'squad', targetId: sq.id, x: sq.x, y: sq.y, score };
        }
      }
    }

    for (const b of this.buildings) {
      if (!this.areHostile(team, b.team)) continue;
      const d = Math.hypot(b.x - x, b.y - y);
      if (d <= range + 20) {
        const score = d + 45;
        if (!best || score < best.score) {
          best = { targetKind: 'building', targetId: b.id, x: b.x, y: b.y, score };
        }
      }
    }

    return best ? { targetKind: best.targetKind, targetId: best.targetId, x: best.x, y: best.y } : null;
  }

  private launchFpvDrone(
    sq: Squad,
    sol: Soldier,
    target: { targetKind: FpvDrone['targetKind']; targetId: number; x: number; y: number }
  ) {
    const spec = FPV_SQUAD_SPECS[sq.faction];
    const count = spec.droneSwarmCount;
    for (let i = 0; i < count; i++) {
      const offsetA = (i - (count - 1) * 0.5) * 0.32;
      const rainSpread = spec.droneSpread * (1 + 0.5 * this.rainIntensity); // wet lens, gusty
      const tx = target.x + (Math.random() - 0.5) * rainSpread;
      const ty = target.y + (Math.random() - 0.5) * rainSpread;
      const dx = tx - sol.x;
      const dy = ty - sol.y;
      const baseA = Math.atan2(dy, dx) + offsetA;
      this.fpvDrones.push({
        id: this.uid(),
        team: sq.team,
        faction: sq.faction,
        x: sol.x + Math.cos(baseA) * 10,
        y: sol.y + Math.sin(baseA) * 10,
        startX: sol.x,
        startY: sol.y,
        targetX: tx,
        targetY: ty,
        targetKind: target.targetKind,
        targetId: target.targetId,
        vx: Math.cos(baseA) * spec.droneSpeed,
        vy: Math.sin(baseA) * spec.droneSpeed,
        speed: spec.droneSpeed,
        hp: spec.droneHp,
        maxHp: spec.droneHp,
        damage: spec.droneDamage,
        antiArmor: spec.droneAntiArmor,
        splashRadius: spec.droneSplash,
        spread: spec.droneSpread,
        color: spec.droneColor,
        accentColor: spec.droneAccent,
        unstable: spec.unstable,
        lostLock: false,
        terminal: false,
        life: 0,
        maxLife: 3.1,
        sourceSoldierId: sol.id,
        sourceSquadId: sq.id,
      });
      this.stats.fpvDronesLaunched++;
    }
    tacticalAudio.playWeapon('fpv', sol.x, sol.y);
  }

  private updateFpvDrones(dt: number) {
    for (let i = this.fpvDrones.length - 1; i >= 0; i--) {
      const d = this.fpvDrones[i];
      d.life += dt;

      if (d.hp <= 0) {
        this.stats.fpvDronesShotDown++;
        this.spawnExplosion(d.x, d.y, 12);
        this.fpvDrones.splice(i, 1);
        continue;
      }

      // Check smoke interference along current drone path
      if (!d.lostLock) {
        for (const sm of this.smokes) {
          if (Math.hypot(d.x - sm.x, d.y - sm.y) <= sm.radius + 10) {
            d.lostLock = true;
            d.targetX += (Math.random() - 0.5) * 90;
            d.targetY += (Math.random() - 0.5) * 90;
            break;
          }
        }
      }

      // Check intact urban building occlusion (unless that building IS the garrison target)
      if (!d.lostLock) {
        for (const ub of this.urbanBuildings) {
          if (ub.kind === 'praca' || ub.damageState === 'ruina') continue;
          if (d.targetKind === 'garrison' && d.targetId === ub.id) continue;
          if (Math.abs(d.x - ub.x) <= ub.width * 0.48 && Math.abs(d.y - ub.y) <= ub.height * 0.48) {
            d.lostLock = true;
            this.spawnExplosion(d.x, d.y, 10);
            this.fpvDrones.splice(i, 1);
            d.hp = -999;
            break;
          }
        }
        if (d.hp === -999) continue;
      }

      // Rebel improvised drone instability
      if (d.unstable && !d.lostLock) {
        if (d.life > 0.35 && Math.random() < 0.09 * dt) {
          d.lostLock = true;
          d.targetX += (Math.random() - 0.5) * 110;
          d.targetY += (Math.random() - 0.5) * 110;
        }
      }

      // Track live target if lock intact
      if (!d.lostLock) {
        if (d.targetKind === 'vehicle') {
          const v = this.vehicles.find((x) => x.id === d.targetId);
          if (v) {
            d.targetX = v.x;
            d.targetY = v.y;
          }
        } else if (d.targetKind === 'truck') {
          const f = this.farms.find((x) => x.id === d.targetId && x.truck.state !== 'destroyed');
          if (f) {
            d.targetX = f.truck.x;
            d.targetY = f.truck.y;
          }
        } else if (d.targetKind === 'fob_truck') {
          const fb = this.buildings.find((x) => x.id === d.targetId && x.fobSupply && x.fobSupply.truckState !== 'destroyed');
          if (fb?.fobSupply) {
            d.targetX = fb.fobSupply.truckX;
            d.targetY = fb.fobSupply.truckY;
          }
        } else if (d.targetKind === 'squad') {
          const sq = this.squads.find((x) => x.id === d.targetId && !x.surrendered);
          if (sq) {
            d.targetX = sq.x;
            d.targetY = sq.y;
          }
        }
      }

      const dx = d.targetX - d.x;
      const dy = d.targetY - d.y;
      const dist = Math.hypot(dx, dy);

      d.terminal = !d.lostLock && dist <= 135;
      const curSpeed = (d.terminal ? d.speed * 1.18 : d.speed) * (1 - 0.12 * this.rainIntensity);

      if (dist > 4) {
        const wobble =
          (d.unstable ? Math.sin(d.life * 22) * 0.12 : 0) +
          Math.sin(d.life * 17 + d.id) * 0.05 * this.rainIntensity;
        const angle = Math.atan2(dy, dx) + wobble;
        d.vx = Math.cos(angle) * curSpeed;
        d.vy = Math.sin(angle) * curSpeed;
      }

      d.x += d.vx * dt;
      d.y += d.vy * dt;

      if (dist < 15 || d.life >= d.maxLife) {
        this.detonateFpvDrone(d);
        this.fpvDrones.splice(i, 1);
      }
    }
  }

  private detonateFpvDrone(d: FpvDrone) {
    const source: ShotSource | undefined =
      d.sourceSoldierId !== undefined ? { soldierId: d.sourceSoldierId, squadId: d.sourceSquadId } : undefined;
    this.spawnExplosion(d.x, d.y, Math.max(18, d.splashRadius * 0.8));

    // High damage to light vehicles/trucks & garrisons, reduced vs heavy tracked armor & buildings
    for (const v of this.vehicles) {
      if (!this.areHostile(d.team, v.team)) continue;
      const dist = Math.hypot(v.x - d.x, v.y - d.y);
      if (dist <= d.splashRadius + 16) {
        const isHeavyArmor = v.spec.wheels === 0 && v.spec.maxHp >= 600;
        const mult = isHeavyArmor ? 0.35 : 2.15;
        this.damageVehicle(v, (d.antiArmor * 0.8 + d.damage * 0.35) * mult, source);
      }
    }

    for (const f of this.farms) {
      if (f.ownerTeam === 'neutral' || !this.areHostile(d.team, f.ownerTeam) || f.truck.state === 'destroyed') continue;
      if (Math.hypot(f.truck.x - d.x, f.truck.y - d.y) <= d.splashRadius + 16) {
        f.truck.hp -= d.damage * 2.1;
      }
    }

    for (const b of this.buildings) {
      if (b.kind !== 'base_avancada' || !b.fobSupply || !this.areHostile(d.team, b.team)) continue;
      if (b.fobSupply.truckState === 'destroyed') continue;
      if (Math.hypot(b.fobSupply.truckX - d.x, b.fobSupply.truckY - d.y) <= d.splashRadius + 16) {
        b.fobSupply.truckHp -= d.damage * 2.1;
      }
    }

    for (const sq of this.squads) {
      if (sq.surrendered || !this.areHostile(d.team, sq.team) || sq.embarkedVehicleId !== null) continue;
      for (const sol of sq.soldiers) {
        if (sol.state !== 'alive') continue;
        const dist = Math.hypot(sol.x - d.x, sol.y - d.y);
        if (dist <= d.splashRadius + 10) {
          const garrisonBoost = sq.garrisonId !== null ? 1.85 : 1.0;
          const falloff = 1 - (dist / (d.splashRadius + 14)) * 0.5;
          sol.hp -= d.damage * garrisonBoost * falloff;
          this.damageSoldierRecord(sol, d.damage * garrisonBoost * falloff, source);
          sol.suppressed = Math.min(1, sol.suppressed + 0.45);
          sq.moral = Math.max(0, sq.moral - 5.5);
          if (sol.hp <= 0) {
            this.handleSoldierDownOrDead(sq, sol, d.team, source);
          }
        }
      }
    }

    for (const b of this.buildings) {
      if (!this.areHostile(d.team, b.team)) continue;
      if (Math.hypot(b.x - d.x, b.y - d.y) <= d.splashRadius + 24) {
        b.hp -= d.damage * 0.25 * this.turretDamageMult(b);
        b.record.damageTaken += d.damage * 0.25 * this.turretDamageMult(b);
        this.creditDamage(source, d.damage * 0.25);
      }
    }
  }

  private updateIntelReveals(dt: number) {
    for (let i = this.intelReveals.length - 1; i >= 0; i--) {
      this.intelReveals[i].timer -= dt;
      if (this.intelReveals[i].timer <= 0) {
        this.intelReveals.splice(i, 1);
      }
    }
  }

  // --- Battle-history attribution (item 1) --------------------------------
  // Every projectile/FPV carries its shooter; damage and kills are credited
  // to that soldier/vehicle/building, and an "engagement" (batalha) is
  // counted when combat resumes after >45s quiet.
  private touchRecord(rec: { battles: number; lastCombatAt: number }) {
    if (this.time - rec.lastCombatAt > 45) rec.battles++;
    rec.lastCombatAt = this.time;
  }

  private creditDamage(source: ShotSource | undefined, dmg: number) {
    if (!source || dmg <= 0) return;
    if (source.vehicleId !== undefined) {
      const v = this.vehicles.find((x) => x.id === source.vehicleId);
      if (v) {
        this.touchRecord(v.record);
        v.record.damageDealt += dmg;
        v.xp += dmg * 0.02;
        this.updateVehicleVeterancy(v);
      }
    } else if (source.soldierId !== undefined && source.squadId !== undefined) {
      const sol = this.squads.find((x) => x.id === source.squadId)?.soldiers.find((x) => x.id === source.soldierId);
      if (sol) {
        this.touchRecord(sol.record);
        sol.record.damageDealt += dmg;
      }
    } else if (source.buildingId !== undefined) {
      const b = this.buildings.find((x) => x.id === source.buildingId);
      if (b) {
        this.touchRecord(b.record);
        b.record.damageDealt += dmg;
      }
    }
  }

  private creditKill(source: ShotSource | undefined, vehicleKill: boolean) {
    if (!source) return;
    if (source.vehicleId !== undefined) {
      const v = this.vehicles.find((x) => x.id === source.vehicleId);
      if (v) {
        this.touchRecord(v.record);
        v.record.kills++;
        if (vehicleKill) v.record.vehicleKills++;
        v.xp += vehicleKill ? 30 : 12;
        this.updateVehicleVeterancy(v);
      }
    } else if (source.soldierId !== undefined && source.squadId !== undefined) {
      const sol = this.squads.find((x) => x.id === source.squadId)?.soldiers.find((x) => x.id === source.soldierId);
      if (sol) {
        this.touchRecord(sol.record);
        sol.record.kills++;
        if (vehicleKill) sol.record.vehicleKills++;
      }
    } else if (source.buildingId !== undefined) {
      const b = this.buildings.find((x) => x.id === source.buildingId);
      if (b) {
        this.touchRecord(b.record);
        b.record.kills++;
        if (vehicleKill) b.record.vehicleKills++;
      }
    }
  }

  private updateVehicleVeterancy(v: Vehicle) {
    v.veterancy = v.xp >= 150 ? 3 : v.xp >= 80 ? 2 : v.xp >= 30 ? 1 : 0;
  }

  /** Apply damage to a vehicle and write it into both histories. */
  private damageVehicle(v: Vehicle, dmg: number, source?: ShotSource) {
    if (dmg <= 0) return;
    const wasAlive = v.hp > 0;
    v.hp -= dmg;
    this.touchRecord(v.record);
    v.record.damageTaken += dmg;
    this.creditDamage(source, dmg);
    if (wasAlive && v.hp <= 0 && !v.killCredited) {
      v.killCredited = true;
      this.creditKill(source, true);
    }
  }

  private damageSoldierRecord(sol: Soldier, dmg: number, source?: ShotSource) {
    this.touchRecord(sol.record);
    sol.record.damageTaken += dmg;
    this.creditDamage(source, dmg);
  }

  private fireProjectile(
    team: TeamId,
    startX: number,
    startY: number,
    tx: number,
    ty: number,
    damage: number,
    antiArmor: number,
    splashRadius: number,
    kind: Projectile['kind'],
    isAntiAir: boolean,
    targetAircraftId?: number,
    targetDroneId?: number,
    spreadMult = 1,
    source?: ShotSource
  ) {
    if (source?.vehicleId !== undefined) {
      const v = this.vehicles.find((x) => x.id === source.vehicleId);
      if (v) {
        this.touchRecord(v.record);
        v.record.shotsFired++;
      }
    } else if (source?.soldierId !== undefined && source.squadId !== undefined) {
      const sol = this.squads.find((x) => x.id === source.squadId)?.soldiers.find((x) => x.id === source.soldierId);
      if (sol) {
        this.touchRecord(sol.record);
        sol.record.shotsFired++;
      }
    } else if (source?.buildingId !== undefined) {
      const b = this.buildings.find((x) => x.id === source.buildingId);
      if (b) {
        this.touchRecord(b.record);
        b.record.shotsFired++;
      }
    }
    const baseSpread = kind === 'mortar' ? 28 : kind === 'tracer_mg' ? 14 : 8;
    const spread = baseSpread * spreadMult;
    const targetX = tx + (Math.random() - 0.5) * spread;
    const targetY = ty + (Math.random() - 0.5) * spread;
    const dx = targetX - startX;
    const dy = targetY - startY;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const speed =
      kind === 'sniper'
        ? 920
        : kind === 'shell'
        ? 680
        : kind === 'mortar'
        ? 290
        : kind === 'aa_missile'
        ? 580
        : kind === 'fpv'
        ? 250
        : 620;
    const maxLife = isAntiAir ? Math.max(1.5, dist / speed + 0.55) : Math.min(2.2, dist / speed + 0.04);

    this.projectiles.push({
      id: this.uid(),
      team,
      x: startX,
      y: startY,
      startX,
      startY,
      targetX,
      targetY,
      vx: (dx / dist) * speed,
      vy: (dy / dist) * speed,
      speed,
      damage,
      antiArmor,
      splashRadius,
      kind,
      life: 0,
      maxLife,
      isAntiAir,
      targetAircraftId,
      targetDroneId,
      sourceSoldierId: source?.soldierId,
      sourceSquadId: source?.squadId,
      sourceVehicleId: source?.vehicleId,
      sourceBuildingId: source?.buildingId,
    });

    // Procedural weapon audio: kind + muzzle position; the audio module
    // spatializes against the camera and throttles/caps voices itself.
    tacticalAudio.playWeapon(kind, startX, startY);

    if (kind !== 'fpv' && this.particles.length < 340) {
      this.particles.push({
        x: startX,
        y: startY,
        vx: (dx / dist) * 28,
        vy: (dy / dist) * 28,
        size: kind === 'shell' || kind === 'mortar' ? 7 : 3.8,
        endSize: 1,
        color: '#fde68a',
        alpha: 0.92,
        life: 0.08,
        maxLife: 0.08,
        kind: 'spark',
      });
    }
  }

  private projectileSource(p: Projectile): ShotSource | undefined {
    if (p.sourceVehicleId !== undefined) return { vehicleId: p.sourceVehicleId };
    if (p.sourceSoldierId !== undefined) return { soldierId: p.sourceSoldierId, squadId: p.sourceSquadId };
    if (p.sourceBuildingId !== undefined) return { buildingId: p.sourceBuildingId };
    return undefined;
  }

  private updateProjectiles(dt: number) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life += dt;

      if (p.isAntiAir && p.targetAircraftId) {
        const air = this.aircraft.find((a) => a.id === p.targetAircraftId && a.alive);
        if (air) {
          const dx = air.x - p.x;
          const dy = air.y - p.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          p.vx = (dx / dist) * p.speed;
          p.vy = (dy / dist) * p.speed;
          if (dist < 24) {
            const wasAlive = air.hp > 0;
            air.hp -= p.damage;
            this.creditDamage(this.projectileSource(p), p.damage);
            if (wasAlive && air.hp <= 0) this.creditKill(this.projectileSource(p), true);
            this.spawnExplosion(p.x, p.y, 20);
            this.projectiles.splice(i, 1);
            continue;
          }
        }
      }

      if (p.isAntiAir && p.targetDroneId) {
        const drone = this.fpvDrones.find((d) => d.id === p.targetDroneId);
        if (drone) {
          const dx = drone.x - p.x;
          const dy = drone.y - p.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          p.vx = (dx / dist) * p.speed;
          p.vy = (dy / dist) * p.speed;
          if (dist < 22) {
            const wasAlive = drone.hp > 0;
            drone.hp -= p.damage;
            this.creditDamage(this.projectileSource(p), p.damage);
            if (wasAlive && drone.hp <= 0) this.creditKill(this.projectileSource(p), false);
            this.spawnExplosion(p.x, p.y, 10);
            this.projectiles.splice(i, 1);
            continue;
          }
        }
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (p.life >= p.maxLife) {
        if (p.splashRadius > 0) {
          this.applySplashDamage(p.team, p.x, p.y, p.splashRadius, p.damage, p.antiArmor, p.kind, this.projectileSource(p));
          this.spawnExplosion(p.x, p.y, p.splashRadius * 0.75);
        } else {
          this.applyPointDamage(p.team, p.x, p.y, p.damage, p.antiArmor, p.startX, p.startY, this.projectileSource(p));
          if (this.particles.length < 430) {
            // Round I: impact reads by surface — water splash, concrete
            // chips + grey dust, dirt-road tan puff, earth/mud by wetness.
            const surface = this.surfaceAt(p.x, p.y);
            const wet = this.groundWetness > 0.3 || this.rainIntensity > 0.2;
            const seed = Math.random();
            if (surface === 'water') {
              this.particles.push({
                x: p.x, y: p.y,
                vx: (Math.random() - 0.5) * 22, vy: -16 - Math.random() * 16,
                size: 2.6, endSize: 9.5, color: '#a9c8ce', alpha: 0.65,
                life: 0.42, maxLife: 0.42, kind: 'splash', seed,
              });
            } else if (surface === 'concrete') {
              this.particles.push({
                x: p.x, y: p.y,
                vx: (Math.random() - 0.5) * 16, vy: -8 - Math.random() * 8,
                size: 2.6, endSize: 8.5, color: '#a8a49a', alpha: 0.55,
                life: 0.38, maxLife: 0.38, kind: 'dust', seed,
              });
              for (let k = 0; k < 3; k++) {
                const a = Math.random() * Math.PI * 2;
                const spd = 26 + Math.random() * 48;
                this.particles.push({
                  x: p.x, y: p.y,
                  vx: Math.cos(a) * spd, vy: Math.sin(a) * spd * 0.55 - 26,
                  size: 1.9, endSize: 1.4, color: k === 0 ? '#c9c4b8' : '#7c786e',
                  alpha: 0.9, life: 0.5, maxLife: 0.5, kind: 'debris', seed: Math.random(),
                });
              }
              this.particles.push({
                x: p.x, y: p.y,
                vx: -p.vx * 0.08, vy: -p.vy * 0.08 - 10,
                size: 2.4, endSize: 0.9, color: '#fbbf24', alpha: 0.9,
                life: 0.16, maxLife: 0.16, kind: 'spark', seed,
              });
            } else {
              this.particles.push({
                x: p.x, y: p.y,
                vx: (Math.random() - 0.5) * (wet ? 30 : 15),
                vy: -7 - Math.random() * (wet ? 18 : 11),
                size: 2.6, endSize: wet ? 8.5 : 8,
                color: surface === 'dirt' ? '#a08158' : wet ? '#5c4630' : '#7d6a4e',
                alpha: 0.55, life: 0.36, maxLife: 0.36,
                kind: wet ? 'splash' : 'dust', seed,
              });
              for (let k = 0; k < 2; k++) {
                const a = Math.random() * Math.PI * 2;
                const spd = 20 + Math.random() * 36;
                this.particles.push({
                  x: p.x, y: p.y,
                  vx: Math.cos(a) * spd, vy: Math.sin(a) * spd * 0.55 - 30,
                  size: 2, endSize: 1.6, color: wet ? '#42301e' : '#5c4830',
                  alpha: 0.85, life: 0.52, maxLife: 0.52,
                  kind: wet ? 'mud' : 'debris', seed: Math.random(),
                });
              }
            }
          }
        }
        this.projectiles.splice(i, 1);
      }
    }
  }

  private applyPointDamage(
    attackerTeam: TeamId,
    x: number,
    y: number,
    damage: number,
    antiArmor: number,
    shooterX?: number,
    shooterY?: number,
    source?: ShotSource
  ) {
    // Check enemy soldiers (skip surrendered prisoners — cease fire / no execution)
    for (const sq of this.squads) {
      if (sq.surrendered || !this.areHostile(attackerTeam, sq.team) || sq.embarkedVehicleId !== null) continue;
      for (const sol of sq.soldiers) {
        if (sol.state !== 'alive') continue;
        if (Math.hypot(sol.x - x, sol.y - y) < 22) {
          let dmg = damage;
          // Directional cover inside drawn trench segments
          let appliedDirectional = false;
          if (sol.directionalCover > 0) {
            const seg = this.trenchSegments.find(
              (s) => s.progress >= 100 && this.pointToSegmentInfo(sol.x, sol.y, s.x1, s.y1, s.x2, s.y2).dist <= 24
            );
            if (seg) {
              if (shooterX !== undefined && shooterY !== undefined) {
                const vx = shooterX - sol.x;
                const vy = shooterY - sol.y;
                const vlen = Math.max(1, Math.hypot(vx, vy));
                const dot = Math.abs((vx / vlen) * seg.normalX + (vy / vlen) * seg.normalY);
                // Flooded trench: he stands higher to shoot over the water
                // and the parapet slumps — frontal protection 0.34 -> 0.60.
                dmg *= dot >= 0.48 ? 0.34 + 0.26 * seg.flood : 0.78 + 0.1 * seg.flood;
              } else {
                dmg *= 0.45 + 0.25 * seg.flood;
              }
              appliedDirectional = true;
            }
          }
          if (!appliedDirectional && sol.inCover) {
            // Crater bowl is shallow cover; a wall/trench parapet is better.
            dmg *= sol.inCrater && !sol.inTrench
              ? 0.74 - 0.18 * sol.craterDepth
              : 0.48 + 0.18 * sol.trenchFlood;
          }
          if (sol.inWire && !sol.inTrench && !sol.inCrater) dmg *= 1.18; // snagged upright, exposed
          // Item 6: altura com consequência — atirar da colina rende mais,
          // atirar morro acima rende menos (limitado, nunca decide sozinho).
          if (shooterX !== undefined && shooterY !== undefined) {
            const dh = elevationAt(shooterX, shooterY) - elevationAt(sol.x, sol.y);
            dmg *= Math.max(0.85, Math.min(1.18, 1 + dh * 0.32));
          }
          // Item 6: mato fechado/pedra ao lado é cobertura leve de emboscada
          // (só quando ele não já está em cobertura melhor).
          if (!appliedDirectional && !sol.inCover && !sol.inWire) {
            for (const pr of this.props) {
              if (pr.kind !== 'bush' && pr.kind !== 'rock') continue;
              if (Math.hypot(pr.x - sol.x, pr.y - sol.y) < 30) {
                dmg *= pr.kind === 'rock' ? 0.8 : 0.86;
                break;
              }
            }
          }
          if (sq.garrisonId !== null) dmg *= 0.4;
          sol.hp -= dmg;
          this.damageSoldierRecord(sol, dmg, source);
          sol.suppressed = Math.min(1, sol.suppressed + 0.18);
          sq.moral = Math.max(0, sq.moral - 1.8);
          if (sol.hp <= 0) {
            this.handleSoldierDownOrDead(sq, sol, attackerTeam, source);
          }
          return;
        }
      }
    }

    // Check enemy vehicles
    for (const v of this.vehicles) {
      if (!this.areHostile(attackerTeam, v.team)) continue;
      if (Math.hypot(v.x - x, v.y - y) < 28) {
        this.damageVehicle(v, Math.max(2, antiArmor * 0.7 + damage * 0.25), source);
        return;
      }
    }

    // Check enemy convoy trucks & FOB supply trucks
    for (const f of this.farms) {
      if (f.ownerTeam === 'neutral' || !this.areHostile(attackerTeam, f.ownerTeam)) continue;
      if (f.truck.state !== 'destroyed' && Math.hypot(f.truck.x - x, f.truck.y - y) < 26) {
        f.truck.hp -= damage;
        return;
      }
    }
    for (const b of this.buildings) {
      if (b.kind !== 'base_avancada' || !b.fobSupply || !this.areHostile(attackerTeam, b.team)) continue;
      if (b.fobSupply.truckState !== 'destroyed' && Math.hypot(b.fobSupply.truckX - x, b.fobSupply.truckY - y) < 26) {
        b.fobSupply.truckHp -= damage;
        return;
      }
    }

    // Check enemy buildings
    for (const b of this.buildings) {
      if (!this.areHostile(attackerTeam, b.team)) continue;
      if (Math.abs(x - b.x) <= b.width * 0.55 && Math.abs(y - b.y) <= b.height * 0.55) {
        b.hp -= Math.max(damage * 0.5, antiArmor * 0.65) * this.turretDamageMult(b);
        b.record.damageTaken += Math.max(damage * 0.5, antiArmor * 0.65) * this.turretDamageMult(b);
        this.creditDamage(source, Math.max(damage * 0.5, antiArmor * 0.65));
        return;
      }
    }
  }

  private applySplashDamage(
    attackerTeam: TeamId,
    x: number,
    y: number,
    radius: number,
    damage: number,
    antiArmor: number,
    kind: Projectile['kind'] | 'shell' = 'shell',
    source?: ShotSource
  ) {
    // Artillery/mortar/CAS shelling is bombardment: near misses shake nerve
    // well past the lethal radius, and repeated shells stack. Small direct
    // explosives (rocket/FPV/AA) suppress locally but do not bombard.
    const isBombardment = kind === 'mortar' || kind === 'shell';
    const shakeRadius = isBombardment ? radius * 2.1 : radius;
    for (const sq of this.squads) {
      if (!this.areHostile(attackerTeam, sq.team) || sq.embarkedVehicleId !== null) continue;
      for (const sol of sq.soldiers) {
        if (sol.state !== 'alive') continue;
        const d = Math.hypot(sol.x - x, sol.y - y);
        if (d > shakeRadius) continue;
        // Shelter factor: chest-deep dry trench >> crater/garrison > open.
        const shelter =
          sol.inTrench && sol.trenchFlood < 0.4 ? 0.22
          : sol.inTrench ? 0.45
          : sol.inCrater ? 0.55
          : sq.garrisonId !== null ? 0.5
          : sol.inCover ? 0.7
          : 1;
        if (isBombardment) {
          const proximity = 1 - (d / shakeRadius) * 0.65;
          const hit = proximity * shelter;
          sol.bombardmentTimer = Math.max(sol.bombardmentTimer, 5 + 4 * hit);
          sol.bombardmentIntensity = Math.min(1, sol.bombardmentIntensity + 0.38 * hit);
          sol.suppressed = Math.min(1, sol.suppressed + 0.42 * hit);
          if (!sq.surrendered) {
            sq.moral = Math.max(0, sq.moral - 2.6 * hit);
            sol.moral = Math.max(4, sol.moral - 3.2 * hit);
          }
          if (sq.team === 'player' && shelter >= 1 && sol.bombardmentIntensity > 0.75 && sq.speechTimer <= 0) {
            sq.speechText = 'Artilharia! Cobertura!';
            sq.speechTimer = 2.0;
          }
        }
        if (d <= radius) {
          const falloff = 1 - (d / radius) * 0.6;
          let dmg = damage * falloff * (sq.surrendered ? 0.55 : 1.0);
          // Deep trench sheds most fragments; crater bowl only some; a man
          // snagged in wire takes the burst standing up.
          dmg *= sol.inTrench
            ? 0.34 + 0.3 * sol.trenchFlood
            : sol.inCrater
            ? 0.78 - 0.2 * sol.craterDepth
            : sol.inCover
            ? 0.55 + 0.2 * sol.trenchFlood
            : 1;
          if (sol.inWire && !sol.inTrench && !sol.inCrater) dmg *= 1.15;
          sol.hp -= dmg;
          this.damageSoldierRecord(sol, dmg, source);
          sol.suppressed = Math.min(1, sol.suppressed + 0.35 * shelter + 0.1);
          sq.moral = Math.max(0, sq.moral - 3.5 * shelter);
          if (sol.hp <= 0) {
            this.handleSoldierDownOrDead(sq, sol, attackerTeam, source);
          }
        }
      }
    }

    // Shells tear the obstacle line itself: wire shreds fast, trench
    // parapets slump slower — sustained bombardment opens the network.
    for (const w of this.wireSegments) {
      if (!this.areHostile(attackerTeam, w.team)) continue;
      const d = this.pointToSegmentInfo(x, y, w.x1, w.y1, w.x2, w.y2).dist;
      if (d <= radius + 18) {
        w.hp -= damage * 1.15 * (1 - (d / (radius + 24)) * 0.6);
        w.progress = Math.max(0, Math.min(w.progress, (w.hp / w.maxHp) * 100));
      }
    }
    for (const seg of this.trenchSegments) {
      if (!this.areHostile(attackerTeam, seg.team)) continue;
      const d = this.pointToSegmentInfo(x, y, seg.x1, seg.y1, seg.x2, seg.y2).dist;
      if (d <= radius + 14) {
        seg.hp -= damage * 0.55 * (1 - (d / (radius + 20)) * 0.6);
      }
    }

    for (const v of this.vehicles) {
      if (!this.areHostile(attackerTeam, v.team)) continue;
      const d = Math.hypot(v.x - x, v.y - y);
      if (d <= radius + 16) {
        const falloff = 1 - (d / (radius + 20)) * 0.55;
        this.damageVehicle(v, Math.max(damage * 0.35, antiArmor) * falloff, source);
      }
    }

    for (const f of this.farms) {
      if (f.ownerTeam === 'neutral' || !this.areHostile(attackerTeam, f.ownerTeam) || f.truck.state === 'destroyed') continue;
      if (Math.hypot(f.truck.x - x, f.truck.y - y) <= radius + 14) {
        f.truck.hp -= damage * 0.7;
      }
    }

    for (const b of this.buildings) {
      if (b.kind === 'base_avancada' && b.fobSupply && b.fobSupply.truckState !== 'destroyed' && this.areHostile(attackerTeam, b.team)) {
        if (Math.hypot(b.fobSupply.truckX - x, b.fobSupply.truckY - y) <= radius + 14) {
          b.fobSupply.truckHp -= damage * 0.7;
        }
      }
      if (!this.areHostile(attackerTeam, b.team)) continue;
      const d = Math.hypot(b.x - x, b.y - y);
      if (d <= radius + 35) {
        b.hp -= Math.max(damage * 0.5, antiArmor * 0.8) * this.turretDamageMult(b);
        b.record.damageTaken += Math.max(damage * 0.5, antiArmor * 0.8) * this.turretDamageMult(b);
        this.creditDamage(source, Math.max(damage * 0.5, antiArmor * 0.8));
      }
    }

    for (const ub of this.urbanBuildings) {
      if (ub.kind === 'praca' || ub.damageState === 'ruina') continue;
      const d = Math.hypot(ub.x - x, ub.y - y);
      if (d <= radius + 38) {
        ub.hp = Math.max(0, ub.hp - damage * 0.7);
        if (ub.hp <= 0) {
          ub.damageState = 'ruina';
          for (const sqId of [...ub.garrisonSquadIds]) {
            const sq = this.squads.find((s) => s.id === sqId);
            if (sq) this.ungarrisonSquad(sq, true); // building came down on them
          }
        } else if (ub.hp < ub.maxHp * 0.6) {
          ub.damageState = 'danificado';
        }
      }
    }
  }

  private handleSoldierDownOrDead(sq: Squad, sol: Soldier, attackerTeam: TeamId, source?: ShotSource) {
    // Implacável loses own troops' morale if a surrendered prisoner dies near player forces
    if (sq.surrendered) {
      sol.state = 'dead';
      sol.deathTime = this.time;
      sol.hp = 0;
      this.creditKill(source, false);
      this.recordCasualty(sq.team); // was missing: prisoner deaths never hit the stats
      if (this.config.philosophy === 'implacavel') {
        let penalized = false;
        for (const ps of this.squads) {
          if (ps.team === 'player' && !ps.surrendered && Math.hypot(ps.x - sol.x, ps.y - sol.y) < 380) {
            ps.moral = Math.max(5, ps.moral - 14);
            penalized = true;
          }
        }
        if (penalized) {
          this.notify('Prisioneiro morto em combate: moral das tropas caiu (-14)!', 'warn');
        }
      }
      return;
    }

    const hasMedic =
      sq.soldiers.some((s) => s.state === 'alive' && s.role === 'medico') ||
      this.squads.some(
        (other) =>
          other.team === sq.team &&
          !other.surrendered &&
          other.embarkedVehicleId === null &&
          other.soldiers.some(
            (s) => s.state === 'alive' && s.role === 'medico' && Math.hypot(s.x - sol.x, s.y - sol.y) < 260
          )
      );
    if (hasMedic && sol.role !== 'medico' && Math.random() < 0.72) {
      sol.state = 'downed';
      sol.hp = 0;
      sol.downedTimer = 11;
    } else {
      sol.state = 'dead';
      sol.deathTime = this.time;
      sol.hp = 0;
      this.creditKill(source, false);
      this.recordCasualty(sq.team);
    }

    // Losing a Veteran hurts squad & nearby recruit morale heavily
    const moralPenalty = sol.rank === 'veterano' ? 18 : sol.rank === 'experiente' ? 10 : 4;
    sq.moral = Math.max(4, sq.moral - moralPenalty);
    for (const mate of sq.soldiers) {
      if (mate.state === 'alive') {
        mate.moral = Math.max(4, mate.moral - (sol.rank === 'veterano' ? 14 : 6));
      }
    }
    if (sol.rank === 'veterano' && sq.team === 'player') {
      this.notify(`Baixa de veterano (${sol.name}) abalou a moral de ${sq.name}!`, 'warn');
    }

    // Grant XP to nearest attacker squad & promote experienced soldiers
    const killerSq = this.squads.find(
      (s) => s.team === attackerTeam && !s.surrendered && Math.hypot(s.x - sol.x, s.y - sol.y) < 380
    );
    if (killerSq) {
      killerSq.xp += 12;
      if (killerSq.xp >= 120 && killerSq.veterancy < 3) {
        killerSq.veterancy = 3;
      } else if (killerSq.xp >= 65 && killerSq.veterancy < 2) {
        killerSq.veterancy = 2;
      } else if (killerSq.xp >= 25 && killerSq.veterancy < 1) {
        killerSq.veterancy = 1;
      }
      for (const kSol of killerSq.soldiers) {
        if (kSol.state !== 'alive') continue;
        kSol.xp += 14;
        if (kSol.rank === 'recruta' && kSol.xp >= 32) {
          kSol.rank = 'experiente';
          kSol.accuracy = Math.min(1.4, Number((kSol.accuracy + 0.16).toFixed(2)));
          kSol.courage = Math.min(100, kSol.courage + 14);
        } else if (kSol.rank === 'experiente' && kSol.xp >= 80) {
          kSol.rank = 'veterano';
          kSol.accuracy = Math.min(1.4, Number((kSol.accuracy + 0.14).toFixed(2)));
          kSol.courage = Math.min(100, kSol.courage + 15);
        }
      }
    }
  }

  private recordCasualty(team: TeamId) {
    if (team === 'player') this.stats.playerSoldiersLost++;
    else if (team === 'enemy') this.stats.enemySoldiersLost++;
    else this.stats.rebelSoldiersLost++;
    // Casualties cost tickets too (Fronteira only): 0.5 per soldier, so a
    // human-wave stalemate at equal A/B/C points still bleeds toward an end
    // and preserving veterans matters beyond morale. Rebels have no tickets.
    if (this.config.mode === 'fronteira') {
      if (team === 'player') this.playerTickets = Math.max(0, this.playerTickets - 0.5);
      else if (team === 'enemy') this.enemyTickets = Math.max(0, this.enemyTickets - 0.5);
    }
  }

  /** What a round lands on, for impact effects: river, concrete (paved road
   *  or urban footprint), dirt road, or open earth. */
  private surfaceAt(x: number, y: number): 'water' | 'concrete' | 'dirt' | 'earth' {
    if (isPointInRiver(x, y)) return 'water';
    if (roadSurfaceAt(x, y) === 'paved') return 'concrete';
    for (const ub of this.urbanBuildings) {
      if (Math.abs(x - ub.x) <= ub.width * 0.5 && Math.abs(y - ub.y) <= ub.height * 0.5) {
        return 'concrete';
      }
    }
    if (roadSurfaceAt(x, y) === 'dirt') return 'dirt';
    return 'earth';
  }

  private spawnExplosion(x: number, y: number, radius: number) {
    // Blast audio scaled by radius (before the particle-cap early return)
    tacticalAudio.playExplosion(x, y, radius);
    const surface = this.surfaceAt(x, y);
    // Persistent shell crater (not in the river): it never fades. A new
    // burst inside an old bowl deepens/widens it instead of stacking a
    // second disc, so a shelled field becomes a crater field of real
    // cover + mud, bounded in count without erasing the battle's story.
    if (radius >= 20 && surface !== 'water') {
      const newRadius = Math.min(34, radius * 0.5);
      const depth = Math.max(0.3, Math.min(1, radius / 62));
      const existing = this.craters.find(
        (cr) => Math.hypot(cr.x - x, cr.y - y) <= Math.max(cr.radius, newRadius) * 0.85
      );
      if (existing) {
        existing.radius = Math.min(42, Math.max(existing.radius, newRadius) + 1.6);
        existing.depth = Math.min(1, existing.depth + depth * 0.35);
        existing.mud = Math.min(1, existing.mud + this.groundWetness * 0.3);
      } else if (this.craters.length < 420) {
        this.craters.push({
          x,
          y,
          radius: newRadius,
          rotation: Math.random() * Math.PI * 2,
          depth,
          mud: this.groundWetness * (0.3 + 0.5 * depth),
        });
      } else {
        // Field saturated: deepen the nearest bowl rather than deleting one.
        let nearest = this.craters[0];
        let nd = Infinity;
        for (const cr of this.craters) {
          const d = Math.hypot(cr.x - x, cr.y - y);
          if (d < nd) { nd = d; nearest = cr; }
        }
        nearest.depth = Math.min(1, nearest.depth + 0.15);
        nearest.radius = Math.min(42, nearest.radius + 1);
      }
    }
    if (this.particles.length > 470) return;
    const wet = this.groundWetness > 0.3;
    const push = (p: Particle) => {
      if (this.particles.length < 540) this.particles.push({ seed: Math.random(), ...p });
    };

    if (surface === 'water') {
      // Water column: splash crown, droplets and a steam puff, no crater
      push({
        x, y, vx: 0, vy: 0, size: 6, endSize: radius * 1.15, color: '#b9d4d8',
        alpha: 0.75, life: 0.55, maxLife: 0.55, kind: 'splash',
      });
      for (let i = 0; i < 7; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 16 + Math.random() * 44;
        push({
          x, y,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd * 0.5 - 34 - Math.random() * 30,
          size: 2.6, endSize: 5.5, color: '#cfe2e6', alpha: 0.8,
          life: 0.6, maxLife: 0.6, kind: 'splash',
        });
      }
      push({
        x, y: y - 6, vx: 4, vy: -22, size: 7, endSize: 20, color: '#c9cdc9',
        alpha: 0.5, life: 1.5, maxLife: 1.5, kind: 'smoke',
      });
      return;
    }

    // Flash + fireball
    push({
      x, y, vx: 0, vy: 0, size: 5, endSize: radius * 0.92, color: '#eab308',
      alpha: 0.94, life: 0.3, maxLife: 0.3, kind: 'explosion',
    });
    // Shockwave ring racing over the ground
    push({
      x, y, vx: 0, vy: 0, size: radius * 0.3, endSize: radius * 1.7,
      color: wet ? 'rgba(120, 96, 66, 0.8)' : 'rgba(196, 168, 120, 0.8)',
      alpha: 0.55, life: 0.42, maxLife: 0.42, kind: 'ring',
    });
    // Earth / concrete ejecta thrown up and out (gravity in the updater)
    const ejecta = Math.min(12, 6 + Math.round(radius / 7));
    for (let i = 0; i < ejecta; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 34 + Math.random() * (52 + radius);
      const concrete = surface === 'concrete';
      push({
        x, y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd * 0.62 - 46 - Math.random() * 42,
        size: concrete ? 2.4 : 3.6,
        endSize: concrete ? 1.8 : 2.4,
        color: concrete
          ? i % 2 === 0 ? '#9a968c' : '#6e6a62'
          : wet
            ? i % 2 === 0 ? '#3d2d1d' : '#2a1e12'
            : surface === 'dirt'
              ? i % 2 === 0 ? '#8a6f4a' : '#6b5436'
              : i % 2 === 0 ? '#4c3a26' : '#33271a',
        alpha: 0.9,
        life: 0.62 + Math.random() * 0.3,
        maxLife: 0.92,
        kind: concrete ? 'debris' : wet ? 'mud' : 'debris',
      });
    }
    // Sparks / tracer fragments
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 70 + Math.random() * 110;
      push({
        x, y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd * 0.6 - 18,
        size: 2.2, endSize: 0.8, color: '#fbbf24', alpha: 0.95,
        life: 0.34, maxLife: 0.34, kind: 'spark',
      });
    }
    // Smoke that persists: a dark column rising and drifting east, plus one
    // fire-lit puff at the base. This is what lingers over the crater.
    const smokes = Math.min(8, 4 + Math.round(radius / 11));
    for (let i = 0; i < smokes; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 8 + Math.random() * 26;
      const life = 1.7 + Math.random() * 1.5;
      push({
        x: x + Math.cos(a) * radius * 0.22,
        y: y + Math.sin(a) * radius * 0.16,
        vx: Math.cos(a) * spd,
        vy: -26 - Math.random() * 26,
        size: 6 + radius * 0.1,
        endSize: 17 + radius * 0.34,
        color: i === 0 ? '#b45309' : i % 3 === 0 ? '#3f3c38' : '#55524c',
        alpha: i === 0 ? 0.72 : 0.6,
        life,
        maxLife: life,
        kind: 'smoke',
      });
    }
    // Dust shoulder rolling outward at ground level
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.random() * 0.7;
      push({
        x: x + Math.cos(a) * radius * 0.4,
        y: y + Math.sin(a) * radius * 0.3,
        vx: Math.cos(a) * 30,
        vy: Math.sin(a) * 18 - 6,
        size: 6, endSize: 16 + radius * 0.2,
        color: wet ? '#5c4a34' : '#967c58',
        alpha: 0.42, life: 0.95, maxLife: 0.95, kind: 'dust',
      });
    }
  }

  private updateParticlesAndSmokes(dt: number) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      // Round I particle physics: ejecta arcs and falls, smoke rises and
      // slows, dust settles — explosions read as earth thrown up, not dots.
      if (p.kind === 'mud' || p.kind === 'debris') {
        p.vy += 190 * dt;
        p.vx *= Math.max(0, 1 - 1.6 * dt);
      } else if (p.kind === 'dust') {
        p.vy += 26 * dt;
        p.vx *= Math.max(0, 1 - 2.2 * dt);
        p.vy *= Math.max(0, 1 - 1.4 * dt);
      } else if (p.kind === 'smoke') {
        p.vy -= 15 * dt;
        p.vx = p.vx * Math.max(0, 1 - 1.1 * dt) + 7 * dt; // drift east on the wind
        p.vy *= Math.max(0, 1 - 0.7 * dt);
      } else if (p.kind === 'splash') {
        p.vy += 120 * dt;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }

    for (let i = this.vehicleWrecks.length - 1; i >= 0; i--) {
      this.vehicleWrecks[i].age += dt;
      if (this.vehicleWrecks[i].age >= this.vehicleWrecks[i].maxAge) {
        this.vehicleWrecks.splice(i, 1);
      }
    }

    for (let i = this.smokes.length - 1; i >= 0; i--) {
      this.smokes[i].life -= dt;
      if (this.smokes[i].life <= 0) {
        this.smokes.splice(i, 1);
      }
    }
  }

  private updateCapturePointsAndTickets(dt: number) {
    if (this.config.mode === 'fronteira') {
      let playerPoints = 0;
      let enemyPoints = 0;

      for (const cp of this.capturePoints) {
        let pWeight = 0;
        let eWeight = 0;
        let rWeight = 0;

        for (const sq of this.squads) {
          if (sq.embarkedVehicleId !== null || sq.isRetreating) continue;
          if (Math.hypot(sq.x - cp.x, sq.y - cp.y) <= cp.radius) {
            const alive = sq.soldiers.filter((s) => s.state === 'alive').length;
            if (sq.team === 'player') pWeight += alive;
            else if (sq.team === 'enemy') eWeight += alive;
            else if (sq.team === 'rebel') {
              if (this.rebelDiplomacy.relation === 'allied') pWeight += alive * 0.6;
              else rWeight += alive;
            }
          }
        }
        for (const v of this.vehicles) {
          if (Math.hypot(v.x - cp.x, v.y - cp.y) <= cp.radius) {
            if (v.team === 'player') pWeight += 8;
            else if (v.team === 'enemy') eWeight += 8;
            else if (v.team === 'rebel') rWeight += 6;
          }
        }

        if (pWeight > eWeight + rWeight) {
          cp.capturingTeam = 'player';
          cp.progress = Math.min(100, cp.progress + dt * 9);
          if (cp.owner === 'enemy' && cp.progress >= -10) {
            cp.owner = 'rebel';
            this.notify(`${cp.name} neutralizado!`, 'info');
          }
          if (cp.progress >= 70 && cp.owner !== 'player') {
            cp.owner = 'player';
            tacticalAudio.playAlert();
            this.notify(
              cp.id === 'B'
                ? `${cp.name} capturado! Bônus central +30% Supply nos comboios ativo.`
                : `${cp.name} capturado pelas suas forças!`,
              'success'
            );
          }
        } else if (eWeight > pWeight + rWeight) {
          cp.capturingTeam = 'enemy';
          cp.progress = Math.max(-100, cp.progress - dt * 9);
          if (cp.owner === 'player' && cp.progress <= 10) {
            cp.owner = 'rebel';
            this.notify(`${cp.name} foi neutralizado pelo inimigo!`, 'warn');
          }
          if (cp.progress <= -70 && cp.owner !== 'enemy') {
            cp.owner = 'enemy';
            tacticalAudio.playAlert();
            this.notify(`${cp.name} foi tomado pelo inimigo!`, 'danger');
          }
        } else {
          cp.capturingTeam = null;
        }

        if (cp.owner === 'player') playerPoints++;
        else if (cp.owner === 'enemy') enemyPoints++;
      }

      // Ticket bleed ramps up: opening breathes (<=54 lost in first 6 min at
      // 1-point deficit), then territory decides at a readable pace. Rates
      // eased slightly (0.32->0.30 mid, 0.50->0.44 late) because casualties
      // now also cost tickets (see recordCasualty): a 1-point deficit from
      // t=0 bleeds out in ~26 min, and with the real capture delay plus
      // casualty tickets a contested match lands in the 25-40 min window
      // instead of stalemating forever at equal points.
      const bleedPerSec = this.time < 360 ? 0.15 : this.time < 900 ? 0.3 : 0.44;
      this.playerTicketBleedPerMin = Math.max(0, enemyPoints - playerPoints) * bleedPerSec * 60;
      this.enemyTicketBleedPerMin = Math.max(0, playerPoints - enemyPoints) * bleedPerSec * 60;
      if (playerPoints > enemyPoints) {
        this.enemyTickets = Math.max(0, this.enemyTickets - (playerPoints - enemyPoints) * bleedPerSec * dt);
      } else if (enemyPoints > playerPoints) {
        this.playerTickets = Math.max(0, this.playerTickets - (enemyPoints - playerPoints) * bleedPerSec * dt);
      }
    } else {
      // Wave Defense Mode
      if (this.waveNumber <= 8) {
        this.waveTimer -= dt;
        if (this.waveTimer <= 0) {
          this.waveNumber++;
          this.waveTimer = 50;
          const eBase = this.config.playerSide === 'west' ? this.eastBase : this.westBase;
          const pBase = this.config.playerSide === 'west' ? this.westBase : this.eastBase;
          const numSquads = Math.min(6, 1 + Math.floor(this.waveNumber * 0.8));
          for (let i = 0; i < numSquads; i++) {
            const sq = this.spawnSquad(
              'enemy',
              i % 3 === 0 ? 'morteiros' : 'fuzileiros',
              eBase.x,
              eBase.y + (i - 1) * 80,
              pBase.x,
              pBase.y
            );
            sq.order = 'attack_move';
          }
          if (this.waveNumber >= 2) {
            const eFac = FACTIONS[this.config.enemyFaction];
            const v = this.spawnVehicle('enemy', eFac.vehicles[this.waveNumber % eFac.vehicles.length], eBase.x, eBase.y, pBase.x, pBase.y);
            v.order = 'attack_move';
          }
          this.notify(`Onda ${this.waveNumber} detectada avançando pelo setor central!`, 'warn');
        }
      }
    }
  }

  private updateCivilians(dt: number) {
    for (const c of this.civilians) {
      const threat = this.projectiles.find((p) => Math.hypot(p.x - c.x, p.y - c.y) < 245);
      if (threat) {
        c.panic = true;
        c.activity = 'fleeing';
        const awayX = c.x - threat.x;
        const awayY = c.y - threat.y;
        const len = Math.max(1, Math.hypot(awayX, awayY));
        // Item 6: corre para casa se casa está longe do tiro; senão foge
        // na direção oposta ao projétil, como antes.
        const homeSafe = Math.hypot(c.homeX - threat.x, c.homeY - threat.y) > 420;
        c.targetX = homeSafe ? c.homeX : Math.max(120, Math.min(WORLD_WIDTH - 120, c.x + (awayX / len) * 260));
        c.targetY = homeSafe ? c.homeY : Math.max(120, Math.min(WORLD_HEIGHT - 120, c.y + (awayY / len) * 260));
      } else {
        c.panic = false;
        if (c.activity === 'fleeing') {
          c.activity = 'patrolling';
          c.targetX = c.homeX;
          c.targetY = c.homeY;
        }
      }

      if (c.activity === 'working') {
        c.workTimer -= dt;
        c.animPhase += dt * 6.5;
        if (c.workTimer <= 0) {
          c.activity = 'patrolling';
          c.targetX = c.homeX + (Math.random() - 0.5) * 180;
          c.targetY = c.homeY + (Math.random() - 0.5) * 180;
        }
        continue;
      }

      const dx = c.targetX - c.x;
      const dy = c.targetY - c.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 14) {
        if (c.activity === 'patrolling' && Math.random() < 0.45 && Math.hypot(c.x - c.workX, c.y - c.workY) < 240) {
          c.activity = 'working';
          c.workTimer = 6 + Math.random() * 7;
        } else if (c.activity === 'patrolling' && Math.random() < 0.35) {
          c.targetX = c.workX;
          c.targetY = c.workY;
        } else {
          c.targetX = c.homeX + (Math.random() - 0.5) * 220;
          c.targetY = c.homeY + (Math.random() - 0.5) * 220;
        }
      } else {
        const spd = c.activity === 'fleeing' ? c.speed * 2.1 : c.speed;
        c.x += (dx / dist) * spd * dt;
        c.y += (dy / dist) * spd * dt;
        c.animPhase += dt * (c.activity === 'fleeing' ? 14 : 7);
      }
    }
  }

  private findAIBuildSpot(kind: BuildingKind, baseX: number, baseY: number, dir: number): { x: number; y: number } | null {
    const offsets =
      kind === 'base_avancada'
        ? [
            { dx: dir * 720, dy: -280 },
            { dx: dir * 740, dy: 280 },
            { dx: dir * 920, dy: 0 },
          ]
        : [
            { dx: dir * 165, dy: -135 },
            { dx: dir * 185, dy: 145 },
            { dx: dir * 240, dy: -10 },
            { dx: -dir * 165, dy: -165 },
            { dx: -dir * 190, dy: 60 },
            { dx: dir * 280, dy: 135 },
            { dx: dir * 280, dy: -150 },
            { dx: 40, dy: -220 },
            { dx: -40, dy: 220 },
            { dx: dir * 350, dy: 40 },
            { dx: dir * 210, dy: -240 },
            { dx: dir * 210, dy: 240 },
            { dx: -dir * 260, dy: -200 },
            { dx: -dir * 260, dy: 200 },
          ];
    for (const off of offsets) {
      const cx = baseX + off.dx;
      const cy = baseY + off.dy;
      if (this.validatePlacement('enemy', kind, cx, cy).valid) {
        return { x: cx, y: cy };
      }
    }
    return null;
  }

  // Honest Two-layer Adaptive AI Commander (exact same rules, build progression, costs, city rules & worker construction!)
  private updateAICommander(dt: number) {
    this.aiTimer += dt;
    const interval = this.config.difficulty === 'comandante' ? 2.0 : this.config.difficulty === 'tatico' ? 3.2 : 4.6;
    if (this.aiTimer < interval) return;
    this.aiTimer = 0;

    const eBase = this.config.playerSide === 'west' ? this.eastBase : this.westBase;
    const pBase = this.config.playerSide === 'west' ? this.westBase : this.eastBase;
    const eDir = this.config.playerSide === 'west' ? -1 : 1;
    const econ = this.economy.enemy;

    // Layer 1: Adaptive observations under enemy fog
    const spottedPlayerVehicles = this.vehicles.filter(
      (v) => v.team === 'player' && this.isVisibleTo('enemy', v.x, v.y)
    ).length;
    if (spottedPlayerVehicles > 0) this.aiMemory.playerArmorSightings++;

    // Exact same progression as player: Quartel -> Fábrica de Munição -> Oficina -> Fazenda / Heliponto / AA / FOB
    const hasQuartelAny = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'quartel');
    const quartelCount = this.buildings.filter((b) => b.team === 'enemy' && b.kind === 'quartel').length;
    const personnel = this.getPersonnelUsage('enemy');
    const hasQuartelDone = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'quartel' && b.progress >= 100);
    const hasFabricaAny = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'fabrica_municao');
    const hasFabricaDone = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'fabrica_municao' && b.progress >= 100);
    const hasOficinaAny = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'oficina');
    const hasOficinaDone = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'oficina' && b.progress >= 100);
    const hasHeliponto = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'heliponto');
    const hasAA = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'bunker_aa');
    const hasFazenda = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'fazenda');
    const hasFob = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'base_avancada');

    const tryAIBuild = (kind: BuildingKind) => {
      const spot = this.findAIBuildSpot(kind, eBase.x, eBase.y, eDir);
      if (spot) this.placeBuilding('enemy', kind, spot.x, spot.y);
    };

    if (!hasQuartelAny && econ.supply >= BUILDING_SPECS.quartel.costSupply) {
      tryAIBuild('quartel');
    } else if (hasQuartelDone && !hasFabricaAny && econ.supply >= BUILDING_SPECS.fabrica_municao.costSupply) {
      tryAIBuild('fabrica_municao');
    } else if (hasQuartelDone && hasFabricaDone && !hasOficinaAny && econ.supply >= BUILDING_SPECS.oficina.costSupply) {
      tryAIBuild('oficina');
    } else if (hasFabricaDone && !hasFazenda && econ.supply >= BUILDING_SPECS.fazenda.costSupply) {
      tryAIBuild('fazenda');
    } else if (
      // Item 2: manpower cap is real for the AI too — when the first
      // quartel's 60 slots fill up, it builds the second (max 2) instead
      // of stalling recruitment/crews forever.
      quartelCount === 1 &&
      hasOficinaDone &&
      personnel.total >= personnel.capacity - 14 &&
      econ.supply >= BUILDING_SPECS.quartel.costSupply
    ) {
      tryAIBuild('quartel');
    } else if (hasOficinaDone && !hasHeliponto && econ.supply >= BUILDING_SPECS.heliponto.costSupply) {
      tryAIBuild('heliponto');
    } else if (hasFabricaDone && !hasAA && econ.supply >= BUILDING_SPECS.bunker_aa.costSupply) {
      tryAIBuild('bunker_aa');
    } else if (hasOficinaDone && !hasFob && econ.supply >= BUILDING_SPECS.base_avancada.costSupply && this.config.difficulty !== 'recruta') {
      tryAIBuild('base_avancada');
    }

    // Honest AI construction crew: dispatch a squad to build unfinished enemy buildings/trenches
    const enemySquads = this.squads.filter((s) => s.team === 'enemy' && !s.surrendered);
    const unfinishedEnemyBuilding = this.buildings.find((b) => b.team === 'enemy' && b.progress < 100);
    if (unfinishedEnemyBuilding) {
      const hasBuilder = enemySquads.some((s) => s.order === 'build' && s.targetBuildingId === unfinishedEnemyBuilding.id);
      if (!hasBuilder) {
        const freeCrew = enemySquads.filter(
          (s) =>
            s.embarkedVehicleId === null &&
            s.garrisonId === null &&
            !s.isRetreating &&
            s.order !== 'build' &&
            s.order !== 'dig' &&
            s.order !== 'drain' &&
            s.order !== 'wire' &&
            s.order !== 'cut_wire' &&
            s.ammo >= 18 &&
            s.moral >= 35 &&
            s.soldiers.filter((sol) => sol.state === 'alive').length > 2
        );
        const candidate =
          freeCrew.find((s) => s.kind === 'engenharia') ||
          freeCrew.find((s) => s.order === 'idle') ||
          (enemySquads.length > 2 ? freeCrew[0] : undefined);
        if (candidate) this.assignSquadToBuild(candidate, unfinishedEnemyBuilding);
      }
    }

    // Production (pays exact same costs & obeys MAX_SQUADS / MAX_VEHICLES!)
    const enemyVehicles = this.vehicles.filter((v) => v.team === 'enemy');
    const desiredSquadCap = this.config.difficulty === 'comandante' ? 9 : this.config.difficulty === 'tatico' ? 7 : 5;

    // Reserve supply for core tech progression until Quartel + Fábrica are started
    const techSaving = (!hasQuartelAny && econ.supply < 200) || (hasQuartelDone && !hasFabricaAny && econ.supply < 250);

    if (hasQuartelDone && !techSaving && enemySquads.length < desiredSquadCap && econ.supply >= 95 && econ.food >= 15) {
      const fpvChance = this.config.enemyFaction === 'china' ? 0.34 : 0.22;
      const kind: SquadKind =
        !enemySquads.some((s) => s.kind === 'engenharia') && this.time > 40 && Math.random() < 0.3
          ? 'engenharia' // builders/trench diggers, same paid queue as the player
          : !enemySquads.some((s) => s.kind === 'suprimento') && enemySquads.length >= 3 && Math.random() < 0.16
          ? 'suprimento' // logística móvel: munição perto da frente, mesma fila paga
          : this.aiMemory.playerArmorSightings > 2 && Math.random() < 0.35
          ? 'morteiros'
          : Math.random() < fpvChance
          ? 'fpv_squad'
          : this.time - this.aiMemory.scoutSentAt > 50
          ? 'recon'
          : 'fuzileiros';
      if (this.queueSquad('enemy', kind) && kind === 'recon') {
        this.aiMemory.scoutSentAt = this.time;
      }
    }

    if (hasOficinaDone && enemyVehicles.length < 4 && econ.supply >= 180 && econ.fuel >= 35) {
      const eFac = FACTIONS[this.config.enemyFaction];
      const vSpec =
        this.aiMemory.playerArmorSightings > 1
          ? eFac.vehicles[eFac.vehicles.length - 1]
          : eFac.vehicles[Math.floor(Math.random() * eFac.vehicles.length)];
      this.queueVehicle('enemy', vSpec.id);
    }

    // Air Call-in if enemy Heliponto operational and sees player target
    if (hasHeliponto && econ.supply >= 200 && econ.fuel >= 40) {
      const visibleTarget = this.squads.find((s) => s.team === 'player' && this.isVisibleTo('enemy', s.x, s.y));
      if (visibleTarget) {
        const eFac = FACTIONS[this.config.enemyFaction];
        this.callAircraft('enemy', eFac.aircraft[0].id, visibleTarget.x, visibleTarget.y);
      }
    }

    // Layer 2: Tactical orders. Honest fog: defender counts only use what
    // the enemy can currently see; point ownership is public (HUD diamonds
    // show it to the player too). No resource or vision cheating.
    const aliveOf = (sq: Squad) => sq.soldiers.filter((s) => s.state === 'alive').length;
    const nearestEnemyBuilding = (x: number, y: number, kinds: BuildingKind[]) =>
      this.buildings
        .filter((b) => b.team === 'enemy' && b.progress >= 100 && kinds.includes(b.kind))
        .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
    const visibleDefenders = (x: number, y: number, radius: number) => {
      let power = 0;
      for (const sq of this.squads) {
        if (sq.surrendered || !this.areHostile('enemy', sq.team) || sq.embarkedVehicleId !== null) continue;
        if (Math.hypot(sq.x - x, sq.y - y) <= radius && this.isVisibleTo('enemy', sq.x, sq.y)) {
          power += aliveOf(sq);
        }
      }
      for (const v of this.vehicles) {
        if (this.areHostile('enemy', v.team) && Math.hypot(v.x - x, v.y - y) <= radius && this.isVisibleTo('enemy', v.x, v.y)) {
          power += 8;
        }
      }
      return power;
    };

    // Broken / dry squads fall back to resupply instead of dying in place:
    // low ammo, shattered morale or <=2 men. They hold at the hub until
    // rearmed (ammo >= 70) and steadied, exactly like a player squad must.
    const fallingBack = new Set<number>();
    for (const sq of enemySquads) {
      if (sq.embarkedVehicleId !== null || sq.order === 'build' || sq.order === 'dig' || sq.order === 'drain' || sq.order === 'wire' || sq.order === 'cut_wire') continue;
      const broken = aliveOf(sq) <= 2 || sq.moral < 35 || sq.ammo < 18;
      if (!broken) continue;
      const cityHub = nearestEnemyBuilding(sq.x, sq.y, ['hq', 'galpao', 'quartel', 'fabrica_municao']);
      const fob = nearestEnemyBuilding(sq.x, sq.y, ['base_avancada']);
      const fobUsable = fob?.fobSupply && fob.fobSupply.fobAmmo >= 15;
      const hub =
        fobUsable &&
        (!cityHub || Math.hypot(fob.x - sq.x, fob.y - sq.y) < Math.hypot(cityHub.x - sq.x, cityHub.y - sq.y))
          ? fob
          : cityHub;
      if (!hub) continue;
      fallingBack.add(sq.id);
      if (sq.garrisonId !== null) this.ungarrisonSquad(sq);
      const atHub = Math.hypot(hub.x - sq.x, hub.y - sq.y) < 230;
      if (atHub && (sq.ammo < 70 || sq.moral < 55)) {
        sq.order = 'idle'; // stay and rearm/steady; not sent back out dry
        sq.isRetreating = false;
      } else if (!atHub) {
        sq.targetX = hub.x + (Math.random() - 0.5) * 90;
        sq.targetY = hub.y + (Math.random() - 0.5) * 90;
        sq.order = 'move';
        sq.targetBuildingId = null;
        sq.targetTrenchId = null;
        sq.isRetreating = sq.moral < 35 || aliveOf(sq) <= 2;
      }
    }

    const fitSquads = enemySquads.filter(
      (s) =>
        !fallingBack.has(s.id) &&
        s.embarkedVehicleId === null &&
        s.garrisonId === null &&
        s.order !== 'build' &&
        s.order !== 'dig' &&
        s.order !== 'drain' &&
        s.order !== 'wire' &&
        s.order !== 'cut_wire' &&
        s.ammo >= 18 &&
        s.moral >= 30
    );
    const aiStrength =
      fitSquads.reduce((sum, s) => sum + aliveOf(s), 0) +
      enemyVehicles.filter((v) => v.fuel > 20 && v.hp > v.spec.maxHp * 0.3).length * 8;

    // Weakest reachable point first; the player base only with clear
    // superiority over what is visibly defending it, otherwise hold ours.
    const candidates = this.capturePoints
      .filter((cp) => cp.owner !== 'enemy')
      .map((cp) => {
        const defenders = visibleDefenders(cp.x, cp.y, 340);
        return { x: cp.x, y: cp.y, defenders, score: defenders + Math.hypot(cp.x - eBase.x, cp.y - eBase.y) / 900 - (cp.owner === 'player' ? 3 : 0) };
      })
      .sort((a, b) => a.score - b.score);
    const ownPoints = this.capturePoints.filter((cp) => cp.owner === 'enemy');
    const holdTarget =
      ownPoints.length > 0
        ? ownPoints
            .map((cp) => ({
              x: cp.x,
              y: cp.y,
              presence: enemySquads.filter((s) => Math.hypot(s.x - cp.x, s.y - cp.y) < 340).length,
            }))
            .sort((a, b) => a.presence - b.presence)[0]
        : { x: eBase.x, y: eBase.y };
    let priorityTarget: { x: number; y: number } = holdTarget;
    if (candidates.length > 0 && (aiStrength >= candidates[0].defenders * 1.15 || candidates[0].defenders <= 12)) {
      priorityTarget = candidates[0];
    } else if (candidates.length === 0) {
      const baseDefenders = visibleDefenders(pBase.x, pBase.y, 430);
      if (aiStrength >= baseDefenders * 1.3 + 12) priorityTarget = { x: pBase.x, y: pBase.y };
    }

    // Recon before assault: an objective the enemy cannot currently see
    // (honest fog — no vision cheating) is looked at first by a scout:
    // recon squad if available, else FPV operators (drones reveal), else
    // the smallest infantry squad as a patrol. The main force stages
    // short of the objective until the scout has eyes on it or the recon
    // window expires; only then does the assault go in, with defender
    // counts read from what the scout actually revealed.
    const isAssault = priorityTarget !== holdTarget;
    const objectiveSeen =
      this.isVisibleTo('enemy', priorityTarget.x, priorityTarget.y) ||
      visibleDefenders(priorityTarget.x, priorityTarget.y, 340) > 0;
    const reconFresh =
      this.time - this.aiMemory.lastReconAt < 80 &&
      Math.hypot(priorityTarget.x - this.aiMemory.lastReconX, priorityTarget.y - this.aiMemory.lastReconY) < 220;
    let reconGate = false;
    let scoutId: number | null = null;
    let scoutDest: { x: number; y: number } | null = null;
    let stagingDest: { x: number; y: number } | null = null;
    if (isAssault && !objectiveSeen && !reconFresh) {
      const objectiveMoved =
        Math.hypot(priorityTarget.x - this.aiMemory.reconObjectiveX, priorityTarget.y - this.aiMemory.reconObjectiveY) > 260;
      if (this.aiMemory.reconState === 'scouting' && (this.time > this.aiMemory.reconDeadline || objectiveMoved)) {
        // Recon window spent (or objective changed): commit with what is known.
        this.aiMemory.reconState = 'none';
        this.aiMemory.reconScoutId = null;
        this.aiMemory.lastReconAt = this.time;
        this.aiMemory.lastReconX = priorityTarget.x;
        this.aiMemory.lastReconY = priorityTarget.y;
      } else {
        let scout =
          this.aiMemory.reconState === 'scouting'
            ? enemySquads.find(
                (s) =>
                  s.id === this.aiMemory.reconScoutId &&
                  !fallingBack.has(s.id) &&
                  s.embarkedVehicleId === null &&
                  s.garrisonId === null &&
                  aliveOf(s) > 2 &&
                  s.moral >= 30
              )
            : undefined;
        if (!scout) {
          // An advancing squad can be redirected to scout — at match start
          // the only enemy squad already has an attack_move order.
          const pool = fitSquads.filter((s) => s.order === 'idle' || s.order === 'attack_move');
          scout =
            pool.find((s) => s.kind === 'recon') ||
            pool.find((s) => s.kind === 'fpv_squad') ||
            [...pool]
              .filter((s) => s.kind === 'fuzileiros')
              .sort((a, b) => aliveOf(a) - aliveOf(b))[0];
          if (scout) {
            this.aiMemory.reconState = 'scouting';
            this.aiMemory.reconScoutId = scout.id;
            this.aiMemory.reconObjectiveX = priorityTarget.x;
            this.aiMemory.reconObjectiveY = priorityTarget.y;
            this.aiMemory.reconStartedAt = this.time;
            // Window scales with the scout's march to the objective.
            this.aiMemory.reconDeadline =
              this.time +
              Math.min(95, Math.hypot(scout.x - priorityTarget.x, scout.y - priorityTarget.y) / 52 + 20);
            this.aiMemory.scoutSentAt = this.time;
          }
        }
        if (scout) {
          reconGate = true;
          scoutId = scout.id;
          const toBaseD = Math.hypot(eBase.x - priorityTarget.x, eBase.y - priorityTarget.y) || 1;
          const bx = (eBase.x - priorityTarget.x) / toBaseD;
          const by = (eBase.y - priorityTarget.y) / toBaseD;
          const lane = this.aiMemory.lastAttackLane === 'north' ? -1 : 1;
          // Scout stops inside his own sight range of the objective,
          // offset to a flank lane; main force stages behind him.
          scoutDest = {
            x: priorityTarget.x + bx * 250 - by * lane * 70,
            y: priorityTarget.y + by * 250 + bx * lane * 70,
          };
          stagingDest = {
            x: priorityTarget.x + bx * 430,
            y: priorityTarget.y + by * 430,
          };
          // Send/keep the scout on his lane, and pull any main-force squad
          // or vehicle already marching past the staging line back to it —
          // the gate must hold orders issued before recon started, not
          // only idle squads. Units already at the objective stay fighting.
          scout.targetX = scoutDest.x;
          scout.targetY = scoutDest.y;
          scout.order = 'attack_move';
          scout.targetBuildingId = null;
          scout.targetTrenchId = null;
          for (const sq of enemySquads) {
            if (sq.id === scout.id || fallingBack.has(sq.id)) continue;
            if (sq.embarkedVehicleId !== null || sq.garrisonId !== null) continue;
            if (sq.order !== 'attack_move' && sq.order !== 'move') continue;
            if (Math.hypot(sq.x - priorityTarget.x, sq.y - priorityTarget.y) < 480) continue;
            if (Math.hypot(sq.targetX - priorityTarget.x, sq.targetY - priorityTarget.y) >= 430) continue;
            sq.targetX = stagingDest.x + (Math.random() - 0.5) * 110;
            sq.targetY = stagingDest.y + (Math.random() - 0.5) * 110;
            sq.order = 'attack_move';
          }
          for (const v of enemyVehicles) {
            if (v.order !== 'attack_move' && v.order !== 'move') continue;
            if (Math.hypot(v.x - priorityTarget.x, v.y - priorityTarget.y) < 480) continue;
            if (Math.hypot(v.targetX - priorityTarget.x, v.targetY - priorityTarget.y) >= 430) continue;
            v.targetX = stagingDest.x + (Math.random() - 0.5) * 130;
            v.targetY = stagingDest.y + (Math.random() - 0.5) * 130;
            v.order = 'attack_move';
            v.isMoving = true;
          }
        } else if (fitSquads.length > 0 || enemyVehicles.length > 0) {
          // Assault force exists but nobody can scout (all committed):
          // do not stall the whole army forever. With no assault force at
          // all (e.g. the only squad is building the Quartel), leave recon
          // pending instead of marking an objective nobody looked at.
          this.aiMemory.lastReconAt = this.time;
          this.aiMemory.lastReconX = priorityTarget.x;
          this.aiMemory.lastReconY = priorityTarget.y;
        }
      }
    } else if (this.aiMemory.reconState === 'scouting') {
      // Objective now seen / already reconned / no longer assaulting.
      this.aiMemory.reconState = 'none';
      this.aiMemory.reconScoutId = null;
      this.aiMemory.lastReconAt = this.time;
      this.aiMemory.lastReconX = priorityTarget.x;
      this.aiMemory.lastReconY = priorityTarget.y;
    }

    // Rodada 2 logistics AI (same fog/costs/rules as the player):
    // 1) Escort: when its own loaded convoy is held, under fire or running
    //    a threatened road (comandante always), one fit squad rides with
    //    the truck — escort power is what keeps the route open.
    // 2) Intercept: tático/comandante ambush a *spotted* loaded player
    //    convoy away from the player base, sitting on its road ahead of
    //    the truck. Cooldown + defender check keep it from suiciding.
    {
      const ownFobTruck = this.buildings.find(
        (b) => b.team === 'enemy' && b.kind === 'base_avancada' && b.fobSupply && b.fobSupply.truckState === 'to_fob' && b.fobSupply.cargo > 0
      )?.fobSupply;
      const ownFarmTruck = this.farms.find(
        (f) => f.ownerTeam === 'enemy' && f.truck.state === 'to_base' && f.truck.cargo >= 18
      )?.truck;
      const ownTruck = ownFobTruck
        ? { x: ownFobTruck.truckX, y: ownFobTruck.truckY, threatened: ownFobTruck.held || ownFobTruck.underAttackTimer > 0 || ownFobTruck.interdictPower >= 6 }
        : ownFarmTruck
        ? { x: ownFarmTruck.x, y: ownFarmTruck.y, threatened: ownFarmTruck.held || ownFarmTruck.underAttackTimer > 0 || ownFarmTruck.interdictPower >= 6 }
        : null;
      const escortWanted =
        ownTruck !== null &&
        fitSquads.length >= 3 &&
        (ownTruck.threatened || this.config.difficulty === 'comandante');
      if (escortWanted && ownTruck) {
        let escort = enemySquads.find(
          (sq) => sq.id === this.aiMemory.escortSquadId && !fallingBack.has(sq.id) && sq.embarkedVehicleId === null && sq.garrisonId === null && aliveOf(sq) > 2
        );
        if (!escort) {
          escort = fitSquads
            .filter((sq) => sq.id !== scoutId && sq.id !== this.aiMemory.interceptSquadId && sq.ammo >= 25)
            .sort((a, b2) => Math.hypot(a.x - ownTruck.x, a.y - ownTruck.y) - Math.hypot(b2.x - ownTruck.x, b2.y - ownTruck.y))[0];
          if (escort) this.aiMemory.escortSquadId = escort.id;
        }
        if (escort) {
          escort.targetX = ownTruck.x + (escort.x < ownTruck.x ? -55 : 55);
          escort.targetY = ownTruck.y + 40;
          escort.order = 'attack_move';
          escort.targetBuildingId = null;
          escort.targetTrenchId = null;
        }
      } else {
        this.aiMemory.escortSquadId = null;
      }

      const interceptActive =
        this.aiMemory.interceptSquadId !== null && this.time < this.aiMemory.interceptUntil;
      if (!interceptActive) this.aiMemory.interceptSquadId = null;
      if (
        !interceptActive &&
        this.config.difficulty !== 'recruta' &&
        this.time - this.aiMemory.lastInterceptAt > 80 &&
        fitSquads.length >= 4
      ) {
        interface Prey { x: number; y: number; route: Array<{ x: number; y: number }>; routeIdx: number }
        const prey: Prey[] = [];
        for (const b of this.buildings) {
          if (b.team === 'player' && b.kind === 'base_avancada' && b.fobSupply && b.fobSupply.truckState === 'to_fob' && b.fobSupply.cargo >= 14) {
            prey.push({ x: b.fobSupply.truckX, y: b.fobSupply.truckY, route: b.fobSupply.route, routeIdx: b.fobSupply.routeIdx });
          }
        }
        for (const f of this.farms) {
          if (f.ownerTeam === 'player' && f.truck.state === 'to_base' && f.truck.cargo >= 20) {
            prey.push({ x: f.truck.x, y: f.truck.y, route: f.truck.route, routeIdx: f.truck.routeIdx });
          }
        }
        const target = prey
          .filter(
            (t) =>
              this.isVisibleTo('enemy', t.x, t.y) &&
              Math.hypot(t.x - pBase.x, t.y - pBase.y) > 540 &&
              visibleDefenders(t.x, t.y, 330) <= 12
          )
          .sort((a, b2) => Math.hypot(a.x - eBase.x, a.y - eBase.y) - Math.hypot(b2.x - eBase.x, b2.y - eBase.y))[0];
        if (target) {
          const hunter = fitSquads
            .filter(
              (sq) =>
                sq.id !== scoutId &&
                sq.id !== this.aiMemory.escortSquadId &&
                sq.ammo >= 40 &&
                (sq.kind === 'recon' || sq.kind === 'fuzileiros' || sq.kind === 'comandante')
            )
            .sort((a, b2) => Math.hypot(a.x - target.x, a.y - target.y) - Math.hypot(b2.x - target.x, b2.y - target.y))[0];
          if (hunter) {
            // Sit on the road ahead of the truck, not on the truck itself:
            // the interdiction rule then stops the convoy in the kill zone.
            const ahead = target.route[Math.min(target.routeIdx + 2, Math.max(0, target.route.length - 1))];
            hunter.targetX = ahead ? ahead.x : target.x;
            hunter.targetY = ahead ? ahead.y : target.y;
            hunter.order = 'attack_move';
            hunter.targetBuildingId = null;
            hunter.targetTrenchId = null;
            this.aiMemory.interceptSquadId = hunter.id;
            this.aiMemory.interceptUntil = this.time + 55;
            this.aiMemory.lastInterceptAt = this.time;
          }
        }
      }
    }

    // Engineers (same rules/costs/fog as the player): drain own flooded
    // trench first; cut a *spotted* player wire belt blocking the assault
    // lane; otherwise build the defensive system — trench, then a ramal
    // joining it into a network, then wire in front of the line.
    const idleEngineer = fitSquads.find((s) => s.kind === 'engenharia' && s.order === 'idle');
    const floodedOwnTrench = this.trenchSegments
      .filter((t) => t.team === 'enemy' && t.progress >= 100 && t.flood > 0.55)
      .sort((a, b) => b.flood - a.flood)[0];
    const ownTrenches = this.trenchSegments.filter((t) => t.team === 'enemy');
    const ownFinished = ownTrenches.filter((t) => t.progress >= 100);
    const blockingWire = this.wireSegments.find(
      (w) =>
        w.team === 'player' &&
        w.progress >= 100 &&
        Math.hypot((w.x1 + w.x2) * 0.5 - priorityTarget.x, (w.y1 + w.y2) * 0.5 - priorityTarget.y) < 420 &&
        this.isVisibleTo('enemy', (w.x1 + w.x2) * 0.5, (w.y1 + w.y2) * 0.5)
    );
    if (idleEngineer && floodedOwnTrench) {
      this.assignSquadToDrain(idleEngineer, floodedOwnTrench);
    } else if (idleEngineer && blockingWire && isAssault) {
      this.assignSquadToCutWire(idleEngineer, blockingWire);
    } else if (idleEngineer && ownTrenches.length < 1 && econ.supply >= 110) {
      // Search a small grid on its own side of the objective: the fixed
      // 135px line usually fell on the road/urban footprint and the AI
      // never actually dug (found in Rodada 3 harness).
      let placed: TrenchSegment | null = null;
      for (const off of [135, 200, 265, 95]) {
        for (const dy of [0, -95, 95, -175, 175]) {
          const cx = priorityTarget.x - eDir * off;
          placed = this.placeTrenchLine('enemy', cx, priorityTarget.y + dy - 70, cx, priorityTarget.y + dy + 70);
          if (placed) break;
        }
        if (placed) break;
      }
      if (placed) this.assignSquadToTrench(idleEngineer, placed);
    } else if (idleEngineer && ownFinished.length >= 1 && econ.supply >= 80) {
      // Ramal first (tático/comandante): extend the system from an endpoint
      // so the line becomes a connected network (snap joins it physically).
      // If every ramal trace is blocked, fall through to wire below instead
      // of idling forever on a failed branch.
      let ramal: TrenchSegment | null = null;
      if (ownTrenches.length < 4 && econ.supply >= 130 && this.config.difficulty !== 'recruta') {
        const anchor = ownFinished[ownFinished.length - 1];
        const ends = [
          { x: anchor.x1, y: anchor.y1 },
          { x: anchor.x2, y: anchor.y2 },
        ];
        outer: for (const end of ends) {
          for (const dirY of [-1, 1]) {
            for (const bend of [55, 0, -55]) {
              ramal = this.placeTrenchLine(
                'enemy', end.x, end.y, end.x + eDir * bend, end.y + dirY * 135
              );
              if (ramal) break outer;
            }
          }
        }
      }
      if (ramal) {
        this.assignSquadToTrench(idleEngineer, ramal);
      } else if (
        !this.wireSegments.some((w) => w.team === 'enemy' && w.trenchId === ownFinished[0].id)
      ) {
      // Wire belt in front of its own line (toward the player side).
      const seg = ownFinished[0];
      const midX = (seg.x1 + seg.x2) * 0.5;
      const midY = (seg.y1 + seg.y2) * 0.5;
      const side = Math.sign((pBase.x - midX) * seg.normalX + (pBase.y - midY) * seg.normalY) || 1;
      const off = 42 * side;
      const wire = this.placeWireLine(
        'enemy',
        seg.x1 + seg.normalX * off,
        seg.y1 + seg.normalY * off,
        seg.x2 + seg.normalX * off,
        seg.y2 + seg.normalY * off
      );
        if (wire) this.assignSquadToWire(idleEngineer, wire);
      }
    }

    // Dry defensive post far from a supply hub: send idle infantry to feed
    // it from their own stock, exactly what the player must do. (The AA the
    // AI builds by its city normally sits inside hub range and refills
    // itself; this covers a post whose hub line was cut.)
    const dryTurret = this.buildings.find(
      (b) =>
        b.team === 'enemy' &&
        (b.kind === 'posto_mg' || b.kind === 'bunker_aa') &&
        b.progress >= 100 &&
        (b.turretMaxAmmo ?? 0) > 0 &&
        (b.turretAmmo ?? 0) < (b.turretMaxAmmo ?? 1) * 0.25 &&
        !this.buildings.some(
          (hb) =>
            hb.team === 'enemy' &&
            hb.progress >= 100 &&
            (hb.kind === 'hq' || hb.kind === 'galpao' || hb.kind === 'quartel' || hb.kind === 'fabrica_municao') &&
            Math.hypot(hb.x - b.x, hb.y - b.y) < 240
        )
    );
    if (dryTurret) {
      const feeder =
        enemySquads.find(
          (s) =>
            s.kind === 'engenharia' &&
            s.order === 'idle' &&
            s.embarkedVehicleId === null &&
            s.garrisonId === null &&
            s.ammo > 45 &&
            aliveOf(s) > 2
        ) ||
        enemySquads.find(
          (s) =>
            s.order === 'idle' &&
            s.embarkedVehicleId === null &&
            s.garrisonId === null &&
            s.ammo > 55 &&
            aliveOf(s) > 2
        );
      if (feeder && Math.hypot(feeder.x - dryTurret.x, feeder.y - dryTurret.y) > 80) {
        feeder.targetX = dryTurret.x + 45;
        feeder.targetY = dryTurret.y + 30;
        feeder.order = 'move';
        feeder.targetBuildingId = null;
        feeder.targetTrenchId = null;
      }
    }

    let garrisonsOrdered = 0;
    for (let i = 0; i < enemySquads.length; i++) {
      const sq = enemySquads[i];
      if (sq.order !== 'idle' || sq.isRetreating || fallingBack.has(sq.id)) continue;
      if (sq.embarkedVehicleId !== null || sq.garrisonId !== null) continue;
      // Hold position while feeding a not-yet-full defensive post.
      const feedingPost = this.buildings.some(
        (b) =>
          b.team === 'enemy' &&
          (b.kind === 'posto_mg' || b.kind === 'bunker_aa') &&
          b.progress >= 100 &&
          (b.turretAmmo ?? 0) < (b.turretMaxAmmo ?? 0) * 0.9 &&
          Math.hypot(sq.x - b.x, sq.y - b.y) < 95
      );
      if (feedingPost) continue;
      const isScout = scoutId !== null && sq.id === scoutId;
      // Item 6: um terço da força de assalto entra pelo flanco nomeado
      // (Mata do Flanco ao sul, Colina do Mirante ao norte, alternando com
      // a lane) em vez de todo mundo descer a avenida — defesa só frontal
      // passa a ser punida, e a picada/ponte estreita vira frente real.
      // Só enquanto está longe da zona; ao chegar, o próximo tick manda
      // direto ao objetivo (sem loop de waypoint).
      const flankZone = TACTICAL_ZONES.find(
        (z) => z.id === (this.aiMemory.lastAttackLane === 'north' ? 'mata_flanco' : 'mirante')
      );
      const flankDest =
        isAssault && !reconGate && i % 3 === 1 && flankZone &&
        Math.hypot(sq.x - flankZone.x, sq.y - flankZone.y) > 300 &&
        Math.hypot(sq.x - priorityTarget.x, sq.y - priorityTarget.y) > 700
          ? { x: flankZone.x, y: flankZone.y }
          : null;
      const dest = isScout && scoutDest
        ? scoutDest
        : reconGate && stagingDest
        ? stagingDest
        : flankDest
        ? flankDest
        : i % 3 === 2 && candidates.length > 1 && candidates[1].defenders <= 12
        ? candidates[1]
        : priorityTarget;

      // Patrol: while holding (no assault), recon/FPV squads sweep a lane
      // toward the next objective instead of sitting on the point, so the
      // next assault starts with fresh eyes. Alternates north/south lane.
      if (!reconGate && !isAssault && (sq.kind === 'recon' || sq.kind === 'fpv_squad')) {
        const toward = candidates[0] ?? { x: pBase.x, y: pBase.y };
        const lane = this.aiMemory.lastAttackLane === 'north' ? -1 : 1;
        const px = holdTarget.x + (toward.x - holdTarget.x) * 0.45;
        const py = holdTarget.y + (toward.y - holdTarget.y) * 0.45 + lane * 130;
        if (Math.hypot(sq.x - px, sq.y - py) > 210 && Math.hypot(sq.x - holdTarget.x, sq.y - holdTarget.y) < 420) {
          sq.targetX = px;
          sq.targetY = py;
          sq.order = 'attack_move';
          sq.targetBuildingId = null;
          sq.targetTrenchId = null;
          this.aiMemory.lastAttackLane = lane < 0 ? 'south' : 'north';
          continue;
        }
      }

      // Infantry garrisons an empty house covering the objective (one per
      // decision tick, never a building another squad is already entering).
      if (!reconGate && garrisonsOrdered < 1 && (sq.kind === 'fuzileiros' || sq.kind === 'recon' || sq.kind === 'comandante')) {
        const house = this.urbanBuildings.find(
          (ub) =>
            ub.kind !== 'praca' &&
            ub.damageState !== 'ruina' &&
            ub.garrisonSquadIds.length === 0 &&
            Math.hypot(ub.x - dest.x, ub.y - dest.y) < 300 &&
            !enemySquads.some((o) => o.order === 'garrison' && o.targetBuildingId === ub.id)
        );
        if (house) {
          sq.order = 'garrison';
          sq.targetBuildingId = house.id;
          sq.targetTrenchId = null;
          sq.garrisonDoorX = house.x;
          sq.garrisonDoorY = house.y + house.height * 0.5 + 12;
          sq.garrisonTransition = 'none';
          sq.targetX = sq.garrisonDoorX;
          sq.targetY = sq.garrisonDoorY;
          garrisonsOrdered++;
          continue;
        }
      }

      // Man a finished friendly trench near the objective instead of
      // standing in the open on the point.
      const trench = this.trenchSegments
        .filter(
          (t) =>
            t.team === 'enemy' &&
            t.progress >= 100 &&
            t.flood < 0.8 && // don't man a brim-full ditch if the point is holdable dry
            Math.hypot((t.x1 + t.x2) * 0.5 - dest.x, (t.y1 + t.y2) * 0.5 - dest.y) < 270
        )
        .sort((a, b) => a.flood - b.flood)[0];
      if (!reconGate && trench && sq.kind !== 'fpv_squad' && sq.kind !== 'morteiros') {
        const t = 0.25 + (i % 3) * 0.25;
        // Same protected network movement the player gets.
        this.orderSquadMove(
          sq,
          trench.x1 + (trench.x2 - trench.x1) * t,
          trench.y1 + (trench.y2 - trench.y1) * t
        );
        sq.targetTrenchId = trench.id;
        continue;
      }

      // Already standing on a contested/own point: hold it (capture/defend)
      // instead of abandoning it for this tick's weakest point.
      const holdingPoint = !isScout && this.capturePoints.some(
        (cp) =>
          Math.hypot(sq.x - cp.x, sq.y - cp.y) < 320 &&
          (cp.owner !== 'enemy' || candidates.length === 0)
      );
      if (holdingPoint) continue;

      // FPV operators stay a step behind the objective, in launch range.
      const backOff = sq.kind === 'fpv_squad' && !isScout ? 170 : 0;
      const toBase = Math.hypot(eBase.x - dest.x, eBase.y - dest.y) || 1;
      sq.targetX = dest.x + ((eBase.x - dest.x) / toBase) * backOff + (Math.random() - 0.5) * 130;
      sq.targetY = dest.y + ((eBase.y - dest.y) / toBase) * backOff + (Math.random() - 0.5) * 130;
      sq.order = 'attack_move';
    }

    for (const v of enemyVehicles) {
      const citySupport = nearestEnemyBuilding(v.x, v.y, ['hq', 'oficina', 'galpao']);
      const fobSupport = this.buildings
        .filter(
          (b) =>
            b.team === 'enemy' &&
            b.kind === 'base_avancada' &&
            b.progress >= 100 &&
            b.fobSupply &&
            b.fobSupply.fobFuel > 10
        )
        .sort((a, b) => Math.hypot(a.x - v.x, a.y - v.y) - Math.hypot(b.x - v.x, b.y - v.y))[0];
      const support =
        fobSupport &&
        (!citySupport ||
          Math.hypot(fobSupport.x - v.x, fobSupport.y - v.y) < Math.hypot(citySupport.x - v.x, citySupport.y - v.y))
          ? fobSupport
          : citySupport;
      const needsSupport = v.fuel < 25 || v.hp < v.spec.maxHp * 0.3;
      if (needsSupport && support) {
        if (Math.hypot(support.x - v.x, support.y - v.y) < 165 && v.fuel < 80) {
          v.order = 'idle'; // refuelling at the support building
        } else if (Math.hypot(support.x - v.x, support.y - v.y) >= 165) {
          v.targetX = support.x + (Math.random() - 0.5) * 80;
          v.targetY = support.y + (Math.random() - 0.5) * 80;
          v.order = 'move';
          v.isMoving = true;
        }
        continue;
      }
      if (v.order === 'idle') {
        const vDest = reconGate && stagingDest ? stagingDest : priorityTarget;
        v.targetX = vDest.x + (Math.random() - 0.5) * 160;
        v.targetY = vDest.y + (Math.random() - 0.5) * 160;
        v.order = 'attack_move';
        v.isMoving = true;
      }
    }
  }

  // Helper queries
  public areHostile(a: TeamId, b: TeamId): boolean {
    if (a === b) return false;
    if ((a === 'player' && b === 'rebel') || (a === 'rebel' && b === 'player')) {
      return this.rebelDiplomacy.relation === 'hostile';
    }
    if ((a === 'rebel' && b === 'enemy') || (a === 'enemy' && b === 'rebel')) {
      return true;
    }
    return true;
  }

  private findNearestGroundEnemy(
    team: TeamId,
    x: number,
    y: number,
    range: number,
    preferArmor = false
  ): { x: number; y: number; dist: number } | null {
    let best: { x: number; y: number; dist: number } | null = null;
    let bestScore = range;

    const consider = (cx: number, cy: number, scoreBonus: number) => {
      const d = Math.hypot(cx - x, cy - y);
      if (d > range) return;
      const score = d - scoreBonus;
      if (score < bestScore) {
        bestScore = score;
        best = { x: cx, y: cy, dist: d };
      }
    };

    for (const sq of this.squads) {
      if (sq.surrendered || !this.areHostile(team, sq.team) || sq.embarkedVehicleId !== null) continue;
      if (Math.hypot(sq.x - x, sq.y - y) > range + 90) continue;
      for (const sol of sq.soldiers) {
        if (sol.state !== 'alive') continue;
        consider(sol.x, sol.y, 0);
      }
    }

    for (const v of this.vehicles) {
      if (!this.areHostile(team, v.team)) continue;
      // AT priority: heavier and harder-hitting armor first. A tank at
      // 190px beats infantry at 60px for the rocket man; for everyone
      // else it stays plain nearest-target.
      const armorBonus = preferArmor
        ? 150 + Math.min(70, v.spec.maxHp / 10) + (v.spec.damage > 25 ? 25 : 0)
        : 0;
      consider(v.x, v.y, armorBonus);
    }

    for (const f of this.farms) {
      if (f.ownerTeam === 'neutral' || !this.areHostile(team, f.ownerTeam)) continue;
      if (f.truck.state === 'destroyed') continue;
      consider(f.truck.x, f.truck.y, preferArmor ? 55 : 0);
    }

    for (const b of this.buildings) {
      if (b.kind === 'base_avancada' && b.fobSupply && b.fobSupply.truckState !== 'destroyed' && this.areHostile(team, b.team)) {
        consider(b.fobSupply.truckX, b.fobSupply.truckY, preferArmor ? 55 : 0);
      }
      if (!this.areHostile(team, b.team)) continue;
      // Buildings: slight preference for normal fire (legacy behavior),
      // strong deprioritization for AT so rockets are not wasted on walls
      // while infantry/armor is in reach.
      consider(b.x, b.y, preferArmor ? -75 : 20);
    }

    return best;
  }

  private pushPointOutOfBuildings(x: number, y: number): { x: number; y: number } {
    let px = x;
    let py = y;
    const pushOut = (cx: number, cy: number, hw: number, hh: number) => {
      const dx = px - cx;
      const dy = py - cy;
      if (Math.abs(dx) < hw && Math.abs(dy) < hh) {
        const ox = hw - Math.abs(dx);
        const oy = hh - Math.abs(dy);
        if (ox < oy) px += dx >= 0 ? ox : -ox;
        else py += dy >= 0 ? oy : -oy;
      }
    };
    for (const b of this.buildings) {
      if (b.kind === 'trincheira' || b.kind === 'heliponto' || b.kind === 'pista') continue;
      pushOut(b.x, b.y, b.width * 0.5 + 8, b.height * 0.5 + 8);
    }
    for (const ub of this.urbanBuildings) {
      if (ub.kind === 'praca' || ub.damageState === 'ruina') continue;
      pushOut(ub.x, ub.y, ub.width * 0.5 + 7, ub.height * 0.5 + 7);
    }
    return { x: px, y: py };
  }

  private pushOutOfBuildings(sol: Soldier) {
    const pushed = this.pushPointOutOfBuildings(sol.x, sol.y);
    sol.x = pushed.x;
    sol.y = pushed.y;
  }

  // Nearest usable cover point within `radius` of (x, y): drawn/prefab
  // trench, sandbag MG/AA post, urban building wall, barricade/crates/wreck.
  // Scored by distance minus a quality bonus, and (when a squad anchor is
  // given) leashed to 125px of the squad position so nobody abandons it.
  private findNearestCover(
    x: number,
    y: number,
    radius: number,
    slotIndex: number,
    anchorX?: number,
    anchorY?: number,
    opts?: {
      threat?: { x: number; y: number } | null;
      selfId?: number;
      team?: TeamId;
      preferTrench?: boolean;
    }
  ): { x: number; y: number } | null {
    let best: { x: number; y: number } | null = null;
    let bestScore = Infinity;
    // Reservation: spots teammates already chose, so two men don't claim
    // the same corner of the same wall (they spread along it instead).
    const reserved: Array<{ x: number; y: number }> = [];
    if (opts?.team) {
      for (const sq of this.squads) {
        if (sq.team !== opts.team) continue;
        for (const sol of sq.soldiers) {
          if (sol.state !== 'alive' || sol.id === opts.selfId) continue;
          if (sol.coverTargetX !== null && sol.coverTargetY !== null) {
            reserved.push({ x: sol.coverTargetX, y: sol.coverTargetY });
          }
        }
      }
    }
    // Shield side: cover reached by moving away from the threat (wall or
    // parapet between him and the fire) beats cover on the exposed side.
    let awayX = 0;
    let awayY = 0;
    if (opts?.threat) {
      const ad = Math.hypot(x - opts.threat.x, y - opts.threat.y) || 1;
      awayX = (x - opts.threat.x) / ad;
      awayY = (y - opts.threat.y) / ad;
    }
    const consider = (cx: number, cy: number, qualityBonus: number, isTrench = false) => {
      const d = Math.hypot(cx - x, cy - y);
      if (d > radius + qualityBonus) return;
      if (anchorX !== undefined && anchorY !== undefined && Math.hypot(cx - anchorX, cy - anchorY) > 125) return;
      let score = d - qualityBonus * (isTrench && opts?.preferTrench ? 1.5 : 1);
      if (opts?.threat && d > 4) {
        const shieldDot = ((cx - x) / d) * awayX + ((cy - y) / d) * awayY;
        score -= shieldDot * 16;
      }
      for (const r of reserved) {
        if (Math.hypot(cx - r.x, cy - r.y) < 14) score += 20;
      }
      // Never pick a "cover" spot inside hostile wire: snagged + exposed.
      if (opts?.team) {
        for (const w of this.wireSegments) {
          if (w.progress < 100 || !this.areHostile(opts.team, w.team)) continue;
          if (this.pointToSegmentInfo(cx, cy, w.x1, w.y1, w.x2, w.y2).dist <= 15) {
            score += 90;
            break;
          }
        }
      }
      if (score < bestScore) {
        bestScore = score;
        best = { x: cx, y: cy };
      }
    };

    for (const seg of this.trenchSegments) {
      if (seg.progress < 100) continue;
      const info = this.pointToSegmentInfo(x, y, seg.x1, seg.y1, seg.x2, seg.y2);
      if (info.dist > radius + 30) continue;
      // Slot along the trench near the projection, spread by soldier index
      const segLen = Math.max(1, seg.length);
      const along = ((slotIndex % 5) - 2) * 13;
      const ux = (seg.x2 - seg.x1) / segLen;
      const uy = (seg.y2 - seg.y1) / segLen;
      // A flooded trench is still cover, just worse: soldiers prefer a dry
      // wall/post when one is comparably close. A connected system beats an
      // isolated stretch: the network is shelter he can also move along.
      const netBonus = Math.min(14, (this.trenchNetworkSize(seg.networkId) - 1) * 4);
      consider(info.cx + ux * along, info.cy + uy * along, 30 * (1 - 0.55 * seg.flood) + netBonus, true);
    }

    // Shell craters: shallow cover a man drops into under fire — worse
    // than the deep trench, better than open ground; muddy bowls less so.
    for (const cr of this.craters) {
      const d = Math.hypot(cr.x - x, cr.y - y);
      if (d > radius + cr.radius) continue;
      const a = (slotIndex * 1.7) % (Math.PI * 2);
      consider(
        cr.x + Math.cos(a) * cr.radius * 0.35,
        cr.y + Math.sin(a) * cr.radius * 0.35,
        10 + 12 * cr.depth - 6 * cr.mud
      );
    }

    for (const b of this.buildings) {
      if (b.progress < 100) continue;
      if (b.kind === 'trincheira') {
        const offset = ((slotIndex % 5) - 2) * 14;
        const row = Math.floor(slotIndex / 5) * 10 - 5;
        consider(b.x + offset, b.y + row, 30 * (1 - 0.55 * (b.flood ?? 0)), true);
      } else if (b.kind === 'posto_mg' || b.kind === 'bunker_aa') {
        // Sandbag ring around the post
        const a = (slotIndex * 1.15) % (Math.PI * 2);
        const r = Math.max(b.width, b.height) * 0.5 + 12;
        consider(b.x + Math.cos(a) * r, b.y + Math.sin(a) * r, 22);
      }
    }

    for (const ub of this.urbanBuildings) {
      if (ub.kind === 'praca' || ub.damageState === 'ruina') continue;
      // Point just outside the nearest wall
      const cx = Math.max(ub.x - ub.width * 0.5 - 12, Math.min(ub.x + ub.width * 0.5 + 12, x + ((slotIndex % 3) - 1) * 12));
      const cy = Math.max(ub.y - ub.height * 0.5 - 12, Math.min(ub.y + ub.height * 0.5 + 12, y));
      if (Math.abs(cx - ub.x) < ub.width * 0.5 + 6 && Math.abs(cy - ub.y) < ub.height * 0.5 + 6) continue;
      consider(cx, cy, 18);
    }

    for (const p of this.props) {
      if (p.kind !== 'barricade' && p.kind !== 'crates' && p.kind !== 'car' && p.kind !== 'car_wreck' && p.kind !== 'tree' && p.kind !== 'bush' && p.kind !== 'rock') continue;
      const a = (slotIndex * 1.15) % (Math.PI * 2);
      const r = p.kind === 'tree' ? 19 : 22;
      consider(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, p.kind === 'tree' || p.kind === 'bush' ? 8 : p.kind === 'rock' ? 14 : 16);
    }

    return best;
  }
  private updateFogOfWar() {
    // Demote visible (2) to explored (1)
    for (let i = 0; i < this.fogPlayer.length; i++) {
      if (this.fogPlayer[i] === 2) this.fogPlayer[i] = 1;
      if (this.fogEnemy[i] === 2) this.fogEnemy[i] = 1;
    }

    const revealCircle = (grid: Uint8Array, wx: number, wy: number, radius: number) => {
      const rCells = Math.ceil(radius / FOG_CELL);
      const cx = Math.floor(wx / FOG_CELL);
      const cy = Math.floor(wy / FOG_CELL);
      const rSq = radius * radius;
      const minX = Math.max(0, cx - rCells);
      const maxX = Math.min(FOG_COLS - 1, cx + rCells);
      const minY = Math.max(0, cy - rCells);
      const maxY = Math.min(FOG_ROWS - 1, cy + rCells);

      for (let gy = minY; gy <= maxY; gy++) {
        const wyCell = (gy + 0.5) * FOG_CELL;
        const dy = wyCell - wy;
        const rowOff = gy * FOG_COLS;
        for (let gx = minX; gx <= maxX; gx++) {
          const dx = (gx + 0.5) * FOG_CELL - wx;
          if (dx * dx + dy * dy <= rSq) {
            grid[rowOff + gx] = 2;
          }
        }
      }
    };

    const nightFactor = this.isNight() ? 0.78 : 1.0;
    const rainFactor = this.rainVisionFactor(); // mist/rain curtain, both sides
    const philVision = this.config.philosophy === 'tatica' ? 1.1 : 1.0;

    for (const b of this.buildings) {
      const grid = b.team === 'player' ? this.fogPlayer : b.team === 'enemy' ? this.fogEnemy : null;
      if (grid) revealCircle(grid, b.x, b.y, b.sightRange * nightFactor * rainFactor);
    }

    for (const sq of this.squads) {
      if (sq.embarkedVehicleId !== null) continue;
      const grid =
        sq.team === 'player'
          ? this.fogPlayer
          : sq.team === 'enemy'
          ? this.fogEnemy
          : sq.team === 'rebel' && this.rebelDiplomacy.relation === 'allied'
          ? this.fogPlayer
          : null;
      if (!grid) continue;
      const tpl = SQUAD_TEMPLATES[sq.kind];
      const vBonus = sq.team === 'player' ? philVision : 1.0;
      revealCircle(grid, sq.x, sq.y, tpl.sightRange * nightFactor * rainFactor * vBonus);
    }

    for (const v of this.vehicles) {
      const grid = v.team === 'player' ? this.fogPlayer : v.team === 'enemy' ? this.fogEnemy : null;
      if (grid) revealCircle(grid, v.x, v.y, v.spec.sightRange * nightFactor * rainFactor);
    }

    for (const a of this.aircraft) {
      const grid = a.team === 'player' ? this.fogPlayer : this.fogEnemy;
      const r = a.spec.kind === 'radar' ? a.spec.radius * (1 - 0.12 * this.rainIntensity) : 340 * rainFactor;
      revealCircle(grid, a.x, a.y, r);
    }

    for (const d of this.fpvDrones) {
      const grid = d.team === 'player' ? this.fogPlayer : d.team === 'enemy' ? this.fogEnemy : null;
      if (grid) revealCircle(grid, d.x, d.y, 125 * (1 - 0.2 * this.rainIntensity));
    }

    for (const intel of this.intelReveals) {
      const grid = intel.team === 'player' ? this.fogPlayer : intel.team === 'enemy' ? this.fogEnemy : null;
      if (grid) revealCircle(grid, intel.x, intel.y, intel.radius);
    }
  }

  public isVisibleTo(team: 'player' | 'enemy', wx: number, wy: number): boolean {
    const gx = Math.max(0, Math.min(FOG_COLS - 1, Math.floor(wx / FOG_CELL)));
    const gy = Math.max(0, Math.min(FOG_ROWS - 1, Math.floor(wy / FOG_CELL)));
    const grid = team === 'player' ? this.fogPlayer : this.fogEnemy;
    return grid[gy * FOG_COLS + gx] === 2;
  }

  public isNight(): boolean {
    return this.timeOfDay >= 19.2 || this.timeOfDay <= 5.5;
  }

  public getTotalSoldiers(): { player: number; enemy: number; rebel: number; total: number } {
    let player = 0;
    let enemy = 0;
    let rebel = 0;
    for (const sq of this.squads) {
      // Alive only — same definition as the squad card (downed men were
      // inflating HOMENS above the card count during combat).
      const count = sq.soldiers.filter((s) => s.state === 'alive').length;
      if (sq.team === 'player') player += count;
      else if (sq.team === 'enemy') enemy += count;
      else rebel += count;
    }
    return { player, enemy, rebel, total: player + enemy + rebel };
  }

  private checkVictory() {
    const playerHQ = this.buildings.some((b) => b.team === 'player' && b.kind === 'hq');
    const enemyHQ = this.buildings.some((b) => b.team === 'enemy' && b.kind === 'hq');

    if (!enemyHQ) {
      this.gameOver = { winner: 'player', reason: 'Centro de Comando inimigo destruído!' };
    } else if (!playerHQ) {
      this.gameOver = { winner: 'enemy', reason: 'Seu Centro de Comando foi destruído.' };
    } else if (this.config.mode === 'fronteira') {
      if (this.enemyTickets <= 0) {
        this.gameOver = { winner: 'player', reason: 'Tickets do inimigo zerados pelo controle dos Pontos A/B/C!' };
      } else if (this.playerTickets <= 0) {
        this.gameOver = { winner: 'enemy', reason: 'Seus tickets se esgotaram após perda de território.' };
      }
    } else if (this.config.mode === 'ondas' && this.waveNumber > 8) {
      const remainingEnemy = this.squads.some((s) => s.team === 'enemy') || this.vehicles.some((v) => v.team === 'enemy');
      if (!remainingEnemy) {
        this.gameOver = { winner: 'player', reason: 'Todas as 8 ondas de assalto inimigas foram repelidas!' };
      }
    }
  }
}
