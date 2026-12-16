/**
 * ESCALA SEMIRREALISTA FUNCIONAL (régua aprovada por David, 15/12/2026)
 * ---------------------------------------------------------------------
 * Módulo base: 1 unidade de mundo = 1 metro. É a régua das distâncias de
 * gameplay (mundo 6720x3780 m (rodada P), alcance, visão, captura, cidade 800 m).
 *
 * Escala VISUAL é separada da BALÍSTICA: alcance de tiro, visão e cobertura
 * vivem nas specs (factions.ts/engine.ts) e NÃO derivam do desenho. O
 * desenho usa compressão por categoria para leitura em câmera alta:
 *
 *  - Soldado: referência 1,80 m, silhueta levemente mais larga. É o mais
 *    exagerado (precisa ler função/médico/ferido no zoom tático).
 *  - Veículo: levemente reduzido vs. realismo estrito, hierarquia clara
 *    entre si (MBT > artilharia > Centauro > APC > technical) e largura
 *    sempre menor que a via pavimentada, para não bloquear rua/abertura.
 *  - Edifício: footprint de quarteirão brasileiro, altura comprimida
 *    (fachada sul/east) para não esconder tropa atrás nem virar planta.
 *  - Árvore: copa menor que a largura de uma casa.
 *  - Estrada: avenida < quarteirão, rua local = 2 faixas, terra = 1 veículo.
 *
 * Todo tamanho visual novo deve derivar daqui, não de número solto.
 */

export const WORLD_UNIT_METERS = 1;

/** Rodada P: edifício urbano x1,5 de footprint para interior legível ao
 *  guarnecer (cômodos/móvel/janela com soldado dentro). Casa 66x52 ->
 *  99x78, apartamento 86x64 -> 129x96, mercado central 118x76 -> 177x114. */
export const BUILDING_FOOTPRINT_SCALE = 1.5;
export const SOLDIER_HEIGHT_M = 1.8;

/** Altura visual do soldado em unidades de mundo (sprite base ~29,7). */
export const SOLDIER_VISUAL_HEIGHT = 46; // prévia semirrealista 16/12: soldado grande e legível
export const SOLDIER_SPRITE_BASE_HEIGHT = 29.7;
export const SOLDIER_DRAW_SCALE = SOLDIER_VISUAL_HEIGHT / SOLDIER_SPRITE_BASE_HEIGHT;
/** Silhueta levemente mais larga que o real, para leitura. */
export const SOLDIER_WIDTH_FACTOR = 1.08;

/** Compressão visual de veículo: px de mundo por metro real. */
export const VEHICLE_PX_PER_METER = 9.9;
export const VEHICLE_WIDTH_PX_PER_METER = 11.8;

export interface VehicleRealDims {
  /** Comprimento real aproximado (m), com canhão quando aplicável. */
  lengthM: number;
  widthM: number;
  turretXFrac: number;
}

export const VEHICLE_REAL_DIMS: Record<string, VehicleRealDims> = {
  pickup: { lengthM: 5.4, widthM: 2.0, turretXFrac: -0.17 },
  recon: { lengthM: 6.0, widthM: 2.5, turretXFrac: 0.05 },
  apc6: { lengthM: 7.0, widthM: 2.8, turretXFrac: 0.1 }, // Guarani 6x6
  apc8: { lengthM: 7.9, widthM: 2.9, turretXFrac: 0.12 }, // Stryker/BTR/ZBL
  centauro: { lengthM: 8.6, widthM: 3.1, turretXFrac: 0.05 },
  ifv: { lengthM: 7.3, widthM: 3.2, turretXFrac: 0.07 }, // Bradley/BMP/ZBD
  artillery: { lengthM: 9.2, widthM: 3.3, turretXFrac: -0.04 },
  mbt: { lengthM: 8.9, widthM: 3.7, turretXFrac: 0.03 }, // Leopard/Abrams/T-90/ZTZ
};

export function vehicleVisualDims(cls: string): { len: number; wid: number; turretX: number } {
  const real = VEHICLE_REAL_DIMS[cls] ?? VEHICLE_REAL_DIMS.mbt;
  const len = Math.round(real.lengthM * VEHICLE_PX_PER_METER);
  const wid = Math.round(real.widthM * VEHICLE_WIDTH_PX_PER_METER);
  return { len, wid, turretX: Math.round(len * real.turretXFrac) };
}

/** Fachada comprimida por tipo (unidades de mundo), sem esconder tropa. */
export const BUILDING_FACADE: Record<string, { facadeH: number; eastW: number }> = {
  // Fachada sul ~0,8x a altura visual do soldado (38,5): porta/janela leem
  // em escala humana sem o prédio esconder a tropa atrás (print 15/12 22:38:
  // fachada de 20 fazia a porta mais baixa que o soldado).
  casa: { facadeH: 40, eastW: 22 },
  apartamento: { facadeH: 56, eastW: 27 },
  mercado: { facadeH: 46, eastW: 23 },
  escola: { facadeH: 46, eastW: 23 },
  posto_saude: { facadeH: 46, eastW: 23 },
  igreja: { facadeH: 52, eastW: 25 },
};
export const BUILDING_FACADE_DEFAULT = { facadeH: 43, eastW: 22 };

/** Copa máxima menor que casa (66 de largura). */
export const TREE_SPRITE_SIZE = 128;
export const TREE_DRAW_FACTOR = 0.82; // mangueira da prévia: copa com volume, sem passar da casa

/** Larguras de via (m de mundo): avenida < quarteirão, terra = 1 veículo. */
export const ROAD_WIDTH = {
  // Print 15/12 22:38: avenida diagonal dominava a tela. Via = 2 faixas +
  // calçada desenhada fora do leito; MBT (38 de largura) ainda cabe folgado.
  avenue: 46,
  centralAvenue: 50,
  crossAvenue: 46,
  localStreet: 38,
  dirt: 32,
} as const;

/** Aeronave de call-in: mesma compressão do veículo (hierarquia clara,
 *  sem realismo estrito — KC-390 real tem 35 m e dominaria a tela).
 *  len/span são o footprint procedural; a folha isométrica desenha com
 *  largura = (len + span) * AIRCRAFT_SPRITE_WIDTH_FACTOR (diagonal do
 *  footprint projetada, como vehicleWidthFactor). */
export const AIRCRAFT_VISUAL_DIMS: Record<string, { len: number; span: number }> = {
  heli: { len: 76, span: 34 },
  prop: { len: 66, span: 76 }, // Super Tucano
  delta: { len: 76, span: 54 }, // Gripen
  transport: { len: 112, span: 120 }, // KC-390
  radar: { len: 98, span: 106 }, // E-99
  strike: { len: 82, span: 80 },
};
export const AIRCRAFT_SPRITE_WIDTH_FACTOR = 0.62;

export function aircraftVisualDims(cls: string): { len: number; span: number } {
  return AIRCRAFT_VISUAL_DIMS[cls] ?? AIRCRAFT_VISUAL_DIMS.strike;
}

/** Drone FPV: quadricóptero real tem ~0,4 m; desenhado bem maior que o
 *  real para ler no zoom tático (procedural tinha ~22 de envergadura,
 *  a folha entra com 34 — perto da altura visual do soldado, 38,5). */
export const DRONE_SPRITE_WIDTH = 34;

/** Trincheira: vala de ~1,2 m reais, desenhada para soldado até o peito. */
export const TRENCH_DEPTH_M = 1.2;
export const TRENCH_SINK_FRAC = 0.62; // fração do corpo abaixo do parapeito
