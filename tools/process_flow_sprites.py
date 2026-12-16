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
            comps.append({'bbox': (minx, miny, maxx+1, maxy+1), 'area': area})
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


def make_sheet(cells, cell_w, cell_h, target_h=None, common_scale=False):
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
        y = cell_h - nh
        sheet.alpha_composite(resized, (x, y))
    return sheet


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

    # spriteData.ts com WebP base64 de todas as folhas.
    lines = [
        '/**',
        ' * Folhas embutidas (bootstrap): o push via conector GitHub e so texto',
        ' * UTF-8, entao PNG binario nao sobe por ele. Enquanto a folha nao for',
        ' * enviada ao repo por fora (AI Studio / GitHub web), esta copia WebP',
        ' * base64 garante o sprite no jogo. O loader tenta o arquivo em',
        ' * public/sprites/ primeiro; o embutido e so fallback de carga.',
        " * Chave: '<nacao>/<folha>_<direcao>'. Gerado por",
        ' * tools/process_flow_sprites.py a partir do lote Flow de 16/12/2026.',
        ' */',
        'export const EMBEDDED_SHEETS: Record<string, string> = {',
    ]
    total = 0
    for key in keys:
        path = os.path.join(OUT, key + '.png')
        im = Image.open(path)
        buf = io.BytesIO()
        im.save(buf, 'WEBP', quality=84, method=6)
        b64 = base64.b64encode(buf.getvalue()).decode()
        total += len(b64)
        lines.append(f"  '{key}':")
        lines.append(f"    'data:image/webp;base64,{b64}',")
    lines.append('};')
    lines.append('')
    with open(os.path.join(ROOT, 'src', 'game', 'spriteData.ts'), 'w') as f:
        f.write('\n'.join(lines))
    print(f'{len(keys)} folhas, base64 total {total // 1024} KB')


if __name__ == '__main__':
    main()
