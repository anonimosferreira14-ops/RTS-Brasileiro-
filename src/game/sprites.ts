/**
 * PIPELINE DE SPRITES (Google Flow / Nano Banana) — Fronteira Verde-Oliva
 * ---------------------------------------------------------------------
 * Folhas geradas fora do jogo entram por arquivo, sem asset inventado:
 * se a folha não existir, falhar ao carregar ou vier vazia, o renderer
 * cai automaticamente no desenho procedural atual.
 *
 * CONVENÇÃO DE NOMES (public/sprites/<nacao>/...)
 *   nacao: brasil | eua | russia | china | rebeldes
 *   direcao: leste | sudeste | sul | sudoeste | oeste | noroeste |
 *            norte | nordeste   (sudeste é a direção-mãe: gere ela 1º)
 *
 *   Infantaria em folhas de grupo (grade horizontal, ordem fixa):
 *     infantaria-a_<direcao>.png  5 células: fuzileiro, mg, sniper,
 *                                 medico, engenheiro
 *     infantaria-b_<direcao>.png  4 células: rocket, granadeiro,
 *                                 morteiro, manpads
 *     infantaria-c_<direcao>.png  3 células: comandante, fpv, suprimento
 *     rebeldes/infantaria-a_<direcao>.png  5 células: rebelde_ak,
 *                                 rebelde_rpg, rebelde_aa, milicia, fpv
 *   Veículos em folha de grupo (ordem fixa por nação, ver
 *   VEHICLE_SHEET_ORDER):  veiculos_<direcao>.png  4 células
 *     (rebeldes: 1 célula, a technical)
 *   Drones em folha comum (sem nação): aereo/drones_<direcao>.png
 *     5 células: fpv, reconhecimento, hermes, suprimento, fpv_rebelde
 *     (hoje só fpv/fpv_rebelde têm unidade; o resto fica guardado)
 *   Aviões em folha de grupo por nação: avioes_<direcao>.png, ordem
 *     em aircraftSheetOrder (hoje só Brasil: super_tucano, gripen,
 *     kc390, e99; nação sem folha/ordem = procedural)
 *   Arquivo avulso por tipo (opcional, tem prioridade sobre a folha):
 *     <papel-ou-id-do-veiculo>_<direcao>.png   grade 1x1
 *     ex.: brasil/sniper_sudeste.png, brasil/guarani_sudeste.png
 *
 * FUNDO: PNG transparente é o ideal; chroma magenta sólido #FF00FF é o
 * recomendado quando o gerador não entrega alfa. Chroma verde (legado,
 * ex.: primeira folha brasileira) também é removido, mas verde briga
 * com uniforme/ghillie — prefira magenta ou transparente nas próximas.
 * A remoção é em runtime, uma vez por folha, com feather + despill.
 *
 * RECORTE/ÂNCORA: cada célula da grade é aparada pelo bounding box do
 * alfa. Soldado ancora nos pés (centro-x, base do bbox); veículo ancora
 * no centro do bbox com âncora vertical configurável (o centro do plano
 * de solo fica acima da base das rodas/esteiras na vista 3/4).
 * A escala final deriva de scale.ts (SOLDIER_VISUAL_HEIGHT /
 * vehicleVisualDims), não do tamanho do PNG.
 *
 * CADEIA DE FALLBACK por direção: exata -> espelhada (leste<->oeste,
 * sudeste<->sudoeste, nordeste<->noroeste, flip horizontal) -> sudeste
 * -> sul -> desenho procedural. Ou seja: com só a folha sudeste o jogo
 * já usa sprite em todas as direções; gerando leste/sudeste/sul/
 * nordeste/norte (5), o espelho cobre as 8.
 *
 * Prompts prontos e lista de arquivos: docs/SPRITES_GOOGLE_FLOW.md
 */

import type { FactionId, SoldierRole } from './types';
import { EMBEDDED_SHEETS_A } from './spriteData';
import { EMBEDDED_SHEETS_B } from './spriteDataB';

const EMBEDDED_SHEETS: Record<string, string> = { ...EMBEDDED_SHEETS_A, ...EMBEDDED_SHEETS_B };

export type SpriteDirection =
  | 'leste'
  | 'sudeste'
  | 'sul'
  | 'sudoeste'
  | 'oeste'
  | 'noroeste'
  | 'norte'
  | 'nordeste';

/** Índice 0..7 a partir do ângulo de tela (0 = leste, sentido horário,
 *  porque y cresce para o sul no mundo do jogo). */
const DIRECTIONS: SpriteDirection[] = [
  'leste',
  'sudeste',
  'sul',
  'sudoeste',
  'oeste',
  'noroeste',
  'norte',
  'nordeste',
];

const MIRROR: Partial<Record<SpriteDirection, SpriteDirection>> = {
  leste: 'oeste',
  oeste: 'leste',
  sudeste: 'sudoeste',
  sudoeste: 'sudeste',
  nordeste: 'noroeste',
  noroeste: 'nordeste',
};

export function directionFromAngle(angle: number): SpriteDirection {
  const step = Math.PI / 4;
  const idx = ((Math.round(angle / step) % 8) + 8) % 8;
  return DIRECTIONS[idx];
}

export interface SpriteFrame {
  canvas: HTMLCanvasElement;
  /** Tamanho do recorte aparado, em px da folha. */
  w: number;
  h: number;
  /** Altura da célula da folha (referência p/ quadro de animação
   *  mais baixo que o de pé: agachar/render não esticam). */
  refH: number;
  /** Âncora dentro do recorte (px): pés do soldado / centro do veículo. */
  anchorX: number;
  anchorY: number;
  flip: boolean;
}

interface SheetLayout {
  /** Nome do arquivo sem direção/extensão, ex.: 'infantaria-a'. */
  sheet: string;
  cols: number;
  rows: number;
  /** Tipos na ordem das células (esquerda->direita, cima->baixo). */
  types: string[];
  /** feet = pés do soldado; center = plano de solo do veículo;
   *  air = centro do bbox (drone/avião voando). */
  anchor: 'feet' | 'center' | 'air';
}

/** Grade configurável das folhas de grupo. Mudar a ordem aqui muda o
 *  recorte — a ordem é contrato com o documento de prompts. */
export const SPRITE_CONFIG = {
  /** Pasta pública das folhas (public/sprites/). */
  basePath: 'sprites/',
  /** Tolerância do chroma key (distância RGB normalizada 0..1):
   *  abaixo de keyInner vira transparente, acima de keyOuter fica. */
  // Banda apertada de propósito: uniforme verde-oliva fica a ~0,28 de
  // distância de um chroma verde típico e NÃO pode entrar no feather.
  chroma: { keyInner: 0.06, keyOuter: 0.2 },
  /** Âncora vertical do veículo como fração da altura do recorte
   *  (0 = topo, 1 = base das rodas). 0.78 ≈ centro do plano de solo. */
  vehicleAnchorYFrac: 0.78,
  /** Largura desenhada do veículo = (len + wid) * este fator
   *  (diagonal isométrica do footprint de scale.ts). */
  vehicleWidthFactor: 0.94,
  infantrySheets: [
    {
      sheet: 'infantaria-a',
      cols: 5,
      rows: 1,
      types: ['fuzileiro', 'mg', 'sniper', 'medico', 'engenheiro'],
      anchor: 'feet',
    },
    {
      sheet: 'infantaria-b',
      cols: 4,
      rows: 1,
      types: ['rocket', 'granadeiro', 'morteiro', 'manpads'],
      anchor: 'feet',
    },
    {
      sheet: 'infantaria-c',
      cols: 3,
      rows: 1,
      types: ['comandante', 'fpv', 'suprimento'],
      anchor: 'feet',
    },
  ] as SheetLayout[],
  rebelInfantrySheets: [
    {
      sheet: 'infantaria-a',
      cols: 5,
      rows: 1,
      types: ['rebelde_ak', 'rebelde_rpg', 'rebelde_aa', 'milicia', 'fpv'],
      anchor: 'feet',
    },
  ] as SheetLayout[],
  /** Ordem das células de veiculos_<direcao>.png por nação (ids de
   *  factions.ts). Rebelde: só a technical. */
  // Ordem real das folhas do lote Flow 16/12/2026 (5 células; tipos
  // sem spec no jogo — caminhão, BMP, Grad, moto, trator — ficam
  // guardados na folha até existirem como unidade).
  vehicleSheetOrder: {
    brasil: ['guarani', 'centauro2', 'leopard1a5', 'guaicurus', 'caminhao'],
    eua: ['stryker', 'bradley', 'abrams', 'humvee', 'caminhao'],
    russia: ['btr82', 'bmp', 't90', 'tigr', 'grad'],
    china: ['zbl08', 'zbd04', 'type99', 'dongfeng', 'hq17'], // plz05 segue procedural
    rebeldes: ['rebel_technical', 'rebel_aa_vehicle', 'caminhao', 'moto', 'trator'],
  } as Record<string, string[]>,
};

type NationFolder = FactionId | 'rebeldes' | 'predios' | 'aereo' | 'efeitos';

function nationFolder(faction: FactionId | 'rebel'): NationFolder {
  return faction === 'rebel' ? 'rebeldes' : faction;
}

// ---------------------------------------------------------------------------
// Carregamento + chroma key + recorte (uma vez por folha, cacheado)
// ---------------------------------------------------------------------------

type SheetState = 'loading' | 'ready' | 'failed';

interface SheetEntry {
  state: SheetState;
  frames: Array<SpriteFrame | null>; // por índice de célula
}

const sheetCache = new Map<string, SheetEntry>();

/** Item 1 (visual): a folha está embutida no bundle? Permite decidir de
 *  forma síncrona (ex.: bake do terreno da ponte) sem esperar o decode
 *  async da imagem. Não garante célula válida — quem desenha continua
 *  caindo no procedural se o frame vier null. */
export function hasEmbeddedSheet(nation: NationFolder, fileBase: string): boolean {
  return `${nation}/${fileBase}` in EMBEDDED_SHEETS;
}

function sheetUrl(nation: NationFolder, file: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base}${SPRITE_CONFIG.basePath}${nation}/${file}`;
}

/** Remove fundo chroma (magenta #FF00FF recomendado; verde legado) ou
 *  mantém o alfa se a folha já vier transparente. Retorna o canvas
 *  processado, ou null se a imagem for inválida/vazia. */
function processSheet(img: HTMLImageElement): HTMLCanvasElement | null {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  let data: ImageData;
  try {
    data = ctx.getImageData(0, 0, w, h);
  } catch {
    return null; // canvas contaminado etc.: fallback procedural
  }
  const px = data.data;

  // Cor do fundo = média dos 4 cantos (amostra 6x6 de cada).
  const corners: Array<[number, number]> = [
    [0, 0],
    [w - 6, 0],
    [0, h - 6],
    [w - 6, h - 6],
  ];
  let kr = 0;
  let kg = 0;
  let kb = 0;
  let ka = 0;
  let n = 0;
  for (const [cx, cy] of corners) {
    for (let y = Math.max(0, cy); y < Math.min(h, cy + 6); y++) {
      for (let x = Math.max(0, cx); x < Math.min(w, cx + 6); x++) {
        const i = (y * w + x) * 4;
        kr += px[i];
        kg += px[i + 1];
        kb += px[i + 2];
        ka += px[i + 3];
        n++;
      }
    }
  }
  if (!n) return null;
  kr /= n;
  kg /= n;
  kb /= n;
  ka /= n;
  if (ka < 16) return canvas; // já transparente: nada a remover

  const isMagenta = kr > 110 && kb > 110 && kg < Math.min(kr, kb) * 0.6;
  const isGreen = kg > 90 && kg > kr * 1.3 && kg > kb * 1.3;
  if (!isMagenta && !isGreen) {
    // Fundo opaco que não é chroma reconhecível: não arrisca apagar o
    // personagem; folha é descartada e o procedural assume.
    return null;
  }

  const { keyInner, keyOuter } = SPRITE_CONFIG.chroma;
  const span = Math.max(0.01, keyOuter - keyInner);
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    // Bolsão de fundo saturado (entre pernas, ghillie): mata pelo matiz,
    // mesmo longe da cor exata do canto. Uniforme não tem esse matiz.
    const saturatedBg = isMagenta
      ? r > 110 && b > 110 && g < Math.min(r, b) * 0.6
      : g > 110 && g > r * 1.55 && g > b * 1.55;
    if (saturatedBg) {
      px[i + 3] = 0;
      continue;
    }
    const dist =
      Math.sqrt((r - kr) * (r - kr) + (g - kg) * (g - kg) + (b - kb) * (b - kb)) /
      441.7;
    if (dist >= keyOuter) {
      // Despill leve fora da banda só em pixel bem saturado na cor do
      // fundo (franja); verde-oliva de uniforme/ghillie não é tocado.
      if (isGreen && g > Math.max(r, b) * 1.6) {
        px[i + 1] = Math.round(Math.max(r, b) + (g - Math.max(r, b)) * 0.55);
      }
      if (isMagenta && r > g * 1.35 && b > g * 1.35) {
        px[i] = Math.round(g + (r - g) * 0.82);
        px[i + 2] = Math.round(g + (b - g) * 0.82);
      }
      continue;
    }
    const t = Math.max(0, Math.min(1, (dist - keyInner) / span));
    const alpha = t * t * (3 - 2 * t); // smoothstep = feather
    px[i + 3] = Math.round(px[i + 3] * alpha);
    // Descontaminação: desfaz obs = fg*alpha + fundo*(1-alpha), que é o
    // que tira a franja colorida da borda (provado na folha BR real).
    if (alpha > 0.02) {
      const inv = 1 / Math.max(alpha, 0.08);
      px[i] = Math.max(0, Math.min(255, Math.round((r - kr * (1 - alpha)) * inv)));
      px[i + 1] = Math.max(0, Math.min(255, Math.round((g - kg * (1 - alpha)) * inv)));
      px[i + 2] = Math.max(0, Math.min(255, Math.round((b - kb * (1 - alpha)) * inv)));
    }
  }
  ctx.putImageData(data, 0, 0);
  return canvas;
}

/** Recorta uma célula da grade e apara pelo bbox do alfa. */
function extractFrame(
  sheet: HTMLCanvasElement,
  layout: SheetLayout,
  cellIndex: number
): SpriteFrame | null {
  const cellW = sheet.width / layout.cols;
  const cellH = sheet.height / layout.rows;
  const col = cellIndex % layout.cols;
  const row = Math.floor(cellIndex / layout.cols);
  const x0 = Math.floor(col * cellW);
  const y0 = Math.floor(row * cellH);
  const x1 = Math.floor((col + 1) * cellW);
  const y1 = Math.floor((row + 1) * cellH);
  const ctx = sheet.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  let data: ImageData;
  try {
    data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  } catch {
    return null;
  }
  const cw = x1 - x0;
  const ch = y1 - y0;
  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (data.data[(y * cw + x) * 4 + 3] > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null; // célula vazia: fallback
  const fw = maxX - minX + 1;
  const fh = maxY - minY + 1;
  // Célula quase toda preenchida = fundo não removido; descarta.
  if (fw > cw * 0.995 && fh > ch * 0.995) return null;
  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = fw;
  frameCanvas.height = fh;
  const fctx = frameCanvas.getContext('2d');
  if (!fctx) return null;
  fctx.drawImage(sheet, x0 + minX, y0 + minY, fw, fh, 0, 0, fw, fh);
  return {
    canvas: frameCanvas,
    w: fw,
    h: fh,
    refH: ch,
    anchorX: fw / 2,
    anchorY:
      layout.anchor === 'feet'
        ? fh
        : layout.anchor === 'air'
          ? fh / 2
          : fh * SPRITE_CONFIG.vehicleAnchorYFrac,
    flip: false,
  };
}

function loadSheet(
  nation: NationFolder,
  layout: SheetLayout,
  dir: SpriteDirection
): SheetEntry {
  const file = `${layout.sheet}_${dir}.png`;
  const key = `${nation}/${file}|${layout.cols}x${layout.rows}`;
  let entry = sheetCache.get(key);
  if (entry) return entry;
  entry = { state: 'loading', frames: [] };
  sheetCache.set(key, entry);
  const img = new Image();
  img.onload = () => {
    const processed = processSheet(img);
    if (!processed) {
      entry!.state = 'failed';
      return;
    }
    entry!.frames = layout.types.map((_, i) =>
      extractFrame(processed, layout, i)
    );
    entry!.state = entry!.frames.some(Boolean) ? 'ready' : 'failed';
  };
  img.onerror = () => {
    // Arquivo ainda não subiu ao repo? Cai na cópia embutida (spriteData),
    // se houver; senão 404 = folha não gerada e o procedural assume.
    const embedded = EMBEDDED_SHEETS[`${nation}/${file.replace(/\.png$/, '')}`];
    if (embedded && img.src !== embedded) {
      img.src = embedded;
      return;
    }
    entry!.state = 'failed';
  };
  img.src = sheetUrl(nation, file);
  return entry;
}

// ---------------------------------------------------------------------------
// Resolução com cadeia de fallback (sequencial: só pede a próxima folha
// quando a anterior falhou, para não disparar 404s à toa)
// ---------------------------------------------------------------------------

interface Candidate {
  layout: SheetLayout;
  cellIndex: number;
  dir: SpriteDirection;
  flip: boolean;
}

function resolveFrame(
  nation: NationFolder,
  candidates: Candidate[]
): SpriteFrame | null {
  for (const cand of candidates) {
    const entry = loadSheet(nation, cand.layout, cand.dir);
    if (entry.state === 'loading') return null; // espera; procedural cobre
    if (entry.state === 'failed') continue;
    const frame = entry.frames[cand.cellIndex];
    if (!frame) continue;
    return cand.flip ? { ...frame, flip: true } : frame;
  }
  return null;
}

function candidatesFor(
  type: string,
  groupSheets: SheetLayout[],
  dir: SpriteDirection,
  anchor: 'feet' | 'center' | 'air'
): Candidate[] {
  const single: SheetLayout = {
    sheet: type,
    cols: 1,
    rows: 1,
    types: [type],
    anchor,
  };
  const group = groupSheets.find((s) => s.types.includes(type));
  const groupCand = (d: SpriteDirection, flip: boolean): Candidate | null =>
    group
      ? { layout: group, cellIndex: group.types.indexOf(type), dir: d, flip }
      : null;

  const out: Candidate[] = [{ layout: single, cellIndex: 0, dir, flip: false }];
  const g = groupCand(dir, false);
  if (g) out.push(g);
  const mirror = MIRROR[dir];
  if (mirror) {
    out.push({ layout: single, cellIndex: 0, dir: mirror, flip: true });
    const gm = groupCand(mirror, true);
    if (gm) out.push(gm);
  }
  for (const fallbackDir of ['sudeste', 'sul'] as SpriteDirection[]) {
    if (fallbackDir === dir || fallbackDir === mirror) continue;
    out.push({ layout: single, cellIndex: 0, dir: fallbackDir, flip: false });
    const gf = groupCand(fallbackDir, false);
    if (gf) out.push(gf);
  }
  return out;
}

/** Frame do soldado (papel + nação + direção do ângulo), ou null para
 *  o renderer usar o desenho procedural. */
export function getSoldierSprite(
  faction: FactionId | 'rebel',
  role: SoldierRole,
  angle: number
): SpriteFrame | null {
  const nation = nationFolder(faction);
  const sheets =
    nation === 'rebeldes'
      ? SPRITE_CONFIG.rebelInfantrySheets
      : SPRITE_CONFIG.infantrySheets;
  return resolveFrame(
    nation,
    candidatesFor(role, sheets, directionFromAngle(angle), 'feet')
  );
}

/** Frame do veículo (id da spec + nação + direção do casco), ou null. */
export function getVehicleSprite(
  faction: FactionId | 'rebel',
  specId: string,
  angle: number
): SpriteFrame | null {
  const nation = nationFolder(faction);
  const order = SPRITE_CONFIG.vehicleSheetOrder[nation] ?? [];
  const group: SheetLayout = {
    sheet: 'veiculos',
    cols: Math.max(1, order.length),
    rows: 1,
    types: order,
    anchor: 'center',
  };
  return resolveFrame(
    nation,
    candidatesFor(specId, [group], directionFromAngle(angle), 'center')
  );
}

/** Candidatos p/ quem voa: call-in cruza o mapa leste<->oeste e a
 *  folha gerada é sudoeste (nariz p/ sudoeste). Sem isto, rumo leste
 *  nunca acharia a folha (fallback sudeste/sul) e o sprite não
 *  apareceria. A diagonal de reserva entra espelhada conforme o
 *  hemisfério do rumo, p/ o nariz apontar p/ o lado do voo. */
function candidatesForAir(
  type: string,
  group: SheetLayout,
  dir: SpriteDirection
): Candidate[] {
  const single: SheetLayout = {
    sheet: type,
    cols: 1,
    rows: 1,
    types: [type],
    anchor: 'air',
  };
  const cellIndex = group.types.indexOf(type);
  const eastHalf = dir === 'leste' || dir === 'sudeste' || dir === 'nordeste' || dir === 'sul';
  const seq: Array<[SpriteDirection, boolean]> = [[dir, false]];
  const mirror = MIRROR[dir];
  if (mirror) seq.push([mirror, true]);
  if (eastHalf) seq.push(['sudeste', false], ['sudoeste', true]);
  else seq.push(['sudoeste', false], ['sudeste', true]);
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const [d, flip] of seq) {
    const key = `${d}|${flip}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ layout: single, cellIndex: 0, dir: d, flip });
    if (cellIndex >= 0) out.push({ layout: group, cellIndex, dir: d, flip });
  }
  return out;
}

/** Quadro de animação do fuzileiro brasileiro (folhas anim-* do lote
 *  Flow: andar/atirar/agachar 4 quadros, render 5). Só sudeste foi
 *  gerado; sudoeste sai espelhado. Direção norte não usa animação
 *  (quem chama decide) para não mostrar frente andando de costas. */
export function getAnimSprite(
  anim: 'andar' | 'atirar' | 'agachar' | 'render' | 'cavar' | 'morrer' | 'cobertura' | 'rastejar' | 'granada' | 'pular',
  frameIndex: number,
  angle: number,
  faction: FactionId | 'rebel' = 'brasil'
): SpriteFrame | null {
  const frames = anim === 'render' || anim === 'morrer' || anim === 'granada' || anim === 'pular' ? 5 : 4;
  const layout: SheetLayout = {
    sheet: `anim-${anim}`,
    cols: frames,
    rows: 1,
    types: Array.from({ length: frames }, (_, i) => `f${i}`),
    anchor: 'feet',
  };
  const idx = Math.max(0, Math.min(frames - 1, frameIndex));
  const dir = directionFromAngle(angle);
  const candidates: Candidate[] = [
    { layout, cellIndex: idx, dir, flip: false },
  ];
  const mirror = MIRROR[dir];
  if (mirror) candidates.push({ layout, cellIndex: idx, dir: mirror, flip: true });
  if (dir !== 'sudeste' && mirror !== 'sudeste') {
    candidates.push({ layout, cellIndex: idx, dir: 'sudeste', flip: false });
  }
  return resolveFrame(faction === 'rebel' ? 'rebeldes' : faction, candidates);
}

/** Prédio isométrico do lote Flow (quartel por nação em
 *  <nacao>/quartel_sudeste.png; civis em predios/<kind>_sudeste.png).
 *  Âncora nos pés = canto sul do losango isométrico. */
export function getBuildingSprite(
  folder: FactionId | 'rebel' | 'predios',
  sheet: string
): SpriteFrame | null {
  const nation: NationFolder = folder === 'rebel' ? 'rebeldes' : folder;
  const layout: SheetLayout = {
    sheet,
    cols: 1,
    rows: 1,
    types: [sheet],
    anchor: 'feet',
  };
  return resolveFrame(nation, [
    { layout, cellIndex: 0, dir: 'sudeste', flip: false },
  ]);
}

/** Desenha o frame com a âncora em (x, y) e altura/largura alvo de
 *  mundo (a outra dimensão segue o aspecto do recorte). */
export function drawSpriteFrame(
  ctx: CanvasRenderingContext2D,
  frame: SpriteFrame,
  x: number,
  y: number,
  target: { height?: number; width?: number }
): { w: number; h: number } {
  const scale =
    target.height !== undefined
      ? target.height / frame.h
      : (target.width ?? frame.w) / frame.w;
  const w = frame.w * scale;
  const h = frame.h * scale;
  ctx.save();
  ctx.translate(x, y);
  if (frame.flip) ctx.scale(-1, 1);
  ctx.drawImage(frame.canvas, -frame.anchorX * scale, -frame.anchorY * scale, w, h);
  ctx.restore();
  return { w, h };
}

// ---------------------------------------------------------------------------
// Lote 2 Flow 16/12: drones, aviões/helicópteros por nação, dano do
// Guarani, dano da casa, explosão e caído/médico. Folhas sudoeste
// (frente p/ esquerda-baixo); espelho cobre sudeste, demais direções
// reaproveitam a folha (aeronave gira no céu, sprite é vista 3/4).
// ---------------------------------------------------------------------------

function sheetFrame(
  nation: NationFolder,
  sheet: string,
  types: string[],
  type: string,
  angle: number,
  anchor: 'feet' | 'center' | 'air'
): SpriteFrame | null {
  const layout: SheetLayout = { sheet, cols: types.length, rows: 1, types, anchor };
  const dir = directionFromAngle(angle);
  return resolveFrame(
    nation,
    anchor === 'air' ? candidatesForAir(type, layout, dir) : candidatesFor(type, [layout], dir, anchor)
  );
}

/** FPV em voo: rebelde usa o improvisado, demais nações o tático.
 *  Recon/Hermes/suprimento da folha ficam guardados sem unidade. */
export function getDroneSprite(
  faction: FactionId | 'rebel',
  angle: number
): SpriteFrame | null {
  return sheetFrame(
    'aereo', 'drones',
    ['fpv', 'reconhecimento', 'hermes', 'suprimento', 'fpv_rebelde'],
    faction === 'rebel' ? 'fpv_rebelde' : 'fpv', angle, 'air'
  );
}

const AIRCRAFT_SHEETS: Record<string, { nation: NationFolder; sheet: string; types: string[]; type: string }> = {
  super_tucano: { nation: 'brasil', sheet: 'avioes', types: ['super_tucano', 'gripen', 'kc390', 'e99'], type: 'super_tucano' },
  gripen: { nation: 'brasil', sheet: 'avioes', types: ['super_tucano', 'gripen', 'kc390', 'e99'], type: 'gripen' },
  kc390: { nation: 'brasil', sheet: 'avioes', types: ['super_tucano', 'gripen', 'kc390', 'e99'], type: 'kc390' },
  e99: { nation: 'brasil', sheet: 'avioes', types: ['super_tucano', 'gripen', 'kc390', 'e99'], type: 'e99' },
  a10: { nation: 'eua', sheet: 'avioes', types: ['a10', 'f35', 'apache', 'reaper'], type: 'a10' },
  apache: { nation: 'eua', sheet: 'avioes', types: ['a10', 'f35', 'apache', 'reaper'], type: 'apache' },
  su25: { nation: 'russia', sheet: 'avioes', types: ['su25', 'su57', 'mi8', 'ka52', 'lancet'], type: 'su25' },
  ka52: { nation: 'russia', sheet: 'avioes', types: ['su25', 'su57', 'mi8', 'ka52', 'lancet'], type: 'ka52' },
  z10: { nation: 'china', sheet: 'avioes', types: ['j10', 'j20', 'z10', 'z20', 'wingloong'], type: 'z10' },
  // J-16 (spec) sem folha própria: J-10 como visual provisório do strike.
  j16: { nation: 'china', sheet: 'avioes', types: ['j10', 'j20', 'z10', 'z20', 'wingloong'], type: 'j10' },
};

/** Aeronave da spec (avião/heli), ou null p/ procedural (C-17, Il-76,
 *  Y-20, AWACS/A-50/KJ-500 e heli BR ainda sem spec/folha ligada). */
export function getAircraftSheetSprite(
  faction: FactionId,
  specId: string,
  angle: number
): SpriteFrame | null {
  const m = AIRCRAFT_SHEETS[specId];
  if (!m || m.nation !== faction) return null;
  return sheetFrame(m.nation, m.sheet, m.types, m.type, angle, 'air');
}

/** Estado de dano do Guarani (único veículo com folha de dano):
 *  fumaca <62% HP, fogo <35%, destruido p/ wreck. */
export function getGuaraniDamageSprite(
  state: 'fumaca' | 'fogo' | 'destruido',
  angle: number
): SpriteFrame | null {
  return sheetFrame(
    'brasil', 'guarani-dano',
    ['intacto', 'fumaca', 'fogo', 'destruido'], state, angle, 'center'
  );
}

/** Casa urbana por estado: danificado, fogo (HP baixo) e ruina. */
export function getHouseDamageSprite(
  state: 'danificado' | 'fogo' | 'ruina'
): SpriteFrame | null {
  return sheetFrame(
    'predios', 'casa-dano',
    ['inteiro', 'danificado', 'fogo', 'ruina'], state, Math.PI / 4, 'feet'
  );
}

/** Explosão 4 quadros (clarão, bola de fogo, fumaça, cratera). */
export function getExplosionSprite(frameIndex: number): SpriteFrame | null {
  const idx = Math.max(0, Math.min(3, frameIndex));
  const layout: SheetLayout = {
    sheet: 'explosao', cols: 4, rows: 1,
    types: ['f0', 'f1', 'f2', 'f3'], anchor: 'center',
  };
  return resolveFrame('efeitos', [
    { layout, cellIndex: idx, dir: 'sudeste', flip: false },
  ]);
}

/** Caído/médico brasileiro: caido, ferido, tratando, arrastando. */
export function getMedicSprite(
  state: 'caido' | 'ferido' | 'tratando' | 'arrastando',
  angle: number
): SpriteFrame | null {
  return sheetFrame(
    'brasil', 'anim-medico',
    ['caido', 'ferido', 'tratando', 'arrastando'], state, angle, 'feet'
  );
}


const LAUNCHER_SHEETS: Record<string, { nation: NationFolder; types: string[]; type: string }> = {
  astros: { nation: 'brasil', types: ['astros', 'astros_erguido', 'gepard', 'gepard_erguido'], type: 'astros' },
  gepard: { nation: 'brasil', types: ['astros', 'astros_erguido', 'gepard', 'gepard_erguido'], type: 'gepard' },
  himars: { nation: 'eua', types: ['himars', 'himars_erguido', 'avenger', 'avenger_erguido'], type: 'himars' },
  avenger: { nation: 'eua', types: ['himars', 'himars_erguido', 'avenger', 'avenger_erguido'], type: 'avenger' },
  grad: { nation: 'russia', types: ['grad', 'grad_erguido', 'pantsir', 'pantsir_erguido'], type: 'grad' },
  pantsir: { nation: 'russia', types: ['grad', 'grad_erguido', 'pantsir', 'pantsir_erguido'], type: 'pantsir' },
  rebel_aa_vehicle: { nation: 'rebeldes', types: ['rebel_rocket', 'rebel_aa_vehicle'], type: 'rebel_aa_vehicle' },
};

/** Lançador/AA do lote 3: célula erguida logo após o disparo (o
 *  renderer decide pelo cooldown), abaixada em marcha/espera. */
export function getLauncherSprite(
  faction: FactionId | 'rebel',
  specId: string,
  angle: number,
  raised: boolean
): SpriteFrame | null {
  const m = LAUNCHER_SHEETS[specId];
  if (!m || m.nation !== nationFolder(faction)) return null;
  const type = raised && m.types.includes(`${m.type}_erguido`) ? `${m.type}_erguido` : m.type;
  return sheetFrame(m.nation, 'lancadores', m.types, type, angle, 'center');
}

// Lote 4 Flow 16/12: prédios da base com destruição, trincheira,
// colheitadeira e retroescavadeira. Estados: intacto >=65% HP,
// danificado 30-65%, destruído <30% (ruína visual; prédio some em 0).
const BASE_BUILDING_SHEETS: Record<string, string> = {
  oficina: 'oficina-dano',
  pista: 'aerodromo-dano',
  heliponto: 'aerodromo-dano',
  fazenda: 'celeiro-dano',
  estacao_medica: 'hospital-dano',
  fabrica_municao: 'fabrica-municao-dano',
  galpao: 'deposito-dano',
  posto_mg: 'guarita-dano',
  bunker_aa: 'guarita-dano', // sem folha própria: guarita iso provisória, listado
  base_avancada: 'combustivel-dano',
};

export function getBaseBuildingSprite(
  kind: string,
  faction: FactionId | 'rebel',
  hpRatio: number
): SpriteFrame | null {
  // QG com bandeira do Brasil só p/ Brasil; radar/torre/casa-fazenda
  // ficam guardados (sem kind próprio) — ver getStoredBuildingSprite.
  const sheet = kind === 'hq' ? (faction === 'brasil' ? 'qg-brasil-dano' : 'deposito-dano') : BASE_BUILDING_SHEETS[kind]; // QG outra nação sem folha: depósito iso provisório, listado
  if (!sheet) return null;
  const state = hpRatio >= 0.65 ? 'intacto' : hpRatio >= 0.3 ? 'danificado' : 'destruido';
  return sheetFrame('predios', sheet, ['intacto', 'danificado', 'destruido'], state, Math.PI / 4, 'feet');
}

export function getStoredBuildingSprite(
  name: 'radar' | 'torre-radio' | 'casa-fazenda' | 'combustivel',
  hpRatio: number
): SpriteFrame | null {
  const state = hpRatio >= 0.65 ? 'intacto' : hpRatio >= 0.3 ? 'danificado' : 'destruido';
  return sheetFrame('predios', `${name}-dano`, ['intacto', 'danificado', 'destruido'], state, Math.PI / 4, 'feet');
}

/** Tile de trincheira: reta/curva/cruzamento secos, reta molhada,
 *  cruzamento alagado e perfil alagado. */
export function getTrenchTileSprite(
  tile: 'reta' | 'curva' | 'cruzamento' | 'reta_molhada' | 'cruzamento_alagado' | 'perfil_alagado'
): SpriteFrame | null {
  return sheetFrame(
    'predios', 'trincheira',
    ['reta', 'curva', 'cruzamento', 'reta_molhada', 'cruzamento_alagado', 'perfil_alagado'],
    tile, Math.PI / 4, 'feet'
  );
}

export function getHarvesterSprite(
  state: 'parada' | 'colhendo' | 'descarregando' | 'destruida',
  angle: number
): SpriteFrame | null {
  return sheetFrame(
    'predios', 'colheitadeira',
    ['parada', 'colhendo', 'descarregando', 'destruida'], state, angle, 'center'
  );
}

export function getBackhoeSprite(
  state: 'parada' | 'cavando' | 'erguendo' | 'despejando',
  angle: number
): SpriteFrame | null {
  return sheetFrame(
    'predios', 'retroescavadeira',
    ['parada', 'cavando', 'erguendo', 'despejando'], state, angle, 'center'
  );
}

/** Props do mapa (ponte, cerca, alambrado, natureza). */
export function getPropSprite(
  prop: 'ponte' | 'ponte-destruida' | 'cerca' | 'alambrado' | 'arvore' | 'pinheiro' | 'arbusto' | 'capim' | 'pedra' | 'pedras'
): SpriteFrame | null {
  return sheetFrame(
    'predios', 'props',
    ['ponte', 'ponte-destruida', 'cerca', 'alambrado', 'arvore', 'pinheiro', 'arbusto', 'capim', 'pedra', 'pedras'],
    prop, Math.PI / 4, 'feet'
  );
}
