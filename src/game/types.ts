export type FactionId = 'brasil' | 'eua' | 'russia' | 'china';
export type TeamId = 'player' | 'enemy' | 'rebel';
export type GameMode = 'fronteira' | 'ondas';
export type Difficulty = 'recruta' | 'tatico' | 'comandante';
export type PhilosophyId = 'tatica' | 'economica' | 'humanitaria' | 'implacavel';
export type WeatherType = 'limpo' | 'chuva';

export type SquadKind =
  | 'fuzileiros'
  | 'recon'
  | 'morteiros'
  | 'engenharia'
  | 'comandante'
  | 'suprimento'
  | 'fpv_squad'
  | 'fpv_rebel';
export type SoldierRole =
  | 'fuzileiro'
  | 'medico'
  | 'sniper'
  | 'rocket'
  | 'mg'
  | 'fpv'
  | 'morteiro'
  | 'granadeiro'
  | 'engenheiro'
  | 'comandante'
  | 'suprimento'
  | 'manpads'
  | 'rebelde_ak'
  | 'rebelde_rpg'
  | 'rebelde_aa'
  | 'milicia';

export type Stance = 'agressiva' | 'defensiva' | 'furtiva';
export type OrderType = 'idle' | 'move' | 'attack_move' | 'garrison' | 'embark' | 'dig' | 'build' | 'drain' | 'wire' | 'cut_wire';

export type VeterancyRank = 'recruta' | 'experiente' | 'veterano';
export type SoldierTrait =
  | 'calmo_sob_fogo'
  | 'nervoso'
  | 'veterano_trincheira'
  | 'bom_de_mira'
  | 'protetor_esquadrao';

export type SoldierAction =
  | 'idle'
  | 'walking'
  | 'running'
  | 'firing'
  | 'reloading'
  | 'digging'
  | 'building'
  | 'carrying'
  | 'dragging'
  | 'garrisoning'
  | 'entering'
  | 'exiting'
  | 'surrendered';

export type BuildingKind =
  | 'hq'
  | 'fazenda'
  | 'galpao'
  | 'fabrica_municao'
  | 'quartel'
  | 'oficina'
  | 'heliponto'
  | 'pista'
  | 'estacao_medica'
  | 'base_avancada'
  | 'trincheira'
  | 'bunker_aa'
  | 'posto_mg';

export type UrbanBuildingKind =
  | 'casa'
  | 'apartamento'
  | 'mercado'
  | 'escola'
  | 'posto_saude'
  | 'igreja'
  | 'praca';

export type DamageState = 'inteiro' | 'danificado' | 'ruina';

export interface Vec2 {
  x: number;
  y: number;
}

export interface CityZone {
  team: 'player' | 'enemy';
  side: 'west' | 'east';
  x: number;
  y: number;
  radius: number;
}

export interface VehicleSpec {
  id: string;
  name: string;
  roleLabel: string;
  costSupply: number;
  costFuel: number;
  buildTime: number;
  maxHp: number;
  speed: number;
  amphibious: boolean;
  capacity: number; // number of squads (e.g. 1 = up to 10 soldiers)
  range: number;
  damage: number;
  antiArmor: number;
  antiAir: boolean;
  fireRate: number; // shots/sec
  fuelCapacity: number;
  fuelBurnPerSec: number;
  sightRange: number;
  hullColor: string;
  accentColor: string;
  turretStyle: 'none' | 'mg' | 'autocannon' | 'tank' | 'artillery' | 'radar';
  wheels: 4 | 6 | 8 | 0; // 0 = tracked
}

export interface AircraftSpec {
  id: string;
  name: string;
  kind: 'cas' | 'strike' | 'supply' | 'radar' | 'heli_attack' | 'heli_transport';
  description: string;
  costSupply: number;
  costFuel: number;
  cooldown: number;
  speed: number;
  maxHp: number;
  damage: number;
  radius: number;
  color: string;
}

export interface FactionSpec {
  id: FactionId;
  name: string;
  shortName: string;
  doctrine: string;
  description: string;
  primaryColor: string;
  secondaryColor: string;
  uniformColor: string;
  helmetColor: string;
  accentColor: string;
  vehicles: VehicleSpec[];
  aircraft: AircraftSpec[];
}

export interface BuildingSpec {
  kind: BuildingKind;
  name: string;
  tab: 'obras' | 'municao' | 'fazenda' | 'defesa';
  description: string;
  costSupply: number;
  costFood: number;
  buildTime: number;
  maxHp: number;
  width: number;
  height: number;
  sightRange: number;
  requires?: BuildingKind[];
  maxCount?: number;
  turretMaxAmmo?: number; // finite ammunition for defensive structures (posto_mg / bunker_aa)
  turretAmmoLabel?: string; // 'tiros' | 'mísseis'
  buildRadiusFromHQ?: number;
  cityOnly?: boolean;
  allowsFrontlinePlacement?: boolean;
}

export interface SoldierBio {
  fullName: string;
  age: number;
  hometown: string;
  previousProfession: string;
  motive: string;
  backstory: string;
}

export interface CrewMember {
  name: string;
  duty: string;
  bio: SoldierBio;
}

/** Battle history carried by a vehicle (and, in miniature, by soldiers and
 *  defensive buildings): engagements are counted when combat resumes after
 *  a quiet gap, kills/damage are credited to the actual shooter. */
export interface CombatRecord {
  battles: number;
  kills: number;
  vehicleKills: number;
  shotsFired: number;
  damageDealt: number;
  damageTaken: number;
  lastCombatAt: number; // engine time of last shot/hit (-999 = never)
}

export type InspectTarget =
  | { kind: 'soldier'; id: number; squadId: number }
  | { kind: 'vehicle'; id: number }
  | { kind: 'building'; id: number }
  | { kind: 'urban'; id: number };

export interface Soldier {
  id: number;
  squadId: number;
  team: TeamId;
  role: SoldierRole;
  name: string;
  rank: VeterancyRank;
  xp: number;
  moral: number;
  accuracy: number;
  courage: number;
  trait: SoldierTrait;
  bio: SoldierBio;
  record: CombatRecord;
  skinTone: string;
  helmetVariant: 0 | 1 | 2;
  packVariant: 0 | 1 | 2;
  action: SoldierAction;
  recoilTimer: number;
  reloadTimer: number;
  ammoInMag: number;
  maxMag: number;
  workAnimPhase: number;
  dragTargetId: number | null;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  maxHp: number;
  state: 'alive' | 'downed' | 'dead';
  downedTimer: number;
  deathTime?: number; // engine time da morte (animacao de queda + corpo)
  grenadeTimer: number; // >0: arremesso de granada em curso (anim 5 quadros)
  grenadeCooldown: number; // ate o proximo arremesso do fuzileiro
  jumpTimer: number; // >0: pulando obstaculo/trincheira/arame (anim 5 quadros)
  wasInTrench: boolean; // transicao de borda dispara o pulo
  wasInWire: boolean;
  inCover: boolean;
  directionalCover: number; // 0..1 directional protection from drawn trenches
  trenchFlood: number; // 0..1 flood level of the trench he is standing in (0 = dry / not in one)
  inTrench: boolean; // standing inside a finished drawn/prefab trench (renderer sinks him chest-deep)
  floodExposure: number; // seconds spent standing in a flooded trench (drives the morale drain)
  inCrater: boolean; // standing in a shell crater (shallow cover, muddy floor)
  craterDepth: number; // 0..1 depth of that crater
  inWire: boolean; // entangled in finished barbed wire (slow + exposed)
  mudDepth: number; // 0..1 mud underfoot (wet soil / crater mud / flooded ditch)
  bombardmentTimer: number; // seconds of recent artillery/mortar exposure still shaking him
  bombardmentIntensity: number; // 0..1 stacked shelling pressure (decays with the timer)
  suppressed: number; // 0..1
  crouched: boolean; // suppression past his tolerance: ducking/kneeling, slower, worse aim
  brokenTimer: number; // seconds pinned past tolerance (drives the individual fall-back)
  fallBackTimer: number; // >0: he broke and is falling back to the squad/rear on his own
  fallBackCooldown: number; // immunity window so one burst cannot loop him forever
  evacPatientId: number | null; // medic: patient he is dragging to cover/station
  evacTargetX: number | null;
  evacTargetY: number | null;
  // Cached autonomous cover decision (re-evaluated on a staggered tick, not per frame)
  coverTargetX: number | null;
  coverTargetY: number | null;
  coverDecisionTimer: number;
  fireCooldown: number;
  walkPhase: number;
  heightScale: number;
  colorJitter: number;
  healingTargetId: number | null;
  droneStock: number;
  droneRecharge: number;
}

export interface Squad {
  id: number;
  team: TeamId;
  faction: FactionId | 'rebel';
  kind: SquadKind;
  name: string;
  soldiers: Soldier[];
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  order: OrderType;
  stance: Stance;
  moral: number; // 0..100
  ammo: number; // 0..100
  maxAmmo: number;
  ammoLowWarned: boolean;
  ammoEmptyWarned: boolean;
  xp: number;
  veterancy: 0 | 1 | 2 | 3;
  selected: boolean;
  garrisonId: number | null;
  garrisonTransition: 'none' | 'entering' | 'exiting';
  garrisonDoorX: number;
  garrisonDoorY: number;
  garrisonTransitionTimer: number;
  garrisonQueue: number[]; // soldier ids filing through the door, head first (one at a time)
  garrisonDoorCooldown: number; // seconds until the next man may cross the doorway
  embarkedVehicleId: number | null;
  smokeCooldown: number;
  digProgress: number;
  targetBuildingId: number | null;
  targetTrenchId: number | null;
  targetWireId: number | null;
  trenchPath: Array<{ x: number; y: number }>; // protected route along a connected trench network
  trenchPathIdx: number;
  targetVehicleId: number | null;
  homePostX: number;
  homePostY: number;
  alertRadius: number;
  isRetreating: boolean;
  surrendered: boolean;
  prisonerOwner: TeamId | null;
  prisonerEscapeTimer: number;
  prisonerRewarded: boolean;
  surrenderCheckTimer: number; // staggered decision tick for the surrender roll
  speechText: string | null;
  speechTimer: number;
}

export interface Vehicle {
  id: number;
  team: TeamId;
  faction: FactionId | 'rebel';
  spec: VehicleSpec;
  x: number;
  y: number;
  angle: number;
  turretAngle: number;
  targetX: number;
  targetY: number;
  hp: number;
  fuel: number;
  fuelLowWarned: boolean;
  fuelEmptyWarned: boolean;
  selected: boolean;
  passengerSquadIds: number[];
  fireCooldown: number;
  isMoving: boolean;
  inWater: boolean;
  xp: number;
  veterancy: 0 | 1 | 2 | 3;
  order: 'idle' | 'move' | 'attack_move';
  callsign: string;
  crew: CrewMember[]; // men drawn from the barracks; they occupy personnel slots
  crewRequired: number;
  record: CombatRecord;
  commissionedAt: number; // engine time it rolled out
  killCredited?: boolean;
}

export interface VehicleWreck {
  id: number;
  team: TeamId;
  faction: FactionId | 'rebel';
  spec: VehicleSpec;
  x: number;
  y: number;
  angle: number;
  turretAngle: number;
  age: number; // seconds since death (fire -> smoulder -> fade)
  maxAge: number;
}

export type SupplyCutReason = 'none' | 'interdicted' | 'truck_destroyed' | 'no_hub';

export interface FobSupplyState {
  truckX: number;
  truckY: number;
  truckAngle: number;
  truckHp: number;
  truckMaxHp: number;
  truckState: 'at_city' | 'to_fob' | 'unloading' | 'to_city' | 'destroyed';
  cargo: number; // cargoAmmo + cargoFuel, kept for renderer/turret feeding
  cargoAmmo: number;
  cargoFuel: number;
  maxCargo: number;
  respawnTimer: number;
  fobAmmo: number;
  maxFobAmmo: number;
  fobFuel: number;
  maxFobFuel: number;
  supplyCut: boolean;
  cutReason: SupplyCutReason;
  cutTimer: number;
  // Rodada 2: physical, cuttable logistics. The truck follows the road
  // route hub<->FOB; a hostile force sitting on that route (stronger than
  // the escort near it) interdicts the line and the driver holds position
  // instead of driving into the ambush.
  route: Array<{ x: number; y: number }>; // hub -> FOB road route (display + interdiction)
  routeIdx: number; // waypoint the truck is currently driving to
  routeDest: 'fob' | 'hub' | null;
  held: boolean; // stopped because the road ahead is blocked/ambushed
  blockX: number | null; // where the interdicting force sits on the route
  blockY: number | null;
  escortPower: number; // friendly combat power near route/truck
  interdictPower: number; // hostile combat power near route/truck
  interdictTimer: number; // sustained-interdiction hysteresis
  clearTimer: number;
  underAttackTimer: number; // >0 while taking fire (HUD/minimap alert)
  lastTruckHp: number;
  attackWarnCooldown: number;
  heldWarned: boolean;
  waitingStock: boolean; // at hub, cannot afford a worthwhile load yet
  loadWaitTimer: number;
}

export interface Building {
  id: number;
  team: TeamId;
  kind: BuildingKind;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hp: number;
  maxHp: number;
  progress: number; // 0..100 (100 = operational)
  underFirePaused: boolean;
  activeWorkers: number;
  rallyX: number;
  rallyY: number;
  sightRange: number;
  garrisonSquadIds: number[];
  productionQueue: Array<{
    type: 'squad' | 'vehicle';
    key: string;
    label: string;
    remaining: number;
    total: number;
    personnel: number; // trainees (squad) or crew (vehicle) reserved from barracks capacity
    waitingCrew?: boolean; // finished vehicle held in the workshop: no crew/capacity yet
    waitingNotified?: boolean;
  }>;
  builtAt: number; // engine time construction started (0 = starting base)
  record: CombatRecord; // turret posts: shots/kills; every building: damage taken
  workTimer: number;
  fireCooldown: number;
  selected: boolean;
  flood?: number; // 0..1 rainwater flooding (prefab 'trincheira' only)
  floodWarned?: boolean;
  turretAmmo?: number; // remaining rounds/missiles (posto_mg / bunker_aa only)
  turretMaxAmmo?: number;
  turretAmmoLowWarned?: boolean;
  turretAmmoEmptyWarned?: boolean;
  turretResupplySource?: string | null; // label of the source currently feeding this post
  drainingWorkers?: number; // engineers currently draining this trench
  fobSupply?: FobSupplyState;
}

export interface TrenchSegment {
  id: number;
  team: TeamId;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  length: number;
  normalX: number;
  normalY: number;
  progress: number; // 0..100 (0 = staked trace, 100 = finished trench)
  hp: number;
  maxHp: number;
  activeWorkers: number;
  underFirePaused: boolean;
  flood: number; // 0..1 rainwater/mud flooding of this segment
  floodWarned: boolean; // player already notified about this flooding episode
  drainingWorkers: number; // engineers currently draining this segment
  connectedBuildingIds: number[];
  networkId: number; // connected-component id: segments that touch form one system (ramais included)
  connectedTrenchIds: number[]; // segments physically joined to this one
}

/** Barbed-wire belt, drawn like a trench or laid in front of one. Finished
 *  wire entangles hostile infantry (slow + exposed); engineers build it and
 *  engineers cut it. Artillery and tracked vehicles tear it up. */
export interface WireSegment {
  id: number;
  team: TeamId;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  length: number;
  normalX: number;
  normalY: number;
  progress: number; // 0..100 (0 = staked trace, 100 = finished belt)
  hp: number;
  maxHp: number;
  activeWorkers: number;
  underFirePaused: boolean;
  trenchId: number | null; // trench this belt guards (laid in front of it)
}

export interface UrbanBuilding {
  id: number;
  kind: UrbanBuildingKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  wallColor: string;
  roofColor: string;
  hp: number;
  maxHp: number;
  damageState: DamageState;
  garrisonSquadIds: number[];
  ownerTeam: TeamId | 'neutral';
}

export interface FarmSite {
  id: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ownerTeam: TeamId | 'neutral';
  harvester: {
    x: number;
    y: number;
    angle: number;
    progress: number;
    storedFood: number;
    phase: number;
  };
  truck: {
    x: number;
    y: number;
    angle: number;
    state: 'at_farm' | 'to_base' | 'unloading' | 'to_farm' | 'destroyed';
    cargo: number;
    maxCargo: number;
    hp: number;
    maxHp: number;
    respawnTimer: number;
    // Rodada 2: road route + ambush hold, same rules as the FOB convoy.
    route: Array<{ x: number; y: number }>;
    routeIdx: number;
    held: boolean;
    blockX: number | null;
    blockY: number | null;
    escortPower: number;
    interdictPower: number;
    underAttackTimer: number;
    lastHp: number;
    attackWarnCooldown: number;
    heldWarned: boolean;
  };
}

export interface AircraftSortie {
  id: number;
  team: TeamId;
  faction: FactionId;
  spec: AircraftSpec;
  x: number;
  y: number;
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  endX: number;
  endY: number;
  angle: number;
  hp: number;
  maxHp: number;
  payloadDelivered: boolean;
  progress: number; // 0..1
  alive: boolean;
}

export interface CapturePoint {
  id: 'A' | 'B' | 'C';
  name: string;
  x: number;
  y: number;
  radius: number;
  owner: TeamId | 'neutral';
  capturingTeam: TeamId | null;
  progress: number; // -100 (enemy) .. 0 .. +100 (player)
}

export interface Projectile {
  id: number;
  team: TeamId;
  x: number;
  y: number;
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  vx: number;
  vy: number;
  speed: number;
  damage: number;
  antiArmor: number;
  splashRadius: number;
  kind: 'bullet' | 'tracer_mg' | 'sniper' | 'rocket' | 'shell' | 'mortar' | 'aa_missile' | 'fpv';
  life: number;
  maxLife: number;
  isAntiAir: boolean;
  targetAircraftId?: number;
  targetDroneId?: number;
  // Shooter attribution for battle history (kills/damage credit).
  sourceSoldierId?: number;
  sourceSquadId?: number;
  sourceVehicleId?: number;
  sourceBuildingId?: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  endSize: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  kind: 'dust' | 'smoke' | 'spark' | 'explosion' | 'heal' | 'ring' | 'splash' | 'mud' | 'debris';
  seed?: number; // stable per-particle variation for the renderer
}

export interface SmokeCloud {
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
}

export interface Crater {
  x: number;
  y: number;
  radius: number;
  rotation: number;
  depth: number; // 0..1: shallow scrape .. deep shell hole (cover + mud)
  mud: number; // 0..1 water/mud pooled in the bowl (rain fills, engineers drain nearby)
}

export interface Civilian {
  id: number;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  workX: number;
  workY: number;
  homeX: number;
  homeY: number;
  activity: 'patrolling' | 'working' | 'fleeing';
  workTimer: number;
  animPhase: number;
  shirtColor: string;
  speed: number;
  panic: boolean;
  /** Item 6: daily-life role shown in the routine (market, farm, school...). */
  role?: 'morador' | 'feirante' | 'agricultor' | 'estudante' | 'entregador';
}

/** Item 6: named tactical ground (hill, narrow bridge, woods, crossroads).
 *  Terrain knowledge, not a capture point: it shapes routes, elevation and
 *  cover so frontal assault, flank, ambush and logistics cuts all differ. */
export interface TacticalZone {
  id: string;
  name: string;
  kind: 'colina' | 'ponte_estreita' | 'mata' | 'encruzilhada' | 'rua_estreita';
  x: number;
  y: number;
  radius: number;
  note: string;
}

/** Item 6 ambient life: civilian traffic on the road graph. */
export interface AmbientCar {
  id: number;
  x: number; y: number; angle: number;
  route: Array<{ x: number; y: number }>;
  routeIdx: number;
  speed: number;
  color: string;
  kind: 'carro' | 'pickup' | 'moto';
  panicTimer: number;
  waitTimer: number;
  phase: number;
}

export interface AmbientBird {
  id: number;
  x: number; y: number;
  cx: number; cy: number;
  orbitR: number; orbitSpeed: number; phase: number;
  scatter: number; // 0 calm .. 1 flushed by gunfire
  vx: number; vy: number;
}

export interface AmbientAnimal {
  id: number;
  kind: 'gado' | 'cavalo' | 'cachorro';
  x: number; y: number; angle: number;
  homeX: number; homeY: number;
  targetX: number; targetY: number;
  grazeTimer: number;
  phase: number;
  color: string;
}

export interface FpvDrone {
  id: number;
  team: TeamId;
  faction: FactionId | 'rebel';
  x: number;
  y: number;
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  targetKind: 'vehicle' | 'squad' | 'garrison' | 'building' | 'truck' | 'fob_truck';
  targetId: number;
  vx: number;
  vy: number;
  speed: number;
  hp: number;
  maxHp: number;
  damage: number;
  antiArmor: number;
  splashRadius: number;
  spread: number;
  color: string;
  accentColor: string;
  unstable: boolean;
  lostLock: boolean;
  terminal: boolean;
  life: number;
  maxLife: number;
  sourceSoldierId?: number; // operator, for kill/damage credit
  sourceSquadId?: number;
}

export interface PropItem {
  id: number;
  kind: 'tree' | 'palm' | 'bush' | 'rock' | 'lamp' | 'car' | 'car_wreck' | 'barricade' | 'crates' | 'fence';
  x: number;
  y: number;
  rotation: number;
  scale: number;
  color: string;
}

export interface EconomyState {
  supply: number;
  food: number;
  fuel: number;
  maxSupply: number;
  supplyIncomePerMin: number;
  foodIncomePerMin: number;
  foodUpkeepPerMin: number;
  fuelIncomePerMin: number;
  nationDropCooldown: number;
  nationDropsUsed: number;
  nationDropMax: number;
}

export interface PlacementState {
  kind: BuildingKind;
  x: number;
  y: number;
  valid: boolean;
  reason: string | null;
  /** Safety margin (world units) required around the footprint. The ghost
   *  draws it dashed so the formerly invisible blocking ring is visible. */
  clearance: number;
  /** Physical obstacle blocking the spot (building / urban footprint / river),
   *  highlighted by the ghost with its label. Null when not obstacle-blocked. */
  obstacle: { label: string; x: number; y: number; width: number; height: number } | null;
  /** Linear obstacle blocking the spot (road / trench), clipped near the
   *  cursor and highlighted by the ghost. Null when not segment-blocked. */
  obstacleSegment: {
    label: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    width: number;
  } | null;
}

export interface TrenchDrawPreview {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cost: number;
  valid: boolean;
  reason: string | null;
  snappedBuildingIds: number[];
  kind: 'trench' | 'wire';
  connectsToNetwork: boolean; // an endpoint snapped onto an existing friendly trench (ramal/junção)
  networkSize: number; // segments in the system this trace would join (0 = new isolated line)
}

export interface GameConfig {
  playerFaction: FactionId;
  enemyFaction: FactionId;
  difficulty: Difficulty;
  philosophy: PhilosophyId;
  mode: GameMode;
  weather: WeatherType;
  playerSide: 'west' | 'east';
}

export interface BattleStats {
  playerSoldiersLost: number;
  enemySoldiersLost: number;
  rebelSoldiersLost: number;
  playerVehiclesLost: number;
  enemyVehiclesLost: number;
  convoysIntercepted: number;
  foodHarvested: number;
  buildingsBuilt: number;
  aircraftShotDown: number;
  fpvDronesLaunched: number;
  fpvDronesShotDown: number;
  prisonersCaptured: number;
}

export interface HUDNotification {
  id: number;
  text: string;
  tone: 'info' | 'warn' | 'danger' | 'success';
  time: number;
}
