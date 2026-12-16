# Sprites Google Flow / Nano Banana — Fronteira Verde-Oliva

Pipeline ligado no jogo (`src/game/sprites.ts`): folha que existir em
`public/sprites/` é usada automaticamente; folha que faltar ou falhar
cai no desenho procedural atual, sem quebrar nada. Você gera, salva com
o nome exato da lista, e o jogo passa a usar.

## Regras de ouro (valem para toda folha)

1. **Fundo magenta sólido `#FF00FF`** (ou PNG transparente, se o Flow
   entregar). Magenta é melhor que verde: verde briga com uniforme e
   ghillie. O jogo remove o fundo em runtime (feather + descontaminação);
   folha já limpa/transparente também entra direto.
2. **Sem base, sem chão, sem sombra projetada, sem texto, sem marca
   d'água.** Sombra o jogo desenha (sol de noroeste, sombra p/ sudeste).
3. **Vista isométrica 3/4 de cima** (câmera alta, ~50°), **luz vindo do
   canto superior esquerdo (noroeste)** em todas as folhas.
4. **Mesma altura para todos** na folha, **pés na mesma linha**, corpo
   inteiro (capacete à bota), espaçamento igual, ninguém cortado nem
   encostando no vizinho (cano de fuzil invadindo a célula do lado
   atrapalha o recorte — a primeira folha BR precisou de limpeza).
5. **Direção sudeste primeiro.** Com só o sudeste, o jogo já usa o
   sprite em todas as direções (espelha p/ sudoeste/oeste/noroeste e
   reaproveita nas demais). Depois gere, nesta ordem: **leste, sul,
   nordeste, norte**. Oeste/sudoeste/noroeste **não precisa gerar**:
   o jogo espelha. Por isso: nada de texto legível no uniforme/veículo
   (o espelho inverte).
6. Formato: PNG, o maior que o Flow der (2K). Nome do arquivo exato,
   minúsculo, sem acento.

## Convenção de nomes

```
public/sprites/<nacao>/<folha>_<direcao>.png
nacao:   brasil | eua | russia | china | rebeldes
direcao: sudeste | leste | sul | nordeste | norte   (oeste/sudoeste/noroeste = espelho)
folha:   infantaria-a | infantaria-b | infantaria-c | veiculos
```

Ordem fixa das células (esquerda → direita) — **é contrato, não mude**:

| Folha | Células |
|---|---|
| `infantaria-a` | fuzileiro, mg, sniper, medico, engenheiro |
| `infantaria-b` | rocket (AT), granadeiro, morteiro, manpads (AA) |
| `infantaria-c` | comandante, fpv (operador de drone), suprimento (logística) |
| `rebeldes/infantaria-a` | rebelde AK, rebelde RPG, rebelde AA, milícia, fpv |
| `brasil/veiculos` | Guarani 6x6, Guaicurus 4x4, Centauro II 8x8, Leopard 1A5 |
| `eua/veiculos` | Stryker 8x8, Humvee, M2 Bradley, M1A2 Abrams |
| `russia/veiculos` | BTR-82A, Tigr 4x4, Msta-S (artilharia), T-90 |
| `china/veiculos` | ZBL-08 8x8, Dongfeng EQ2050, PLZ-05 (artilharia), Type 99 |
| `rebeldes/veiculos` | 1 célula só: picape technical com metralhadora |
| `aereo/drones` | fpv (quadricóptero com carga), reconhecimento asa fixa, hermes, suprimento com caixa, fpv_rebelde |
| `brasil/avioes` | super_tucano, gripen, kc390, e99 |

Arquivo avulso por tipo também funciona e tem prioridade sobre a folha
(ex.: `brasil/sniper_sudeste.png`, `brasil/guarani_sudeste.png`), se um
dia quiser refazer um boneco só em qualidade maior.

**Já no jogo (lote Flow 16/12/2026, processado por
`tools/process_flow_sprites.py`):** 35 folhas normalizadas em
`public/sprites/` e embutidas em WebP base64 (`src/game/spriteData.ts`,
~1,9 MB) porque o push pelo conector GitHub é só texto; o loader prefere
o arquivo quando ele existir.

- Infantaria-a (fuzileiro/MG/sniper/médico/engenheiro): Brasil, EUA,
  Rússia e China nas 4 diagonais (Rússia noroeste = espelho do
  nordeste); rebeldes sudeste + nordeste (sudoeste/noroeste = espelho).
  A folha rebelde traz os mesmos 5 tipos das nações, remapeados para
  rebelde_ak/rebelde_rpg/rebelde_aa/milicia/fpv — visual provisório até
  folha rebelde própria de RPG/AA/FPV.
- Veículos sudoeste (espelho cobre sudeste), 5 células na ordem da
  folha: Brasil Guarani/Centauro/Leopard/Guaicurus/caminhão; EUA
  Stryker/Bradley/Abrams/Humvee/caminhão; Rússia BTR/BMP/T-90/Tigr/Grad
  (Msta-S segue procedural); rebeldes technical/ZU-23/caminhão/moto/
  trator blindado (só a technical é unidade hoje). **China veículos
  ainda não veio.**
- Animação do fuzileiro brasileiro: andar/atirar/agachar (4 quadros) e
  render (5), sudeste + espelho; de costas vale a folha de direção.
- Prédios isométricos: quartel por nação (treino no pátio desenha por
  cima; em construção segue procedural) e casa/mercado/escola/posto/
  igreja (só inteiro e sem guarnição; guarnecido volta o procedural
  com interior). Apartamento e praça seguem procedurais.
- Drones e aviões do Brasil (folhas pós-lote, 16/12): drones em folha
  comum `aereo/drones_sudoeste.png` (FPV ligado nas 4 nações,
  FPV rebelde nos rebeldes; reconhecimento/Hermes/suprimento ficam
  guardados na folha até virarem unidade) e aviões BR em
  `brasil/avioes_sudoeste.png` (Super Tucano/Gripen/KC-390/E-99 ligados
  nos call-ins brasileiros; variante `37ce8706` escolhida — valores
  mais claros leem melhor sobre o terreno e a bandeira na cauda do
  KC-390 identifica a nação —, a `8dca2d2f` ficou de fora). Nariz p/
  sudoeste; rumo leste usa o espelho (sudeste), sombra no chão e
  contrails continuam do jogo. Nações sem folha de aviões seguem
  procedurais.
- Ainda falta gerar/ligar: helicópteros, destruição de
  veículo/prédio/explosão, caído/médico, aviões/heli de
  EUA/Rússia/China, veículos da China, infantaria-b/c de todas as
  nações, folha rebelde RPG/AA/FPV, animação das outras nações/tipos
  e cavar (segue procedural).

## Bloco de estilo (cole no começo de todo prompt)

```
Modern military RTS game sprite sheet, detailed pixel-art style with clean
dark outlines, isometric three-quarter top-down view (camera high, about
50 degrees), light coming from the upper-left (northwest), figures lit
from the northwest with soft self-shading. Solid flat magenta background
#FF00FF, completely uniform. No ground, no base, no cast shadow, no text,
no watermark, no extra characters. All figures the same height, feet
aligned on the same baseline, full body head to boots, evenly spaced in
one horizontal row, nothing cropped, weapons not touching the neighbour.
```

## Frase de direção (troque só isto entre direções)

| Direção | Frase |
|---|---|
| sudeste | `All figures facing toward the bottom-right corner (southeast), three-quarter front view, face and chest visible, weapons pointing bottom-right.` |
| leste | `All figures facing right (east), side profile view from slightly above, weapons pointing right.` |
| sul | `All figures facing the camera (south), front view from slightly above, weapons pointing toward the bottom of the image.` |
| nordeste | `All figures facing toward the top-right corner (northeast), three-quarter back view, back and backpack visible, face not visible, weapons pointing top-right.` |
| norte | `All figures facing away from the camera (north), back view from slightly above, backpacks visible, face not visible.` |

Para veículo, troque "figures" por "vehicles" e "weapons" por
"turrets and barrels aligned with the hull, pointing the same way".

## Prompts prontos — SUDESTE (gere nesta ordem)

### 1. Brasil — infantaria-b (a folha `a` já existe)
Arquivo: `public/sprites/brasil/infantaria-b_sudeste.png`
```
[bloco de estilo] [frase sudeste]
Four Brazilian Army soldiers in green jungle camouflage, olive helmets
with camo cover, plate carriers, backpacks, Brazilian flag patch on the
shoulder. From left to right: 1) anti-tank soldier carrying an AT4 rocket
launcher on his shoulder and an IA2 rifle; 2) grenadier with an IA2 rifle
with underbarrel grenade launcher and bandolier of 40mm grenades;
3) mortar soldier carrying a mortar tube on his back and mortar shells in
a crate; 4) MANPADS soldier with an Igla anti-air missile launcher tube
on his shoulder. Exactly 4 soldiers.
```

### 2. Brasil — infantaria-c
Arquivo: `public/sprites/brasil/infantaria-c_sudeste.png`
```
[bloco de estilo] [frase sudeste]
Three Brazilian Army soldiers in green jungle camouflage. From left to
right: 1) commander officer with cap instead of helmet, radio backpack
with tall antenna, binoculars around the neck, IA2 rifle slung;
2) FPV drone operator with FPV goggles pushed up on the helmet, holding a
drone controller with both hands, small quadcopter drone on his backpack;
3) combat logistics soldier carrying a large ammunition crate with both
arms, IA2 rifle slung on the back, extra pouches and water canteen.
Exactly 3 soldiers.
```

### 3. Brasil — veículos
Arquivo: `public/sprites/brasil/veiculos_sudeste.png`
```
[bloco de estilo, versão veículos] [frase sudeste, versão veículos]
Four Brazilian Army armored vehicles in olive green with subtle camo,
realistic relative sizes, no crew outside, no dust, no smoke. From left
to right: 1) VBTP-MR Guarani 6x6 wheeled armored personnel carrier;
2) Guaicurus 4x4 light armored vehicle; 3) Centauro II 8x8 wheeled tank
destroyer with long 120mm cannon; 4) Leopard 1A5 main battle tank with
tracks and angular turret. Exactly 4 vehicles.
```

### 4. Rebeldes — infantaria-a + veículos
Arquivos: `public/sprites/rebeldes/infantaria-a_sudeste.png` e
`public/sprites/rebeldes/veiculos_sudeste.png`
```
[bloco de estilo] [frase sudeste]
Five irregular rebel fighters in mixed civilian and surplus military
clothes, earth tones, scarves and caps, no matching uniform. From left to
right: 1) rifleman with wooden-stock AK rifle; 2) RPG gunner with RPG-7
launcher on his shoulder; 3) anti-air fighter with old MANPADS tube on
his shoulder; 4) local militia man with AK rifle and civilian jacket;
5) FPV drone operator with goggles on his forehead holding a controller,
improvised drone on his backpack. Exactly 5 fighters.
```
```
[bloco de estilo, versão veículos] [frase sudeste, versão veículos]
One battered civilian pickup truck technical in dusty brown, heavy
machine gun mounted on a tripod in the truck bed, sandbags around the
gunner position, spare tire and crates in the bed, no driver visible.
Exactly 1 vehicle, centered.
```

### 5. EUA — infantaria-a / b / c + veículos
Arquivos: `public/sprites/eua/infantaria-a_sudeste.png` etc.
Uniforme/arma: `US Army soldiers in OCP multicam camouflage, tan plate
carriers, M4 rifles in flat dark earth tan, US flag patch`.
- a: `rifleman with M4; machine gunner with M249 SAW and ammo belt;
  sniper in ghillie suit with bolt-action sniper rifle; combat medic with
  red cross patches and large aid backpack; combat engineer with shovel
  on the backpack and mine detector. Exactly 5 soldiers.`
- b: `Javelin anti-tank soldier with launch tube; grenadier with M4 and
  M320 grenade launcher; mortar soldier with mortar tube on his back;
  Stinger MANPADS soldier. Exactly 4 soldiers.`
- c: `commander with radio backpack and antenna; FPV drone operator with
  goggles and controller; logistics soldier carrying an ammo crate.
  Exactly 3 soldiers.`
- veículos: `Stryker 8x8 ICV; Humvee recon with roof machine gun;
  M2 Bradley IFV with tracks and TOW launcher box; M1A2 Abrams main
  battle tank. Desert tan and olive mix. Exactly 4 vehicles.`

### 6. Rússia — infantaria-a / b / c + veículos
Uniforme/arma: `Russian Army soldiers in EMR digital flora green
camouflage, AK-12 rifles, Russian flag patch`.
- a: `rifleman with AK-12; machine gunner with PKP Pecheneg and ammo
  belt; sniper in ghillie suit; combat medic with red cross patches;
  combat engineer with shovel and mine detector. Exactly 5 soldiers.`
- b: `Kornet anti-tank soldier; grenadier with AK-12 and GP-25 grenade
  launcher; mortar soldier with tube on his back; Igla MANPADS soldier.
  Exactly 4 soldiers.`
- c: `commander with radio backpack; FPV drone operator with goggles
  and controller; logistics soldier carrying an ammo crate.
  Exactly 3 soldiers.`
- veículos: `BTR-82A 8x8 APC; Tigr 4x4 armored vehicle; Msta-S
  self-propelled howitzer with long barrel; T-90 main battle tank with
  explosive reactive armor blocks. Exactly 4 vehicles.`

### 7. China — infantaria-a / b / c + veículos
Uniforme/arma: `PLA soldiers in Type 21 starry-sky camouflage, QBZ-95
bullpup rifles, Chinese flag patch`.
- a: `rifleman with QBZ-95 bullpup; machine gunner with QBB-95 light
  machine gun; sniper in ghillie suit; combat medic with red cross
  patches; combat engineer with shovel and mine detector.
  Exactly 5 soldiers.`
- b: `HJ-12 anti-tank missile soldier; grenadier with QBZ-95 and
  grenade launcher; mortar soldier with tube on his back; FN-6 MANPADS
  soldier. Exactly 4 soldiers.`
- c: `commander with radio backpack; FPV drone operator with goggles
  and controller; logistics soldier carrying an ammo crate.
  Exactly 3 soldiers.`
- veículos: `ZBL-08 8x8 IFV; Dongfeng EQ2050 4x4 armored vehicle;
  PLZ-05 self-propelled howitzer; Type 99 main battle tank.
  Exactly 4 vehicles.`

## Depois do sudeste: demais direções

Mesmo prompt, trocando só a frase de direção e o sufixo do arquivo.
Ordem que mais rende: **leste → sul → nordeste → norte** (o espelho
cobre oeste/sudoeste/noroeste). Faça uma nação inteira por vez,
começando pelo Brasil.

## Lista exata de arquivos (fase sudeste = 18 arquivos)

```
public/sprites/brasil/infantaria-a_sudeste.png   ✅ já existe (sua folha)
public/sprites/brasil/infantaria-b_sudeste.png
public/sprites/brasil/infantaria-c_sudeste.png
public/sprites/brasil/veiculos_sudeste.png
public/sprites/rebeldes/infantaria-a_sudeste.png
public/sprites/rebeldes/veiculos_sudeste.png
public/sprites/eua/infantaria-a_sudeste.png
public/sprites/eua/infantaria-b_sudeste.png
public/sprites/eua/infantaria-c_sudeste.png
public/sprites/eua/veiculos_sudeste.png
public/sprites/russia/infantaria-a_sudeste.png
public/sprites/russia/infantaria-b_sudeste.png
public/sprites/russia/infantaria-c_sudeste.png
public/sprites/russia/veiculos_sudeste.png
public/sprites/china/infantaria-a_sudeste.png
public/sprites/china/infantaria-b_sudeste.png
public/sprites/china/infantaria-c_sudeste.png
public/sprites/china/veiculos_sudeste.png
```

Cada direção nova repete a lista trocando `_sudeste` por `_leste`,
`_sul`, `_nordeste`, `_norte` (18 por direção, 90 no total das 5
direções geradas; as outras 3 saem do espelho).

## O que o sprite substitui — e o que continua procedural

- Sprite entra nas ações normais: parado, andando, correndo, atirando,
  recarregando, entrando/saindo de prédio. Bob de marcha, respiração,
  agachar sob supressão, afundar na trincheira (corte no peito), faixa
  de time, flash de boca, sombra, badge e barras continuam do jogo.
- Continua procedural (a folha é pose de combate): cavar, construir,
  carregar caixa, arrastar ferido, rendido, caído. Veículo com sprite
  perde o giro fino da torre (a torre da folha é fixa no casco);
  fumaça de dano, passageiros e barra de HP continuam.
- Animação de verdade (pernas andando) só com folha de quadros por
  tipo — o recorte por grade já suporta arquivo avulso, mas o ciclo de
  marcha fica para uma rodada futura se você quiser gerar os quadros.

## Lote 3 integrado (16/12/2026)

- Lançadores/AA jogáveis: ASTROS II + Gepard (Brasil), HIMARS + Avenger
  (EUA), BM-21 Grad + Pantsir-S1 (Rússia), HQ-17 (China, folha de
  veículos) e picape ZU-23 rebelde guardando o centro. Folhas
  `lancadores_sudoeste.png` com célula abaixada/erguida; AA móvel mira
  aeronave e FPV antes de alvo terrestre. Variantes duplicadas das
  folhas ficaram de reserva fora do jogo.
- Infantaria-b (AT, granadeiro, morteiro, MANPADS) e infantaria-c
  (comandante, FPV, suprimento) das 4 nações em
  `infantaria-b_sudeste.png` / `infantaria-c_sudeste.png`.
- Rebelde sudeste próprio: AK, RPG, MANPADS e milícia novos; operador
  FPV rebelde ainda reaproveita a célula antiga (falta folha própria).
- Animação de cavar do fuzileiro brasileiro (`anim-cavar_sudeste.png`,
  4 quadros); outras nações/tipos seguem procedurais ao cavar.
- Faltas reais: lançador chinês (PHL) sem folha, direções além de
  sudeste/sudoeste para b/c e lançadores, rebelde nordeste novo e
  animação de cavar das outras nações.

## Lote 4 integrado (16/12/2026)

- Prédios da base com destruição (intacto ≥65% HP, danificado
  30–65%, destruído <30% como ruína visual): oficina (fábrica de
  veículos), pista/heliponto (aeródromo), QG Brasil (só Brasil;
  outras nações seguem procedurais), fazenda (celeiro), estação
  médica (hospital de campanha), fábrica de munição, galpão
  (depósito), posto MG (guarita) e base avançada (tanques de
  combustível). Radar e torre de rádio flanqueiam o QG brasileiro;
  casa de fazenda vira variante de metade das casas urbanas.
- Trincheira: tiles reta/curva/cruzamento, reta molhada e
  cruzamento/perfil alagado ligados ao nível de alagamento do
  segmento e às junções da rede.
- Colheitadeira vermelha na fazenda: parada (neutra), colhendo
  trigo, descarregando grão (estoque cheio); destruída guardada
  (colheitadeira ainda não tem HP próprio).
- Retroescavadeira militar camuflada: parada no pátio da oficina
  e cavando/erguendo/despejando em ciclo no canteiro de trincheira
  com trabalhador ativo.
- Faltas reais: QG das outras nações, radar/torre como prédio
  próprio, HP/destruição da colheitadeira e da retroescavadeira
  como unidade.

## Texturas de chão (16/12/2026)

- Pipeline em `src/game/textures.ts`: quadrado gira 45° e achata a
  altura pela metade (losango isométrico 2:1), pattern contínuo —
  estrada e rio pintados com textura, sem peças de encaixe.
- Grama pixel art recebida e aplicada sobre a base procedural
  (relevo/luz seguem por baixo); estrela do Gemini fora do recorte
  e bordas com blend p/ tile sem emenda.
- Slots preparados p/ quando chegarem (public/textures/<slot>.png
  + EMBEDDED_TEXTURES): grama-seca, terra-batida (estradas de
  terra), lama, lavoura (campos da fazenda), asfalto (vias
  pavimentadas) e agua-rio (canal do rio). Sem textura, procedural.
- spriteData dividido em A/B (push do conector estourava com 74
  folhas num arquivo só).

## Props + texturas restantes (16/12/2026)

- Props no mapa: ponte intacta sobre os decks (destruída guardada,
  ponte sem HP), cerca de madeira nos props de cerca, alambrado
  concertina nos segmentos de arame prontos, árvore/pinheiro,
  arbusto/capim alto e pedra grande/pedras por escala.
- Texturas restantes aplicadas no mesmo pipeline isométrico:
  grama seca em manchas, lama nas margens do rio, terra batida nas
  estradas de terra, asfalto nas pavimentadas, lavoura em fileiras
  nos campos e água azul-esverdeada no canal — pattern contínuo
  girado 45° e achatado pela metade, sem peças de encaixe.

## Caminhada + morte por nação (16/12/2026)

- Caminhada veio com 5 quadros: em loop de 5 a passada larga (0 e
  3) repetia em intervalos 3+2 e mancava. Loop de 4 [0,1,3,4]
  (passada, passagem, passada oposta, passagem) nas 4 nações,
  altura igualada entre folhas (China veio menor).
- Morte 5 quadros por nação: queda animada em ~0,9 s e corpo fica
  no chão no último quadro (deathTime no soldado). Rebelde sem
  folha de morte.
- Lama tratada: poças menores e discretas (blur + contraste -55%)
  e alpha/escala menores no bake, sem denunciar repetição.

## Atirar + cobertura por nação (16/12/2026)

- Atirar 4 quadros normalizados (mira, clarão, recuo/fumaça,
  volta) nas 4 nações, com clarão procedural, cápsula ejetada e
  fumaça no renderer por cima da folha.
- Cobertura 4 quadros (agachado, levanta, atira, volta agachado):
  fuzileiro em cobertura/agachado fica no quadro 0, levanta quando
  o cooldown fecha, clarão no tiro e volta em seguida.

## Rastejar + granada + pular obstáculo por nação (16/12/2026)

- Rastejar 4 quadros (de bruços alternando braços/pernas): fuzileiro
  sob supressão forte (>0,55) em movimento rasteja; supressão extrema
  (>0,75) fora de cobertura fica deitado mesmo parado. Folha russa
  tinha 5 figuras em 2 fileiras e a dos EUA 1 em pé + 6 deitados —
  escolhidos 4 deitados por nação, altura igualada.
- Granada 5 quadros (pino, braço atrás, arremesso, braço à frente,
  volta): granadeiro arremessa a cada disparo em arco; fuzileiro de
  perto (<175) troca o tiro por granada de mão em arco de vez em
  quando (cooldown 16–30 s, splash 40), sem clarão de boca.
- Pular obstáculo 5 quadros (correndo, mão apoiada, pernas de lado,
  aterrissando, em pé; sem obstáculo desenhado): cruzar a borda da
  trincheira em movimento ou entrar no arame dispara o pulo, com
  arco de ~11 unidades sobre a linha dos pés no renderer.
- Duplicatas jpg de cobertura deste lote ficaram fora. Rebelde sem
  essas folhas (fallback atual).

## Isométrico semirrealista (16/12/2026, itens 2–7)
- Camada única ordenada pela base sul (y): props, ponte, prédios urbanos/militares, civis, tráfego, animais, esquadrões, destroços, veículos e árvores desenham na mesma profundidade.
- Escala: soldado visual 46, veículo e árvore maiores, câmera inicial 0,8 (perto p/ combate; afastar p/ planejar).
- Chão sem manchas/faixas diagonais fortes; névoa uniforme com borda suave; estrada com textura iso estendida até ligar, sem terminar no campo.
- Sombra só elipse pequena transparente na base. Cruz do médico verde (procedural, badge e selo sobre a folha).
- Sem imagem própria: apartamento (mercado iso provisório), praça (árvore iso), QG de EUA/Rússia/China/rebelde (depósito iso), bunker AA (guarita iso), carro civil/moto, caminhão de suprimento, barricada/caixas/poste/palmeira/civil/animal/ave (procedural 3/4), interior guarnecido/obra, C-17/Il-76/Y-20/AWACS/A-50/KJ-500, lançador chinês PHL e direções/animações faltantes já listadas acima.
