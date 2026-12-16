#!/usr/bin/env python3
"""Processa o lote Google Flow do David (16/12/2026) para o jogo.

Entrada: ~/workspace/user/media_library/image/ (folhas magenta)
Saida:   public/sprites/<nacao>/<folha>_<direcao>.png (normalizadas,
         grade uniforme, fundo transparente, pes/base alinhados)
         src/game/spriteData.ts (copias WebP base64 embutidas, porque
         o push pelo conector GitHub e so texto)

Classificacao por conteudo (frente+arma p/ direita = sudeste,
frente+arma p/ esquerda = sudoeste, costas+arma p/ direita =
nordeste, costas+arma p/ esquerda = noroeste). Duplicatas exatas
(__1) e variantes quase-iguais ficam de fora.
"""
import base64
import io
import os
from collections import deque

from PIL import Image

SRC = os.path.expanduser('~/workspace/user/media_library/image')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'sprites')

# (arquivo de origem, destino relativo a public/sprites, n de celulas, tipo)
INFANTRY = [
    ('Ex_rcito_brasileiro_pixel_art_un__5f6a8a1e.png', 'brasil/infantaria-a_sudeste.png'),
    ('Soldados_brasileiros_direcionado__68aa1169.jpg', 'brasil/infantaria-a_sudoeste.png'),
    ('Soldados_brasileiros_em_pixel_art_3c413f18.jpg', 'brasil/infantaria-a_nordeste.png'),
    ('Soldados_do_ex_rcito_virados_nor__b800ea2a.jpg', 'brasil/infantaria-a_noroeste.png'),
    ('US_infantry_pixel_art_sheet_f0f3f228.jpg', 'eua/infantaria-a_sudeste.png'),
    ('Soldados_direcionados_para_sudoeste_a0a6016a.jpg', 'eua/infantaria-a_sudoeste.png'),
    ('Soldados_alinhados_em_pixel_art_5d40d06d.jpg', 'eua/infantaria-a_nordeste.png'),
    ('Soldados_alinhados_virados_noroe__490d8ce8.jpg', 'eua/infantaria-a_noroeste.png'),
    ('Generating_Russian_army_pixel_sp__a4d78ce6.jpg', 'russia/infantaria-a_sudeste.png'),
    ('Soldados_russos_alinhados_pixel_art_5126ae3c.jpg', 'russia/infantaria-a_sudoeste.png'),
    ('Soldados_russos_alinhados_pixel_art_4ead7d2c.jpg', 'russia/infantaria-a_nordeste.png'),
    # russia noroeste: espelho do nordeste
    ('Chinese_infantry_pixel_art_units_d7f117d4.jpg', 'china/infantaria-a_sudeste.png'),
    ('Soldados_chineses_voltados_sudoeste_261413b4.jpg', 'china/infantaria-a_sudoeste.png'),
    ('Soldados_chineses_pixel_art_volt__52bc30c0.jpg', 'china/infantaria-a_nordeste.png'),
    ('Chinese_soldiers_facing_northwest_0bd5bb04.jpg', 'china/infantaria-a_noroeste.png'),
    ('Soldados_rebeldes_voltados_para___b0e8fe1d.jpg', 'rebeldes/infantaria-a_sudeste.png'),
    ('Soldados_rebeldes_voltados_noroeste_9819d662.jpg', 'rebeldes/infantaria-a_nordeste.png'),
    # rebeldes sudoeste/noroeste: espelho
]

# Veiculos: frente p/ esquerda-baixo = sudoeste (espelho cobre sudeste)
VEHICLES = [
    ('Brazilian_military_vehicles_pixe__7fbb25d0.png', 'brasil/veiculos_sudoeste.png'),
    ('Military_vehicles_pixel_art_sheet_39485b30.png', 'eua/veiculos_sudoeste.png'),
    ('Military_vehicles_pixel_art_spri__a62da79d.png', 'russia/veiculos_sudoeste.png'),
    ('Rebel_vehicles_pixel_art_sheet_b0e6512e.png', 'rebeldes/veiculos_sudoeste.png'),
    # china veiculos: ainda nao veio
]

# Animacoes do fuzileiro brasileiro (sudeste)
ANIMS = [
    ('Soldier_walking_animation_sheet_b50a4193.png', 'brasil/anim-andar_sudeste.png', 4),
    ('Soldier_shooting_pixel_art_anima__5511add8.png', 'brasil/anim-atirar_sudeste.png', 4),
    ('Pixel_art_soldier_crouching_sequ__e8a6537c.png', 'brasil/anim-agachar_sudeste.png', 4),
    ('Soldier_rendering_animation_sheet_4c102f89.png', 'brasil/anim-render_sudeste.png', 5),
]

# Predios: folha 5x2 (quartel BR/EUA/RU/CN/rebelde; casa/mercado/
# escola/posto/igreja). A outra folha (4c0edda5) e variante maior e
# irregular; fica de reserva.
BUILDINGS_SRC = 'Pixel_art_military_barracks_design_097f746c.png'
BUILDINGS = [
    ('brasil/quartel_sudeste.png', 0, 0),
    ('eua/quartel_sudeste.png', 1, 0),
    ('russia/quartel_sudeste.png', 2, 0),
    ('china/quartel_sudeste.png', 3, 0),
    ('rebeldes/quartel_sudeste.png', 4, 0),
    ('predios/casa_sudeste.png', 0, 1),
    ('predios/mercado_sudeste.png', 1, 1),
    ('predios/escola_sudeste.png', 2, 1),
    ('predios/posto_saude_sudeste.png', 3, 1),
    ('predios/igreja_sudeste.png', 4, 1),
]


def chroma_key(img):
    """Remove magenta + sombra roxa + estrela do Gemini; despill."""
    img = img.convert('RGBA')
    w, h = img.size
    px = img.load()
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            # Matiz magenta/roxo: fundo, sombra projetada e estrela.
            # Uniforme/pele/madeira nao tem r e b ambos >> g.
            if r > 55 and b > 55 and g < min(r, b) * 0.72:
                px[x, y] = (r, g, b, 0)
                continue
            # Franja: pixel puxando p/ magenta perto da borda.
            if r > g * 1.25 and b > g * 1.25 and r > 70 and b > 70:
                nr = int(g + (r - g) * 0.55)
                nb = int(g + (b - g) * 0.55)
                px[x, y] = (nr, g, nb, a)
    return img


def components(img):
    """Componentes conexos do alfa (4-vizinhos, com passo p/ velocidade
    nao: folhas sao ~1300x750, BFS em Python aguenta)."""
    w, h = img.size
    alpha = img.getchannel('A')
    ap = alpha.load()
    seen = bytearray(w * h)
    comps = []
    for y in range(h):
        row = y * w
        for x in range(w):
            if ap[x, y] <= 12 or seen[row + x]:
                continue
            q = deque([(x, y)])
            seen[row + x] = 1
            minx = maxx = x
            miny = maxy = y
            area = 0
            while q:
                cx, cy = q.popleft()
                area += 1
                if cx < minx: minx = cx
                if cx > maxx: maxx = cx
                if cy < miny: miny = cy
                if cy > maxy: maxy = cy
                for nx, ny in ((cx-1, cy), (cx+1, cy), (cx, cy-1), (cx, cy+1)):
                    if 0 <= nx < w and 0 <= ny < h and not seen[ny*w+nx] and ap[nx, ny] > 12:
                        seen[ny*w+nx] = 1
                        q.append((nx, ny))
            comps.append({'bbox': (minx, miny, maxx+1, maxy+1), 'area': area, 'seed': (x, y)})
    return comps


def extract_cells(img, n):
    """Agrupa componentes em n celulas pela posicao x (figuras podem
    ter partes soltas: arma no chao, capsula, fumaca)."""
    comps = [c for c in components(img) if c['area'] >= 25]
    if not comps:
        raise ValueError('folha vazia apos chroma')
    # Sementes: n maiores componentes, ordenados por x.
    seeds = sorted(sorted(comps, key=lambda c: -c['area'])[:n],
                   key=lambda c: (c['bbox'][0] + c['bbox'][2]) / 2)
    if len(seeds) < n:
        raise ValueError(f'so {len(seeds)} figuras, esperado {n}')
    groups = [[s] for s in seeds]
    seed_ids = {id(s) for s in seeds}
    min_part = max(25, sorted(s['area'] for s in seeds)[len(seeds)//2] * 0.012)
    for c in comps:
        if id(c) in seed_ids or c['area'] < min_part:
            continue
        cx = (c['bbox'][0] + c['bbox'][2]) / 2
        best = min(range(n), key=lambda i: abs(
            (seeds[i]['bbox'][0] + seeds[i]['bbox'][2]) / 2 - cx))
        groups[best].append(c)
    cells = []
    for grp in groups:
        x0 = min(c['bbox'][0] for c in grp)
        y0 = min(c['bbox'][1] for c in grp)
        x1 = max(c['bbox'][2] for c in grp)
        y1 = max(c['bbox'][3] for c in grp)
        # Mascara: so pixels dos componentes do grupo (vizinho que
        # invade a caixa nao entra).
        cell = Image.new('RGBA', (x1 - x0, y1 - y0), (0, 0, 0, 0))
        src_px = img.load()
        dst_px = cell.load()
        keep = bytearray(img.size[0] * img.size[1])
        # Reconstroi a mascara por bbox de cada componente do grupo e
        # limpa o que for de outro grupo dentro da caixa: aproximacao
        # boa porque caixas vizinhas quase nao se sobrepoem apos o
        # agrupamento; onde sobrepoem, vale a distancia ao centro.
        centers = [((g[0]['bbox'][0] + g[0]['bbox'][2]) / 2) for g in groups]
        my_cx = centers[len(cells)]
        for y in range(y0, y1):
            for x in range(x0, x1):
                if src_px[x, y][3] <= 12:
                    continue
                if min(range(n), key=lambda i: abs(centers[i] - x)) != len(cells):
                    continue
                dst_px[x - x0, y - y0] = src_px[x, y]
        # Reapara
        bbox = cell.getchannel('A').getbbox()
        if bbox:
            cell = cell.crop(bbox)
        cells.append(cell)
    return cells


def make_sheet(cells, cell_w, cell_h, target_h=None, common_scale=False,
               valign='bottom'):
    """Folha em grade uniforme, base alinhada no fundo da celula.
    target_h: normaliza a altura de cada figura (infantaria).
    common_scale: mesma escala p/ todas (veiculo/animacao, preserva
    tamanho relativo e altura de agachar/render)."""
    if common_scale:
        scale = min(cell_h / max(c.size[1] for c in cells),
                    cell_w / max(c.size[0] for c in cells))
    sheet = Image.new('RGBA', (cell_w * len(cells), cell_h), (0, 0, 0, 0))
    for i, cell in enumerate(cells):
        if target_h:
            s = target_h / cell.size[1]
            if cell.size[0] * s > cell_w - 4:
                s = (cell_w - 4) / cell.size[0]
        elif common_scale:
            s = scale
        else:
            s = min(cell_w / cell.size[0], cell_h / cell.size[1])
        nw = max(1, round(cell.size[0] * s))
        nh = max(1, round(cell.size[1] * s))
        resized = cell.resize((nw, nh), Image.LANCZOS)
        x = i * cell_w + (cell_w - nw) // 2
        # 'center' p/ quem voa (drone/aviao ancora no centro do bbox)
        y = (cell_h - nh) // 2 if valign == 'center' else cell_h - nh
        sheet.alpha_composite(resized, (x, y))
    return sheet


def extract_grid(img, cols, rows):
    """Grade cols x rows (folhas 2x2): agrupa componentes pelo centro
    da celula mais proximo e mascara pelo mesmo criterio."""
    comps = [c for c in components(img) if c['area'] >= 25]
    W, H = img.size
    centers = [((c + 0.5) * W / cols, (r + 0.5) * H / rows)
               for r in range(rows) for c in range(cols)]
    def nearest(x, y):
        return min(range(len(centers)),
                   key=lambda i: ((centers[i][0]-x)/(W/cols))**2 + ((centers[i][1]-y)/(H/rows))**2)
    groups = [[] for _ in centers]
    for c in comps:
        cx = (c['bbox'][0] + c['bbox'][2]) / 2
        cy = (c['bbox'][1] + c['bbox'][3]) / 2
        groups[nearest(cx, cy)].append(c)
    cells = []
    src_px = img.load()
    for idx, grp in enumerate(groups):
        if not grp:
            raise ValueError(f'celula {idx} vazia')
        x0 = min(c['bbox'][0] for c in grp); y0 = min(c['bbox'][1] for c in grp)
        x1 = max(c['bbox'][2] for c in grp); y1 = max(c['bbox'][3] for c in grp)
        cell = Image.new('RGBA', (x1-x0, y1-y0), (0,0,0,0))
        dst = cell.load()
        for y in range(y0, y1):
            for x in range(x0, x1):
                if src_px[x, y][3] > 12 and nearest(x, y) == idx:
                    dst[x-x0, y-y0] = src_px[x, y]
        bbox = cell.getchannel('A').getbbox()
        if bbox: cell = cell.crop(bbox)
        cells.append(cell)
    return cells


def extract_crop_grid(img, cols, rows):
    """Recorte retangular por celula + trim do alfa. Para folhas cujas
    figuras se tocam (rotor de heli, asa de aviao): componente conexo
    funde vizinhos, entao vale a grade geometrica."""
    W, H = img.size
    cells = []
    for r in range(rows):
        for c in range(cols):
            crop = img.crop((int(c*W/cols), int(r*H/rows),
                             int((c+1)*W/cols), int((r+1)*H/rows)))
            bbox = crop.getchannel('A').getbbox()
            if not bbox:
                raise ValueError(f'celula {r*cols+c} vazia')
            cells.append(drop_fragments(crop.crop(bbox)))
    return cells


def drop_fragments(cell):
    """Mantem o componente maior e os >=6% dele; fragmento de asa/cauda
    do vizinho que caiu na celula sai."""
    comps = [c for c in components(cell) if c['area'] >= 25]
    if len(comps) <= 1:
        return cell
    biggest = max(c['area'] for c in comps)
    keep_boxes = [c['bbox'] for c in comps if c['area'] >= biggest * 0.06]
    # Mascara por flood fill a partir dos componentes mantidos: aproxima
    # por bbox + distancia; fragmento solto nao encosta no corpo.
    out = Image.new('RGBA', cell.size, (0,0,0,0))
    src = cell.load(); dst = out.load()
    # Reconstroi componentes com pixels via BFS nos mantidos
    from collections import deque as _dq
    W, H = cell.size
    seen = bytearray(W*H)
    for c in comps:
        if c['area'] < biggest * 0.06:
            continue
        seed = c.get('seed')
        if not seed or seen[seed[1]*W+seed[0]]: continue
        q = _dq([seed]); seen[seed[1]*W+seed[0]] = 1
        while q:
            cx,cy = q.popleft()
            dst[cx,cy] = src[cx,cy]
            for nx,ny in ((cx-1,cy),(cx+1,cy),(cx,cy-1),(cx,cy+1)):
                if 0<=nx<W and 0<=ny<H and not seen[ny*W+nx] and src[nx,ny][3]>12:
                    seen[ny*W+nx]=1; q.append((nx,ny))
    bbox = out.getchannel('A').getbbox()
    return out.crop(bbox) if bbox else cell


def extract_voronoi(img, centers):
    """Mascara por pixel ao centro de figura mais proximo (centros
    normalizados, medidos na folha). Para figura que invade a celula
    do vizinho (asa/rotor): a parte invasora volta p/ o dono."""
    W, H = img.size
    pts = [(cx * W, cy * H) for cx, cy in centers]
    src = img.load()
    boxes = [[W, H, 0, 0] for _ in pts]
    owner = bytearray(W * H)
    for y in range(H):
        for x in range(W):
            if src[x, y][3] <= 12:
                continue
            best = min(range(len(pts)),
                       key=lambda i: ((pts[i][0]-x)/W)**2 + ((pts[i][1]-y)/H)**2 * 0.35)
            owner[y*W+x] = best + 1
            b = boxes[best]
            b[0] = min(b[0], x); b[1] = min(b[1], y)
            b[2] = max(b[2], x+1); b[3] = max(b[3], y+1)
    cells = []
    for i, (x0, y0, x1, y1) in enumerate(boxes):
        cell = Image.new('RGBA', (x1-x0, y1-y0), (0,0,0,0))
        dst = cell.load()
        for y in range(y0, y1):
            for x in range(x0, x1):
                if owner[y*W+x] == i + 1:
                    dst[x-x0, y-y0] = src[x, y]
        cells.append(drop_fragments(cell))
    return cells


# Centros medidos: drones fpv/recon/hermes/suprimento/rebelde;
# heli caracal/esquilo/blackhawk; avioes tucano/gripen/kc390/e99.
VORONOI = {
    'aereo/drones_sudoeste.png': [(0.07,0.45),(0.25,0.45),(0.48,0.45),(0.70,0.45),(0.92,0.45)],
    'aereo/helicopteros_sudoeste.png': [(0.20,0.45),(0.50,0.55),(0.83,0.45)],
    'brasil/avioes_sudoeste.png': [(0.23,0.27),(0.76,0.27),(0.27,0.72),(0.77,0.72)],
    # EUA a10/f35/apache/reaper; RU su25/su57/mi8/ka52/lancet;
    # CN j10/j20/z10/z20/wingloong (variantes fa48/3726/2c46 escolhidas)
    'eua/avioes_sudoeste.png': [(0.23,0.27),(0.76,0.27),(0.23,0.72),(0.76,0.72)],
    'russia/avioes_sudoeste.png': [(0.20,0.27),(0.51,0.27),(0.81,0.27),(0.25,0.72),(0.75,0.72)],
    'china/avioes_sudoeste.png': [(0.18,0.27),(0.49,0.27),(0.82,0.27),(0.25,0.72),(0.76,0.72)],
    'china/veiculos_sudoeste.png': [(0.19,0.25),(0.50,0.25),(0.82,0.25),(0.22,0.72),(0.81,0.72)],
}
BATCH2_AIRCRAFT = [
    ('US_military_aircraft_in_grid_fa48a1a6.png', 'eua/avioes_sudoeste.png', 380, 280),
    ('Russian_military_aircraft_isomet__3726ad90__1.png', 'russia/avioes_sudoeste.png', 340, 280),
    ('Five_Chinese_military_aircraft_m__2c46c77c.png', 'china/avioes_sudoeste.png', 340, 280),
    # China veiculos zbl08/zbd04/type99/dongfeng/hq17 (variante e8e8 reserva)
    ('Chinese_military_vehicles_arrang__c25f076b.png', 'china/veiculos_sudoeste.png', 330, 240),
]


# Lote 2 Flow 16/12: drones, avioes BR, helicopteros, dano Guarani/casa,
# explosao, caido/medico. Variantes escolhidas: avioes 37ce (FAB/bandeira),
# heli f66d (pixel), dano f676, casa cd56 (pixel), explosao 40e4 (cartoon),
# medico 31c7 (sem linhas de painel). As outras ficam de reserva.
BATCH2_ROWS = [
    ('Five_isometric_drones_displayed___a835904c.png', 'aereo/drones_sudoeste.png', 5, 280, 210),
    ('Tr_s_helic_pteros_isometricos_la__f66db283.png', 'aereo/helicopteros_sudoeste.png', 3, 400, 280),
    ('Explosion_animation_in_four_frames_40e47683.jpg', 'efeitos/explosao_sudeste.png', 4, 300, 300),
]
BATCH2_GRIDS = [
    ('Four_Brazilian_Air_Force_planes_37ce8706.png', 'brasil/avioes_sudoeste.png', 380, 280),
    ('Armored_vehicle_damage_states_grid_f6765a09.png', 'brasil/guarani-dano_sudoeste.png', 360, 280),
    ('Brazilian_house_in_four_states_cd563113.jpg', 'predios/casa-dano_sudeste.png', 340, 300),
    ('Soldier_sequences_with_medic_31c780d3.jpg', 'brasil/anim-medico_sudeste.png', 340, 260),
]


# Lote 3 Flow 16/12 (autorizado 00:56): lancadores/AA, cavar,
# infantaria-b/c e rebelde RPG/MANPADS. Variantes escolhidas por
# legibilidade; as demais ficam de reserva fora do jogo.
def figure_cells(src, centers, min_area=5000):
    """Extrai figuras pelos centros aproximados (normalizados).

    As folhas b/c sao grades irregulares de poses; componente conexo
    separa cada soldado limpo, entao o centro medido escolhe a pose
    sem depender da ordem de leitura.
    """
    img = chroma_key(Image.open(os.path.join(SRC, src)))
    W, H = img.size
    comps = [c for c in components(img) if c['area'] >= min_area]
    cells = []
    used = set()
    for cx, cy in centers:
        cand = [c for c in comps if id(c) not in used]
        c = min(cand, key=lambda c: (((c['bbox'][0]+c['bbox'][2])/2/W)-cx)**2 + (((c['bbox'][1]+c['bbox'][3])/2/H)-cy)**2)
        used.add(id(c))
        x0, y0, x1, y1 = c['bbox']
        cell = Image.new('RGBA', (x1-x0, y1-y0), (0, 0, 0, 0))
        src_px = img.load(); dst_px = cell.load()
        # Flood fill do componente escolhido (vizinho nao entra).
        q = deque([c['seed']]); seen = {c['seed']}
        while q:
            x, y = q.popleft()
            dst_px[x-x0, y-y0] = src_px[x, y]
            for nx, ny in ((x-1,y),(x+1,y),(x,y-1),(x,y+1)):
                if x0 <= nx < x1 and y0 <= ny < y1 and (nx,ny) not in seen and src_px[nx,ny][3] > 12:
                    seen.add((nx,ny)); q.append((nx,ny))
        bbox = cell.getchannel('A').getbbox()
        cells.append(cell.crop(bbox) if bbox else cell)
    return cells


def grid_cells(src):
    img = chroma_key(Image.open(os.path.join(SRC, src)))
    return extract_grid(img, 2, 2)


# infantaria-b: rocket, granadeiro, morteiro, manpads. Rocket/MANPADS
# vem da folha de poses AT/AA; granadeiro/morteiro da folha b.
BATCH3_INFANTRY_B = {
    'brasil': [
        ('Sprite_soldado_com_armas_8926e9a4.jpg', (0.34, 0.25)),
        ('Sprite_sheet_of_soldiers_7a89fb8d.jpg', (0.33, 0.25)),
        ('Sprite_sheet_of_soldiers_7a89fb8d.jpg', (0.78, 0.77)),
        ('Sprite_soldado_com_armas_8926e9a4.jpg', (0.37, 0.76)),
    ],
    'eua': [
        ('Soldier_2D_sprite_poses_883231ff.jpg', (0.11, 0.49)),
        ('Soldier_sprite_sheet_2D_grid_59d57e3c.jpg', (0.27, 0.25)),
        ('Soldier_sprite_sheet_2D_grid_59d57e3c.jpg', (0.77, 0.77)),
        ('Soldier_2D_sprite_poses_883231ff.jpg', (0.68, 0.49)),
    ],
    'russia': [
        ('Criar_sprites_2D_de_soldado_3fa6d250.jpg', (0.11, 0.50)),
        ('Soldados_russos_sprite_2D_324d5565.jpg', (0.28, 0.26)),
        ('Soldados_russos_sprite_2D_324d5565.jpg', (0.76, 0.77)),
        ('Criar_sprites_2D_de_soldado_3fa6d250.jpg', (0.35, 0.76)),
    ],
    'china': [
        ('Soldier_sprite_poses_grid_bc0f0b94.jpg', (0.20, 0.26)),
        ('Soldados_chineses_sprite_2D_4e7cafa5.jpg', (0.29, 0.27)),
        ('Soldados_chineses_sprite_2D_4e7cafa5.jpg', (0.72, 0.73)),
        ('Soldier_sprite_poses_grid_bc0f0b94.jpg', (0.17, 0.75)),
    ],
}

# infantaria-c: comandante (radio/apontando), operador FPV (oculos),
# suprimento (caixa). Centros medidos nas grades c de cada nacao.
BATCH3_INFANTRY_C = {
    'brasil': ('Soldiers_2D_sprite_grid_actions_80f12422.png',
               [(0.35, 0.29), (0.25, 0.77), (0.55, 0.74)]),
    'eua': ('Soldiers_2D_sprite_grid_generation_4d749df4.png',
            [(0.33, 0.29), (0.70, 0.30), (0.55, 0.75)]),
    'russia': ('Soldados_criando_sprite_sheet_em__c1350281.png',
               [(0.38, 0.29), (0.23, 0.77), (0.50, 0.74)]),
    'china': ('Soldados_em_grade_3x2_28451d00.png',
              [(0.36, 0.29), (0.15, 0.76), (0.34, 0.74)]),
}


# Lote 4 Flow 16/12: predios da base com destruicao + trincheira.
# Cada folha vira predios/<nome>-dano_sudeste.png com 3 celulas
# (intacto, danificado, destruido); linhas duplicadas usam a de cima.
BATCH4_BUILDINGS = [
    ('Vehicle_factory_destruction_stat__91f7d637.png', 'oficina', 1),
    ('Aerodrome_in_three_destruction_s__0ca553e9.png', 'aerodromo', 2),
    ('Concrete_command_building_2_states_ac612c20.png', 'qg-brasil', 1),
    ('Farm_shed_in_three_states_f31ca580.jpg', 'celeiro', 1),
    ('Campo_de_hospital_destru_do_91eb4596.jpg', 'hospital', 1),
    ('Munition_factory_sprite_progression_2659c6d6.jpg', 'fabrica-municao', 1),
    ('Fuel_tanks_3_states_sprite_1d4d4cc5.jpg', 'combustivel', 2),
    ('2D_warehouse_sprite_three_states_cbfb8174.jpg', 'deposito', 2),
    ('Checkpoint_building_sprite_states_2e8e6e51.jpg', 'guarita', 1),
    ('Radar_building_stages_2D_sprite_8935efd6.jpg', 'radar', 1),
    ('Radio_tower_sprite_states_4f13e489.png', 'torre-radio', 1),
    ('Farmhouse_in_three_damage_states_68e7b0f1.jpg', 'casa-fazenda', 2),
]


def process_batch4(keys):
    for src, name, rows in BATCH4_BUILDINGS:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_grid(img, 3, rows)[:3]
        keys.append(save(make_sheet(cells, 380, 340, common_scale=True),
                         f'predios/{name}-dano_sudeste.png'))
    # Trincheira: reta, curva, cruzamento, reta molhada, cruzamento
    # alagado, perfil alagado (corte com agua ate a borda).
    reta = grid_cells('Exibir_quatro_varia__es_de_trinc__bb8488fc.jpg')
    tiles = extract_grid(chroma_key(Image.open(os.path.join(
        SRC, '2D_isometric_game_trench_tiles_bfdc5080.jpg'))), 2, 2)
    perfil = extract_grid(chroma_key(Image.open(os.path.join(
        SRC, 'Trincheira_com_varia__es_de__gua_93b2a1e8.jpg'))), 4, 1)
    cells = [reta[0], tiles[1], reta[2], reta[1], reta[3], perfil[2]]
    keys.append(save(make_sheet(cells, 380, 300, common_scale=True),
                     'predios/trincheira_sudeste.png'))

    # Colheitadeira vermelha + retroescavadeira militar (2x2 cada:
    # parada/colhendo/descarregando/destruida; parada/cavando/
    # erguendo/despejando). Variantes ficam de reserva.
    for src, rel in [
        ('Red_agricultural_harvester_sprit__0c6d88dc.png', 'predios/colheitadeira_sudoeste.png'),
        ('Military_backhoe_sprite_creation_c20473b5.png', 'predios/retroescavadeira_sudoeste.png'),
    ]:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        keys.append(save(make_sheet(extract_grid(img, 2, 2), 380, 300, common_scale=True), rel))


def save(img, rel):
    path = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, optimize=True)
    print(rel, img.size, os.path.getsize(path) // 1024, 'KB')
    return rel[:-4]  # chave sem .png


def main():
    keys = []
    for src, rel in INFANTRY:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, 5)
        sheet = make_sheet(cells, 230, 210, target_h=200)
        keys.append(save(sheet, rel))
    for src, rel in VEHICLES:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, 5)
        sheet = make_sheet(cells, 330, 240, common_scale=True)
        keys.append(save(sheet, rel))
    for src, rel, n in ANIMS:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, n)
        sheet = make_sheet(cells, 240, 220, common_scale=True)
        keys.append(save(sheet, rel))
    # Predios: grade 5x2 com margem de seguranca entre celulas.
    img = chroma_key(Image.open(os.path.join(SRC, BUILDINGS_SRC)))
    W, H = img.size
    for rel, col, row in BUILDINGS:
        x0 = int(col * W / 5)
        x1 = int((col + 1) * W / 5)
        y0 = int(row * H / 2)
        y1 = int((row + 1) * H / 2)
        crop = img.crop((x0, y0, x1, y1))
        bbox = crop.getchannel('A').getbbox()
        if bbox:
            crop = crop.crop(bbox)
        # Normaliza largura p/ 340 (quartel desenha a 174, casa menor)
        s = 340 / crop.size[0]
        crop = crop.resize((340, max(1, round(crop.size[1] * s))), Image.LANCZOS)
        keys.append(save(crop, rel))

    for src, rel, n, cw, ch in BATCH2_ROWS:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_voronoi(img, VORONOI[rel]) if rel in VORONOI else extract_crop_grid(img, n, 1)
        keys.append(save(make_sheet(cells, cw, ch, common_scale=True), rel))
    for src, rel, cw, ch in BATCH2_AIRCRAFT:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_voronoi(img, VORONOI[rel])
        keys.append(save(make_sheet(cells, cw, ch, common_scale=True), rel))
    for src, rel, cw, ch in BATCH2_GRIDS:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_voronoi(img, VORONOI[rel]) if rel in VORONOI else extract_crop_grid(img, 2, 2)
        keys.append(save(make_sheet(cells, cw, ch, common_scale=True), rel))


    # --- Lote 3 -----------------------------------------------------
    # Lancadores/AA em grade 2x2: lancador fechado, lancador erguido,
    # AA abaixada, AA erguida. Russia: Grad (topo da folha mista) +
    # Pantsir (baixo da variante BR); rebeldes: picape foguete + ZU-23.
    for src, rel in [
        ('ASTROS_II_and_Gepard_sprites_fe7296c4.png', 'brasil/lancadores_sudoeste.png'),
        ('Criar_sprites_2D_de_ve_culos_3ef64407.jpg', 'eua/lancadores_sudoeste.png'),
    ]:
        keys.append(save(make_sheet(grid_cells(src), 360, 280, common_scale=True), rel))
    grad = grid_cells('Sprite_style_military_vehicle_de__bd0c6d30.png')[:2]
    pantsir = grid_cells('Vehicles_sprite_sheet_design_1ce9091b.jpg')[2:]
    keys.append(save(make_sheet(grad + pantsir, 360, 280, common_scale=True),
                     'russia/lancadores_sudoeste.png'))
    rebel_launch = grid_cells('Sprite_style_military_vehicle_de__bd0c6d30.png')[2:]
    keys.append(save(make_sheet(rebel_launch, 360, 280, common_scale=True),
                     'rebeldes/lancadores_sudoeste.png'))

    # Cavar: 4 quadros do soldado brasileiro (terra incluida).
    img = chroma_key(Image.open(os.path.join(SRC, 'Soldier_digging_sprite_sheet_38eb6fd0.png')))
    keys.append(save(make_sheet(extract_cells(img, 4), 280, 240, common_scale=True),
                     'brasil/anim-cavar_sudeste.png'))

    for nation, picks in BATCH3_INFANTRY_B.items():
        cells = [figure_cells(src, [center])[0] for src, center in picks]
        keys.append(save(make_sheet(cells, 260, 220, target_h=200),
                         f'{nation}/infantaria-b_sudeste.png'))
    for nation, (src, centers) in BATCH3_INFANTRY_C.items():
        cells = figure_cells(src, centers)
        keys.append(save(make_sheet(cells, 250, 220, target_h=200),
                         f'{nation}/infantaria-c_sudeste.png'))

    # Rebelde proprio: AK andando, RPG mirando, MANPADS erguido,
    # milicia mirando; operador FPV mantem a celula da folha anterior
    # (nao veio folha rebelde de FPV neste lote).
    rebel = figure_cells('Sprite_2D_de_rebelde_armado_2e0aa6d6.png',
                         [(0.12, 0.50), (0.51, 0.50), (0.89, 0.49), (0.33, 0.50)])
    old_rebel = Image.open(os.path.join(OUT, 'rebeldes/infantaria-a_sudeste.png'))
    old_cells = extract_crop_grid(old_rebel, 5, 1)
    rebel.append(old_cells[4])
    keys.append(save(make_sheet(rebel, 260, 220, target_h=200),
                     'rebeldes/infantaria-a_sudeste.png'))

    process_batch4(keys)

    # Atirar + cobertura por nacao, normalizados p/ 4 quadros e
    # altura igualada: atirar [mira, clarão, recuo/fumaça, volta];
    # cobertura [agachado, levanta, atira, volta agachado].
    for src, nation, n, picks in [
        ('Soldier_shooting_sprite_animation_fd85bbfb.png', 'brasil', 5, [0, 1, 2, 4]),
        ('Soldier_animation_shooting_sprit__52da8a3e.png', 'eua', 4, [0, 1, 2, 3]),
        ('Russian_soldier_shooting_animati__59683092.png', 'russia', 5, [0, 2, 3, 4]),
        ('Soldier_shooting_sprite_animation_282b6d17.png', 'china', 4, [0, 1, 2, 3]),
    ]:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, n)
        keys.append(save(make_sheet([cells[i] for i in picks], 260, 220, target_h=200),
                         f'{nation}/anim-atirar_sudeste.png'))
    for src, nation, n, picks in [
        ('Soldado_do_Brasil_anima__o_cober__055ef412.png', 'brasil', 4, [0, 1, 2, 3]),
        ('Sprite_animation_for_US_soldier_8bdf2e2d.png', 'eua', 5, [0, 1, 2, 4]),
        ('Sprite_animation_of_soldier_cove__07fc7183.png', 'russia', 4, [0, 1, 2, 3]),
        ('Generating_sprite_animation_frames_23c0471c.png', 'china', 4, [0, 1, 2, 3]),
    ]:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, n)
        keys.append(save(make_sheet([cells[i] for i in picks], 260, 220, target_h=200),
                         f'{nation}/anim-cobertura_sudeste.png'))

    # Morte 5 quadros por nacao (em pe -> caindo -> corpo no chao).
    # Escala comum por folha normalizada pela altura do quadro 0
    # (China veio menor), sem esticar o corpo deitado.
    for src, nation in [
        ('Creating_death_animation_sprite___760ac0a7.png', 'brasil'),
        ('Soldier_dying_2D_sprite_animation_a21d340d.png', 'eua'),
        ('Russian_soldier_animation_frames_80ab093e.png', 'russia'),
        ('Soldier_death_sprite_animation_73518961.png', 'china'),
    ]:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, 5)
        factor = 380 / max(1, cells[0].height)
        cells = [c.resize((max(1, round(c.width * factor)),
                           max(1, round(c.height * factor))), Image.LANCZOS)
                 for c in cells]
        keys.append(save(make_sheet(cells, 300, 300, common_scale=True),
                         f'{nation}/anim-morrer_sudeste.png'))

    # Caminhada 5 quadros por nacao: ciclo sai mancando em loop de 5
    # (passada larga nos quadros 0 e 3, intervalos 3+2). Loop de 4
    # [0,1,3,4] = passada, passagem, passada oposta, passagem.
    # target_h iguala a altura entre folhas (China veio menor).
    for src, nation in [
        ('Soldier_walking_sprite_sheet_6857e0c0.png', 'brasil'),
        ('US_soldier_walking_sprite_cycle_c231c838.png', 'eua'),
        ('Soldier_walking_sprite_cycle_615df47a.png', 'russia'),
        ('Soldier_walking_sprite_cycle_8664b6be.png', 'china'),
    ]:
        img = chroma_key(Image.open(os.path.join(SRC, src)))
        cells = extract_cells(img, 5)
        loop = [cells[0], cells[1], cells[3], cells[4]]
        keys.append(save(make_sheet(loop, 240, 220, target_h=200),
                         f'{nation}/anim-andar_sudeste.png'))

    # Rastejar (4 quadros), granada (5) e pular obstaculo (5) por
    # nacao. Centros medidos: folha russa de rastejar tem 5 figuras em
    # 2 fileiras e a dos EUA traz 1 em pe + 6 deitados; escolhem-se 4
    # deitados alternando mira/avanco. Duplicatas jpg de cobertura
    # (8bdf/055e/07fc) ficam fora. Escala comum por folha com altura
    # maxima 200 = mesma altura das outras animacoes (China menor
    # igualada); rastejar e largo, celula 360 p/ nao achatar o corpo.
    for src, nation, centers in [
        ('Soldier_crawling_2D_sprite_anima__4db49791.jpg', 'brasil',
         [(0.14, 0.52), (0.38, 0.50), (0.64, 0.51), (0.87, 0.49)]),
        ('Soldier_crawling_sprite_animatio__16d9c58e.jpg', 'eua',
         [(0.35, 0.38), (0.61, 0.38), (0.85, 0.38), (0.32, 0.74)]),
        ('Creating_soldier_crawling_sprite__f1f66baf.jpg', 'russia',
         [(0.23, 0.37), (0.71, 0.35), (0.24, 0.64), (0.54, 0.65)]),
        ('Soldier_crawling_sprite_sheet_an__ac20cc5a.jpg', 'china',
         [(0.15, 0.51), (0.39, 0.51), (0.63, 0.51), (0.85, 0.51)]),
    ]:
        cells = figure_cells(src, centers)
        keys.append(save(make_sheet(cells, 360, 200, common_scale=True),
                         f'{nation}/anim-rastejar_sudeste.png'))
    for anim, rows in [
        ('granada', [
            ('Soldier_throwing_grenade_sprite___90a9a5db.jpg', 'brasil'),
            ('Soldier_throwing_grenade_sprite___0b3b21d2.jpg', 'eua'),
            ('Soldier_throwing_grenade_animation_1fcdddaf.jpg', 'russia'),
            ('Soldier_throwing_grenade_sprite___b77c9537.jpg', 'china'),
        ]),
        ('pular', [
            ('Sprite_animation_jumping_obstacle_ee354e73.jpg', 'brasil'),
            ('Soldado_pulando_sprite_2D_9c076fad.jpg', 'eua'),
            ('Soldier_jumping_obstacle_sprite___d52b82f9.jpg', 'russia'),
            ('Soldier_jumping_obstacle_sprite___e7c73f15.jpg', 'china'),
        ]),
    ]:
        for src, nation in rows:
            centers = [(0.10 + 0.20 * i, 0.51) for i in range(5)]
            cells = figure_cells(src, centers)
            keys.append(save(make_sheet(cells, 300, 200, common_scale=True),
                             f'{nation}/anim-{anim}_sudeste.png'))

    # Props do mapa: ponte/cerca/alambrado + arvore/pinheiro/arbusto/
    # capim/pedra/pedras numa folha so.
    props = extract_grid(chroma_key(Image.open(os.path.join(
        SRC, '2D_sprites_grid_generation_5eee16f2.png'))), 2, 2)
    nature = extract_grid(chroma_key(Image.open(os.path.join(
        SRC, '2D_isometric_sprites_grid_aa2e4601.png'))), 3, 2)
    keys.append(save(make_sheet(props + nature, 340, 300, common_scale=True),
                     'predios/props_sudeste.png'))

    # spriteData.ts com WebP base64 de TODAS as folhas em public/sprites
    # (scan, nao so as desta rodada: folha antiga nao pode sumir do embutido).
    keys = []
    for dirpath, _dirs, files in os.walk(OUT):
        for f in sorted(files):
            if f.endswith('.png'):
                keys.append(os.path.relpath(os.path.join(dirpath, f), OUT)[:-4])
    keys.sort()
    # Dois arquivos (A/B): um so estoura o limite de push do conector.
    total = 0
    entries = []
    for key in keys:
        path = os.path.join(OUT, key + '.png')
        im = Image.open(path)
        buf = io.BytesIO()
        im.save(buf, 'WEBP', quality=84, method=6)
        b64 = base64.b64encode(buf.getvalue()).decode()
        total += len(b64)
        entries.append((key, b64))
    half = len(entries) // 2
    for fname, const, part in [
        ('spriteData.ts', 'EMBEDDED_SHEETS_A', entries[:half]),
        ('spriteDataB.ts', 'EMBEDDED_SHEETS_B', entries[half:]),
    ]:
        lines = [
            '// Gerado por tools/process_flow_sprites.py - nao editar a mao.',
            f'export const {const}: Record<string, string> = {{',
        ]
        for key, b64 in part:
            lines.append(f"  '{key}': 'data:image/webp;base64,{b64}',")
        lines.append('};')
        lines.append('')
        with open(os.path.join(ROOT, 'src', 'game', fname), 'w') as f:
            f.write('\n'.join(lines))
    print(f'{len(keys)} folhas, base64 total {total // 1024} KB')


if __name__ == '__main__':
    main()
