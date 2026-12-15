# RTS BRASILEIRO NO ROBLOX — ARQUIVO ÚNICO PARA O AI STUDIO
Atualizado em 15/12/2026 pela Muse, orquestradora/conferente. David é o dono: testa e decide. Você, IA que lê isto, é executor de código: trabalhe um bloco por vez, pare no fim de cada bloco e entregue relatório em texto. Não avance de fase sem aprovação da Muse/David.

## Como usar este arquivo no AI Studio
- Este arquivo é o contexto completo do projeto. Leia inteiro antes de codar.
- Código do jogo vive no PC do David em `D:\Meu rts brasileiro\`, sincronizado por Rojo. Você entrega código e relatório em texto para o David colar/aplicar; ele testa no Studio e manda prints para a Muse conferir.
- Nunca pedir nem aceitar UAC/administrador. Nunca instalar nada sem o David mandar. Nunca pedir senha ou chave de API.
- Clean-room do Defilade: nada de extrair/copiar assets, código, mapa ou nomes de outro jogo. Só comportamento observado, implementação própria.
- Arquitetura: servidor simula dados, cliente renderiza por CFrame. Nenhum Humanoid por soldado. Cada soldado pensa por si (cobertura, resgate, moral, reposicionar); civil é simples/visual. Alvo: 300–600 soldados vivos somando os lados, PC primeiro, celular simples depois.
- Relatório honesto: declare o que não deu para testar em vez de fingir que testou. Número estimado não é medição.
- Banco de modelos é free primeiro. Modelo da Loja do Criador só sem script, dentro do orçamento de triângulos, testado isolado e aprovado pela Muse antes de entrar. Kimi 3D Make foi descartado por ser pago.

## O jogo (resumo fechado com o David)
RTS moderno single player no Roblox, identidade brasileira, inspirado no Defilade. Guerra aberta entre três cidades: jogador, IA inimiga e neutra no meio defendida por rebeldes guerrilheiros com antiaérea. Fazenda mecanizada é o supply físico: colheitadeira colhe, caminhão leva ao galpão, comboio é alvo. Cadeia fazenda → alimento → fábrica de munição → supply; combustível chega +15/min; supply da nação pago com teto e comboio emboscável é desenho futuro.
Abertura com construção e reconhecimento sob névoa de guerra. Mapa fixo 5x (cidades a 3800 studs, limites ±5200/±3000), miolo urbano procedural, lado de nascimento aleatório, ruas principais transitáveis.
4 facções jogáveis: Brasil, EUA, Rússia e China, cada uma com frota e doutrina. Brasil: Guarani 6x6 anfíbio levando 1 esquadrão de 10, Centauro II, Guaicurus, Leopard 1A5, M113. Ar como call-in com custo/recarga e antiaérea obrigatória: Super Tucano, Gripen, KC-390, E-99, Caracal/Black Hawk, Esquilo.
Esquadrões: Fuzileiros (5 + médico + sniper + rocket + 2 MG), Recon (3 snipers + 2 FPV), Comandante e operações especiais, Morteiros (3+3+4), Engenharia. Embarcar/desembarcar é mecânica central. Guarnecer prédio/trincheira; retroescavadeira; médico resgata ferido.
IA inimiga em duas camadas e adaptativa: lembra hábitos, ataca base vazia e guarnição sozinha com superioridade, faz finta, caça antiaérea antes de chamar avião. Dificuldade é inteligência, sem trapaça.
Sistemas aprovados: progressão por prédio (quartel, fábrica, oficina, heliponto, pista, centro de comando), veterania, ordens finas, civis trabalhando e virando milícia, filosofia de comando, diplomacia rebelde, clima/noite, tickets e pontos A/B/C. Ondas é modo separado.
Régua visual alta, um pouco abaixo do Defilade. Soldados, armas e prédios realistas, sem neve nem fumaça volumétrica. Refinamento de cerca de 4 semanas, sem pressa de publicar. Menu inicial com capa anotado para a Fase 6.

## Estado real em 15/12/2026 (não confundir com o plano antigo abaixo)
- Fase 1 fechada: mapa 5x, esquadrão de 10 sem Humanoid, rebeldes reagindo no raio, estresse medido a 300 (render 6,16 ms, servidor 0,29 ms; FPS do Studio é teto, celular não testado).
- Fase 2 fechada: vida/dano/cobertura, médico/resgate/moral, guarnecer prédio, posturas e ordens finas. Ressalvas: trincheira física e telhado transparente visual pendentes; DebugScenario é só Studio e sai antes de publicar.
- Fase 3 quase fechada: Sistema 1 fazenda/supply físico aprovado; Sistema 2 quartel/recrutamento aprovado (estresse a 300: render 6,80 ms, servidor 0,55 ms); Sistema 3 fábrica de munição aprovado com ressalva (render 7,52 ms a 300); Sistema 4 combustível e placement com fundação nivelada aguardando o teste final do David (oficina antes da fábrica com supply 300 para provar recusa por pré-requisito, depois fábrica e oficina, estresse remedido).
- HUD novo unificado com abas Obras/Tropas/Munição/Fazenda, cards com custo/tempo/bloqueio e placement com fantasma. Cancelar placement é botão direito; Esc abre o menu do Roblox.
- Soldado novo de 9 peças (pernas, torso, cinto, cabeça, capacete, braços, arma, anel, vida, balão) e prédios compostos com canteiro de obras já relatados pelo executor, aguardando conferência final nos prints do David.
- Conta de desenvolvimento atual: yourRTSBrasileiro2 (a antiga yourRTSBrasileiro está em trava de segurança). Código vive local via Rojo; nada aprovado se perde por causa de conta.
- Fluxo vigente: executor implementa o grosso e para, sem playtest inventado; David testa com roteiro da Muse e manda prints; Muse confere item a item e aprova com ressalvas explícitas.

## Módulos que a Muse já escreveu (15/12/2026, na pasta do Drive e para copiar ao PC)
- `Faccoes.luau` → `src/shared/`: 4 facções + rebeldes com doutrina, cores, veículos (custo, tempo, HP, velocidade, capacidade, anfíbio, combustível, arma) e aeronaves de call-in; composição dos esquadrões do MVP.
- `ModelosVeiculos.luau` → `src/client/`: construtor procedural de veículos e aeronaves por peças simples, sem asset da Loja e sem script.
- `ModelosCidade.luau` → `src/client/`: casa térrea brasileira em 5 cores, apartamento baixo com loja e sacadas, mercado, escola, posto de saúde, igreja, praça, árvore, palmeira, poste, carro, e estados inteiro/danificado/ruína no mesmo footprint.
- `ModelosDefesa.luau` → `src/client/`: trincheira ligável, bunker, outpost de metralhadora, barricada rebelde, torre de vigia, heliponto e pista.

## Patch de polimento 1 (próxima execução, nesta ordem)
1. Bug da fábrica não confirmar + motivo da recusa aparecendo junto do fantasma (fora do raio, área ocupada, terreno). Vermelho sem motivo não é aceito.
2. Soldado andando por código (pernas/braços com seno no CFrame, sem Humanoid), mochila e colete, variação leve de cor/altura, anel de seleção redondo e fino, barra de vida só quando ferido ou selecionado, sombra suave.
3. Saída do quartel em formação até o rally, em vez de nascer pronto ao lado do prédio.
4. Canteiro completo, prédio subindo em estágios de 25/50/75%, fundação com borda/calçada e marcação da porta.
5. Fazenda viva só no visual: carga visível na carroceria e poeira, sem mudar economia.
Fora do patch: civis e entrar/sair de prédios (Fase 6), trincheira/bunker/outpost como sistema (engenharia da Fase 4), construtor obrigatório e caminhão de munição logístico (decisões de desenho pendentes), kit de prédios da cidade (bloco visual seguinte).

## Depois do patch, nesta ordem
1. Fechar Sistema 4/Fase 3 com o teste do David e estresse remedido.
2. Integrar facções: oficina produzindo Guarani, embarcar/desembarcar 1 esquadrão, combustível do veículo, arma do veículo, seleção de facção.
3. Bloco visual da cidade com ModelosCidade e ModelosDefesa, aposentando as caixas azuis.
4. Fase 4 completa (veículos e ar), Fase 5 (IA comandante adaptativa e diplomacia), Fase 6 (partida completa: menu com capa, tickets A/B/C, clima/noite, veterania, resultado).
Critério de pronto do MVP: David joga uma partida inteira de 25–40 min sem travar, entende por que ganhou/perdeu e quer jogar outra; 300 soldados vivos sem derrubar o FPS.

## Orçamentos visuais (tetos, não metas)
Soldado 1.500–3.000 triângulos; prop 300–1.500; casa 3.000–6.000; apartamento 6.000–10.000; colheitadeira/caminhão 5.000–9.000; Guarani/Guaicurus/M113 8.000–14.000; Centauro/Leopard 10.000–16.000; aeronave 8.000–15.000; teto Roblox 20.000 por mesh; textura 512–1024 quando houver.

---
# ANEXO 1 — PLANO ORIGINAL + PACK (14/12/2026, histórico; o estado real acima manda)
# COLE ISTO INTEIRO NO OPENCODE — plano + pack visual (arquivo único)

## ORDEM DE EXECUÇÃO — não pular
1. Execute SÓ o Bloco 1C descrito no plano abaixo (rebeldes sem combate + estresse 100/200/300 com FPS médio de 10s). Pare e entregue o relatório em texto.
2. O pack de referências visuais no fim deste arquivo é só referência guardada para a fase visual. NÃO gere, importe nem peça modelos agora, e não mude código por causa dele. Modelo nenhum entra antes do resultado do FPS com 300 soldados e da aprovação da Muse.
3. Se algo do 1C já existir na pasta da sessão que travou na compactação, confira e reporte o estado em 5 linhas antes de codar. Não duplique.

---

# PLANO COMPLETO — Meu RTS brasileiro (para colar no OpenCode / Kimi)

Você é o executor de código deste projeto no OpenCode. A Muse é a orquestradora/conferente: ela aprova cada bloco antes do próximo. O David é o dono: testa e decide. Trabalhe um bloco por vez, pare no fim de cada bloco e entregue relatório. Não avance de fase sem aprovação registrada nesta conversa.

## Regras que nunca quebram
- Pasta do jogo: `D:\Meu rts brasileiro\`. Leia `AGENTS.md`, `MVP_COMPLETO.md`, `PLANO_JOGO_REAL.md`, `ORQUESTRACAO_VISUAL.md` e `GDD_CONSOLIDADO.md` na pasta antes de codar. Se algum faltar, pare e avise qual.
- Edição só nos arquivos da pasta, sincronizados por Rojo. MCP do Roblox Studio é só para inspecionar, playtestar e capturar tela/console. Nunca editar, salvar ou publicar pelo MCP.
- Backup com timestamp antes de editar qualquer arquivo existente. Um sistema por vez.
- Nunca pedir nem aceitar UAC/administrador. Nunca instalar nada sem o David mandar.
- Relatório em texto, sem anexar imagem. Declare o que não deu para testar em vez de fingir que testou.
- Clean-room do Defilade: nada de extrair/copiar assets, código, mapa ou nomes da demo. Só comportamento observado, implementação própria.
- Arquitetura: servidor simula dados, cliente renderiza por CFrame. Nenhum Humanoid por soldado. Cada soldado pensa por si (cobertura, resgate, moral, reposicionar); civil é simples/visual. Alvo: 300–600 soldados vivos somando os lados, testado em celular simples.

## O jogo (resumo fechado com o David)
RTS moderno single player no Roblox, inspirado no Defilade mas com identidade brasileira. Guerra aberta entre três cidades: a do jogador, a da IA inimiga e uma neutra no meio defendida por rebeldes guerrilheiros com antiaérea. Fazenda mecanizada é o supply físico: colheitadeira colhe, caminhão leva ao galpão, comboio é alvo. Cadeia: fazenda → alimento → fábrica de munição → supply no quartel; combustível chega por minuto; dá para chamar supply da nação pagando mais, com teto e comboio emboscável.
Abertura: construir + reconhecer sob névoa de guerra; os dois lados exploram, ninguém nasce sabendo. Mapa fixo, miolo urbano procedural (casas/apartamentos aleatórios, lado de nascimento aleatório), ruas principais sempre transitáveis.
4 facções jogáveis: Brasil, EUA, Rússia, China, cada uma com frota e doutrina próprias. Brasil: Guarani 6x6 anfíbio (leva 1 esquadrão de 10), Centauro II 8x8, Guaicurus 4x4, Leopard 1A5/M60, M113. Ar como call-in com custo/recarga e counter antiaéreo obrigatório: Super Tucano, Gripen, KC-390 (supply de paraquedas), E-99 (radar), Caracal/Black Hawk, Esquilo.
Esquadrões iniciais: Fuzileiros (5 fuzileiros, 1 médico, 1 sniper, 1 rocket, 2 metralhadoras), Recon (3 snipers + 2 FPV), Comandante + operações especiais, Morteiros (3 morteiro, 3 granadeiros, 4 proteção), Engenharia. Embarcar/desembarcar é mecânica central. Guarnecer prédio/trincheira por ordem; soldado cava trincheira na mão, retroescavadeira cava rápido. Médico resgata ferido; estação médica busca no campo.
IA inimiga em duas camadas (comandante + soldado), adaptativa: lembra hábitos do jogador, ataca base vazia e guarnição sozinha com superioridade local, finta, caça antiaérea antes de chamar avião. Dificuldade = inteligência, sem trapaça, sem visão total.
Sistemas aprovados: progressão por prédio (quartel→infantaria, oficina→veículos, heliponto→helicópteros, pista→aviões, centro de comando→tanque pesado/artilharia/ar estratégico), veterania, ordens finas (posturas, atacar-movendo, foco de fogo, fumaça, supressão, disciplina sem execução gráfica), civis que trabalham e viram milícia fora da cidade, filosofia de comando (tirano/econômico/tático/humanitário, com consequências), diplomacia com rebeldes, clima e noite. Tickets e pontos A/B/C. Modo ondas é modo separado, depois.
Régua visual: esforço máximo para jogo lindo, um pouco mais reduzido que o Defilade; soldados/armas/prédios realistas, sem neve nem fumaça volumétrica. Orçamento de triângulos por modelo em `ORQUESTRACAO_VISUAL.md` (teto Roblox: 20.000/mesh). IA visual gera modelos; a Muse confere antes de entrar.

## Estado atual (14/12/2026)
- Setup pronto: Roblox Studio logado (yourRTSBrasileiro), Rojo 7.7.1 via Rokit com plugin, `AGENTS.md` na pasta.
- Bloco 1A APROVADO: mapa 5x (cidades a 3800 studs, limites ±5200/±3000), 3 cidades, 3 fazendas, câmera isométrica WASD/setas/borda/zoom ancorado. `build/fase1a.rbxlx`.
- Bloco 1B APROVADO (teste via MCP): esquadrão de 10 (`UnitTypes`, `GroundLevel`, `SquadService` snapshot 20 Hz, `SquadRenderer` CFrame sem Humanoid, `SelectionController` clique+caixa+botão direito), `build/fase1b.rbxlx`. Seleção 1 e 10 OK, marcha ~77 studs/s, subida na praça confirmada pelo Y do torso, zoom com travas. Ressalvas: chegada final dos últimos 88 studs não re-medida; 3 avisos de asset interno do Studio.
- A sessão anterior travou na compactação durante o 1C: confira o que já existe do 1C na pasta antes de codar e reporte o estado em 5 linhas. Não duplique nem refaça o que já estiver pronto e íntegro.

## Bloco atual: 1C (executar agora, parar no fim)
1. Rebeldes simples na cidade neutra: reagem só dentro do raio de detecção, voltam ao posto quando o alvo sai. Sem combate ainda (dano/tiro é Fase 2).
2. Teste de estresse: 100, 200 e 300 soldados vivos somando todos os lados, pelo mesmo caminho do jogo real (servidor simula, snapshot, cliente renderiza). FPS médio de 10 segundos medido em cada degrau, com enquadramento anotado. Se cair abaixo de 30 FPS, nomeie o gargalo (simulação, snapshot ou render) com evidência antes de otimizar qualquer coisa.
3. Playtest pelo MCP capturando Output; relatório em texto com medições, declarações do que não foi testado e pendências. Pare antes da Fase 2.

## Fases seguintes (só com aprovação da Muse/David, uma por vez)
- Fase 2 — Soldado vivo: cobertura sob fogo, resgate do médico, moral/recuo, guarnecer prédio/trincheira, posturas e ordens finas.
- Fase 3 — Economia e construção: fazenda→fábrica→supply físico com colheitadeira/caminhão, combustível, progressão por prédio, civis trabalhando.
- Fase 4 — Veículos e ar: Guarani transportando esquadrão, Guaicurus, Centauro, Leopard, call-ins aéreos e antiaérea.
- Fase 5 — IA comandante adaptativa e diplomacia rebelde.
- Fase 6 — Partida completa: menu, facções, cidade procedural, filosofia de comando, clima/noite, tickets/pontos, tela de resultado.

## Critério de pronto do MVP
David joga uma partida inteira de 25–40 min sem travar, entende por que ganhou/perdeu e quer jogar outra. 300 soldados vivos sem derrubar o FPS em celular simples.


---

# ANEXO GUARDADO — PACK DE REFERÊNCIAS VISUAIS (só referência, não executar agora)

# PACK DE REFERÊNCIAS VISUAIS — Meu RTS brasileiro
Para colar junto do plano no OpenCode/Kimi e para a IA visual. Referência é de estilo, forma, cor e proporção — nada de copiar asset, textura ou modelo de outro jogo (clean-room). Cada item tem orçamento de triângulos: modelo acima do orçamento não entra, mesmo se estiver lindo. Teto do Roblox: 20.000 triângulos por mesh. Textura 512–1024.

## Personagens (1.500–3.000 triângulos cada; serão 300 vivos)
- Fuzileiro brasileiro: capacete, colete, mochila, camuflagem verde-oliva, fuzil. Referência de equipamento: https://jubileusul.org.br/wp-content/uploads/2018/11/Opera%C3%A7%C3%A3o-do-Ex%C3%A7rcito-na-Interven%C3%A7%C3%A3o-Federal-foto-Noah-Friedman-Rudovsky-Ag%C3%AAncia-P%C3%BAblica_4-1-1-1024x683.jpg
- Variações por função, mesmo corpo base: médico (colete branco, cruz vermelha), sniper (luneta, camuflagem mais escura), rocket (tubo no ombro), metralhadora (bipé, caixa de munição), engenharia (ferramenta, capacete de obra militar), comandante (rádio, binóculo), rebelde (roupa civil misturada, bandana, fuzil velho), civil (roupa comum, sem arma).
- Prompt padrão: "low-poly game soldier, Brazilian army style, olive camouflage, helmet, vest, backpack, rifle, clean stylized realism, readable silhouette from high RTS camera, 2000 triangles, single texture 512"

## Veículos terrestres
- Guarani VBTP-MSR 6x6 anfíbio (8.000–14.000): https://www.forte.jor.br/wp-content/uploads/2018/07/VBTP-Guarani-e1580934000768.jpeg e https://dezeroacem.com.br/wp-content/uploads/2015/07/VBTP-Guarani-blindado-exercito-brasileiro-brasil-Iveco-militar.jpg
- Leopard 1A5 BR (10.000–16.000): https://vidamilitar.com.br/wp-content/uploads/2024/12/KMW_LEOPARD_1A5_BR_CAIAFA-1024x650-2.jpg
- Centauro II 8x8, Guaicurus 4x4, M113 BR (8.000–16.000 conforme o tipo): buscar pelo nome + "exercito brasileiro", foto de perfil 3/4, sem gente na frente.
- Colheitadeira + caminhão de supply (5.000–9.000 cada): https://www.comprerural.com/wp-content/uploads/2025/01/colheitadeira-descarregando-soja-no-caminhao-fotao-2.jpg
- Retroescavadeira (5.000–9.000): https://maquinas.brasifmaquinas.com.br/retroescavadeira
- Prompt padrão: "low-poly military vehicle game asset, Brazilian army camouflage green and tan, clean stylized realism, readable from high RTS camera, wheels separate for rotation, under 12000 triangles, single texture 1024"

## Aeronaves (8.000–15.000; são call-in, poucos por vez)
- Super Tucano A-29: https://forcaaerea.com.br/wp-content/uploads/2020/09/A29_A-29_SUPER_TUCANO-1024x655.jpg
- Caracal H-36: https://tecnodefesa.com.br/wp-content/uploads/2016/10/H-36-Caracal-scaled-1.jpg
- Gripen F-39, KC-390, E-99, Esquilo H-50: buscar pelo nome + "FAB", foto lateral limpa.

## Casas e apartamentos (modular; cidade é procedural)
- Casa brasileira térrea com telha (3.000–6.000): telhado de duas águas, caixa d'água, antena, muro baixo, cores variadas (amarelo, azul, branco, verde). Referência de clima: https://img.myloview.se/affischer/houses-in-the-rural-countryside-of-brazil-700-396943527.jpg
- Apartamento baixo 3–4 andares (6.000–10.000): sacadas, janela com moldura, caixa d'água no topo, loja no térreo com marquise e placa genérica.
- 3 estados por prédio: inteiro, danificado (fumaça, janela quebrada), ruína (escombro). Mesmo footprint nos três.
- Prompt padrão: "low-poly Brazilian small-town house game asset, clay tile roof, water tank on roof, antenna, colorful walls, clean stylized realism, modular footprint, under 5000 triangles, single texture 512"

## Instalações militares e da cidade
- Quartel/centro de comando (6.000–10.000): https://www.folhadestra.com/wp-content/uploads/2025/06/Quartel-general-do-Exercito-Brasileiro-em-Brasilia.jpeg
- Oficina, heliponto, pista de pouso, fábrica de munição, estação médica, galpão de supply, torre de vigia, trincheira, barricada, saco de areia (300–6.000 conforme o tamanho).
- Mercado, escola, posto de saúde, praça com fonte/banco, posto de gasolina, igreja pequena: identidade de cidade brasileira do interior.
- Props (300–1.500): poste com fio, carro estacionado, carro destruído, caixa d'água, árvore de copa larga, palmeira, placa de rua, tambor, caixa de munição.

## Bioma e luz
- Verde brasileiro, terra vermelha, estrada de terra com sulco, rio com ponte, fazenda com canteiros. Sem neve, sem deserto, sem fumaça volumétrica. Luz de fim de tarde, sombra longa, traçante e poeira como efeito barato que vende a guerra.

## Conferência antes de entrar no jogo (Muse)
Triângulos dentro do orçamento, textura no tamanho, silhueta legível da câmera alta, rodas/hélice separadas quando gira, footprint modular nos prédios, nada copiado de outro jogo.


---

# LISTA DE COMPARAÇÃO — pack visual (marcar o que já tem / falta)
Personagens: [ ] fuzileiro [ ] médico [ ] sniper [ ] rocket [ ] metralhadora [ ] engenharia [ ] comandante [ ] rebelde [ ] civil
Veículos: [ ] Guarani [ ] Centauro [ ] Guaicurus [ ] Leopard [ ] M113 [ ] colheitadeira [ ] caminhão supply [ ] retroescavadeira
Aeronaves: [ ] Super Tucano [ ] Gripen [ ] KC-390 [ ] E-99 [ ] Caracal [ ] Esquilo
Prédios: [ ] casa térrea x3 cores [ ] apartamento baixo [ ] mercado [ ] escola [ ] posto de saúde [ ] igreja [ ] praça
Instalações: [ ] quartel/centro de comando [ ] oficina [ ] heliponto [ ] pista [ ] fábrica de munição [ ] estação médica [ ] galpão [ ] torre [ ] trincheira/barricada
Props: [ ] poste [ ] carro [ ] carro destruído [ ] caixa d'água [ ] árvore [ ] palmeira [ ] placa [ ] tambor/caixa
Estados: [ ] prédio inteiro/danificado/ruína com mesmo footprint
Orçamentos: soldado 1.500–3.000 | prop 300–1.500 | casa 3.000–6.000 | apartamento 6.000–10.000 | colheitadeira/caminhão 5.000–9.000 | Guarani/Guaicurus/M113 8.000–14.000 | Centauro/Leopard 10.000–16.000 | aeronave 8.000–15.000 | teto Roblox 20.000/mesh

## Outras 3 nações (mesmos orçamentos; silhueta e cor mudam, função equivalente)
### EUA — precisão e ar (verde-oliva escuro/areia, equipamento limpo e tecnológico)
- Soldado: capacete com óculos de visão noturna levantado, colete modular, fuzil com mira óptica.
- Abrams (tanque, 10.000–16.000): https://i.pinimg.com/474x/e1/b4/36/e1b436ceb2c936c00518b62e808ea418.jpg
- Bradley (transporte/IFV, 8.000–14.000): https://www.twz.com/wp-content/uploads/images-by-url-twz/content/2020/01/bradley-top.jpg
- Stryker 8x8, Humvee (recon leve): buscar pelo nome + "US Army", foto 3/4 limpa.
- Apache (8.000–15.000): https://www.twz.com/wp-content/uploads/2025/10/AH64-Apache.jpg?w=1234&h=694
- A-10/F-16 (ataque), C-17 (supply aéreo), HIMARS (artilharia de mísseis): buscar pelo nome + "US Air Force/US Army".
### Rússia — massa e artilharia (verde escuro, blindado baixo e angular)
- Soldado: capacete arredondado, colete volumoso, fuzil estilo AK.
- T-90 (tanque, 10.000–16.000): https://gpeople-russia.ru/document/weapons/2013/t90/2_big.jpg
- BMP/BTR (transporte, 8.000–14.000): https://s-media-cache-ak0.pinimg.com/originals/28/86/1f/28861f9ea811b2d6c2c25c884d9a2d9e.jpg
- Tigr (recon leve), artilharia pesada rebocada/autopropulsada: buscar pelo nome + "Russian army".
- Ka-52 (8.000–15.000): https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgYGvr4BkEiAkWZvzxR7Qfcgsd0jAR2KbArmJm7-UsENM1RRgqX1diQ4V63qGQFBjlpS949Y7IY2dK806rJPeSDu_ZmEz3kHBgxcYkpfMhu90fxFiMZAX3zdLCmrrnsqOAmdRbvTPiNHNY/s640/Ka-52-2.jpg
- Mi-8 (transporte), Su-25/Su-35 (ataque), Il-76 (supply aéreo): buscar pelo nome + "Russian air force".
### China — drones e logística (camuflagem digital verde, visual moderno e limpo)
- Soldado: capacete moderno, colete leve, fuzil bullpup, operador de drone com tablet/mochila de FPV.
- Type 99 (tanque, 10.000–16.000): https://www.19fortyfive.com/wp-content/uploads/2021/11/Type-99-Tank.jpg
- ZBL-08 8x8 (transporte, 8.000–14.000): buscar "ZBL-08 PLA" foto 3/4 limpa.
- Viatura Dongfeng (recon leve), enxame de FPV barato (drone pequeno, 300–800 triângulos, muitos por vez).
- Z-10 (8.000–15.000): https://media.globalmilitary.net/world/images/models/aircraft/photo/z10.webp
- Z-20 (transporte), J-10/J-16 (ataque), Y-20 (supply aéreo): buscar pelo nome + "PLA air force".

## Rebeldes da cidade neutra (guerrilha; 1.500–3.000 por soldado)
- Visual: roupa civil misturada com peça militar, bandana/boné, colete simples, fuzil velho estilo AK, RPG nas costas de um deles, operador de antiaérea portátil (MANPADS) com tubo no ombro. Nada de uniforme completo: cada rebelde um pouco diferente (cor de camisa/calça variando).
- Referência de clima: https://cdn.i-scmp.com/sites/default/files/d8/images/methode/2021/02/02/8a0321e2-6530-11eb-bc00-908c10a5850a_image_hires_174116.jpg
- Props rebeldes (300–1.500): picape civil com metralhadora na caçamba (technical), barricada de pneu e tambor, mina terrestre, bandeira improvisada no prédio principal, moto de mensageiro.
- Prompt: "low-poly guerrilla fighter game asset, mixed civilian clothes with military vest, bandana, old rifle, varied colors, readable silhouette from high RTS camera, 2000 triangles, single texture 512"

---
# ANEXO 2 — PACK DE REFERÊNCIAS VISUAIS (arquivo original)
# PACK DE REFERÊNCIAS VISUAIS — Meu RTS brasileiro
Para colar junto do plano no OpenCode/Kimi e para a IA visual. Referência é de estilo, forma, cor e proporção — nada de copiar asset, textura ou modelo de outro jogo (clean-room). Cada item tem orçamento de triângulos: modelo acima do orçamento não entra, mesmo se estiver lindo. Teto do Roblox: 20.000 triângulos por mesh. Textura 512–1024.

## Personagens (1.500–3.000 triângulos cada; serão 300 vivos)
- Fuzileiro brasileiro: capacete, colete, mochila, camuflagem verde-oliva, fuzil. Referência de equipamento: https://jubileusul.org.br/wp-content/uploads/2018/11/Opera%C3%A7%C3%A3o-do-Ex%C3%A7rcito-na-Interven%C3%A7%C3%A3o-Federal-foto-Noah-Friedman-Rudovsky-Ag%C3%AAncia-P%C3%BAblica_4-1-1-1024x683.jpg
- Variações por função, mesmo corpo base: médico (colete branco, cruz vermelha), sniper (luneta, camuflagem mais escura), rocket (tubo no ombro), metralhadora (bipé, caixa de munição), engenharia (ferramenta, capacete de obra militar), comandante (rádio, binóculo), rebelde (roupa civil misturada, bandana, fuzil velho), civil (roupa comum, sem arma).
- Prompt padrão: "low-poly game soldier, Brazilian army style, olive camouflage, helmet, vest, backpack, rifle, clean stylized realism, readable silhouette from high RTS camera, 2000 triangles, single texture 512"

## Veículos terrestres
- Guarani VBTP-MSR 6x6 anfíbio (8.000–14.000): https://www.forte.jor.br/wp-content/uploads/2018/07/VBTP-Guarani-e1580934000768.jpeg e https://dezeroacem.com.br/wp-content/uploads/2015/07/VBTP-Guarani-blindado-exercito-brasileiro-brasil-Iveco-militar.jpg
- Leopard 1A5 BR (10.000–16.000): https://vidamilitar.com.br/wp-content/uploads/2024/12/KMW_LEOPARD_1A5_BR_CAIAFA-1024x650-2.jpg
- Centauro II 8x8, Guaicurus 4x4, M113 BR (8.000–16.000 conforme o tipo): buscar pelo nome + "exercito brasileiro", foto de perfil 3/4, sem gente na frente.
- Colheitadeira + caminhão de supply (5.000–9.000 cada): https://www.comprerural.com/wp-content/uploads/2025/01/colheitadeira-descarregando-soja-no-caminhao-fotao-2.jpg
- Retroescavadeira (5.000–9.000): https://maquinas.brasifmaquinas.com.br/retroescavadeira
- Prompt padrão: "low-poly military vehicle game asset, Brazilian army camouflage green and tan, clean stylized realism, readable from high RTS camera, wheels separate for rotation, under 12000 triangles, single texture 1024"

## Aeronaves (8.000–15.000; são call-in, poucos por vez)
- Super Tucano A-29: https://forcaaerea.com.br/wp-content/uploads/2020/09/A29_A-29_SUPER_TUCANO-1024x655.jpg
- Caracal H-36: https://tecnodefesa.com.br/wp-content/uploads/2016/10/H-36-Caracal-scaled-1.jpg
- Gripen F-39, KC-390, E-99, Esquilo H-50: buscar pelo nome + "FAB", foto lateral limpa.

## Casas e apartamentos (modular; cidade é procedural)
- Casa brasileira térrea com telha (3.000–6.000): telhado de duas águas, caixa d'água, antena, muro baixo, cores variadas (amarelo, azul, branco, verde). Referência de clima: https://img.myloview.se/affischer/houses-in-the-rural-countryside-of-brazil-700-396943527.jpg
- Apartamento baixo 3–4 andares (6.000–10.000): sacadas, janela com moldura, caixa d'água no topo, loja no térreo com marquise e placa genérica.
- 3 estados por prédio: inteiro, danificado (fumaça, janela quebrada), ruína (escombro). Mesmo footprint nos três.
- Prompt padrão: "low-poly Brazilian small-town house game asset, clay tile roof, water tank on roof, antenna, colorful walls, clean stylized realism, modular footprint, under 5000 triangles, single texture 512"

## Instalações militares e da cidade
- Quartel/centro de comando (6.000–10.000): https://www.folhadestra.com/wp-content/uploads/2025/06/Quartel-general-do-Exercito-Brasileiro-em-Brasilia.jpeg
- Oficina, heliponto, pista de pouso, fábrica de munição, estação médica, galpão de supply, torre de vigia, trincheira, barricada, saco de areia (300–6.000 conforme o tamanho).
- Mercado, escola, posto de saúde, praça com fonte/banco, posto de gasolina, igreja pequena: identidade de cidade brasileira do interior.
- Props (300–1.500): poste com fio, carro estacionado, carro destruído, caixa d'água, árvore de copa larga, palmeira, placa de rua, tambor, caixa de munição.

## Bioma e luz
- Verde brasileiro, terra vermelha, estrada de terra com sulco, rio com ponte, fazenda com canteiros. Sem neve, sem deserto, sem fumaça volumétrica. Luz de fim de tarde, sombra longa, traçante e poeira como efeito barato que vende a guerra.

## Conferência antes de entrar no jogo (Muse)
Triângulos dentro do orçamento, textura no tamanho, silhueta legível da câmera alta, rodas/hélice separadas quando gira, footprint modular nos prédios, nada copiado de outro jogo.

## Outras 3 nações (mesmos orçamentos; silhueta e cor mudam, função equivalente)
### EUA — precisão e ar (verde-oliva escuro/areia, equipamento limpo e tecnológico)
- Soldado: capacete com óculos de visão noturna levantado, colete modular, fuzil com mira óptica.
- Abrams (tanque, 10.000–16.000): https://i.pinimg.com/474x/e1/b4/36/e1b436ceb2c936c00518b62e808ea418.jpg
- Bradley (transporte/IFV, 8.000–14.000): https://www.twz.com/wp-content/uploads/images-by-url-twz/content/2020/01/bradley-top.jpg
- Stryker 8x8, Humvee (recon leve): buscar pelo nome + "US Army", foto 3/4 limpa.
- Apache (8.000–15.000): https://www.twz.com/wp-content/uploads/2025/10/AH64-Apache.jpg?w=1234&h=694
- A-10/F-16 (ataque), C-17 (supply aéreo), HIMARS (artilharia de mísseis): buscar pelo nome + "US Air Force/US Army".
### Rússia — massa e artilharia (verde escuro, blindado baixo e angular)
- Soldado: capacete arredondado, colete volumoso, fuzil estilo AK.
- T-90 (tanque, 10.000–16.000): https://gpeople-russia.ru/document/weapons/2013/t90/2_big.jpg
- BMP/BTR (transporte, 8.000–14.000): https://s-media-cache-ak0.pinimg.com/originals/28/86/1f/28861f9ea811b2d6c2c25c884d9a2d9e.jpg
- Tigr (recon leve), artilharia pesada rebocada/autopropulsada: buscar pelo nome + "Russian army".
- Ka-52 (8.000–15.000): https://blogger.googleusercontent.com/img/b/R29vZ2xl/AVvXsEgYGvr4BkEiAkWZvzxR7Qfcgsd0jAR2KbArmJm7-UsENM1RRgqX1diQ4V63qGQFBjlpS949Y7IY2dK806rJPeSDu_ZmEz3kHBgxcYkpfMhu90fxFiMZAX3zdLCmrrnsqOAmdRbvTPiNHNY/s640/Ka-52-2.jpg
- Mi-8 (transporte), Su-25/Su-35 (ataque), Il-76 (supply aéreo): buscar pelo nome + "Russian air force".
### China — drones e logística (camuflagem digital verde, visual moderno e limpo)
- Soldado: capacete moderno, colete leve, fuzil bullpup, operador de drone com tablet/mochila de FPV.
- Type 99 (tanque, 10.000–16.000): https://www.19fortyfive.com/wp-content/uploads/2021/11/Type-99-Tank.jpg
- ZBL-08 8x8 (transporte, 8.000–14.000): buscar "ZBL-08 PLA" foto 3/4 limpa.
- Viatura Dongfeng (recon leve), enxame de FPV barato (drone pequeno, 300–800 triângulos, muitos por vez).
- Z-10 (8.000–15.000): https://media.globalmilitary.net/world/images/models/aircraft/photo/z10.webp
- Z-20 (transporte), J-10/J-16 (ataque), Y-20 (supply aéreo): buscar pelo nome + "PLA air force".

## Rebeldes da cidade neutra (guerrilha; 1.500–3.000 por soldado)
- Visual: roupa civil misturada com peça militar, bandana/boné, colete simples, fuzil velho estilo AK, RPG nas costas de um deles, operador de antiaérea portátil (MANPADS) com tubo no ombro. Nada de uniforme completo: cada rebelde um pouco diferente (cor de camisa/calça variando).
- Referência de clima: https://cdn.i-scmp.com/sites/default/files/d8/images/methode/2021/02/02/8a0321e2-6530-11eb-bc00-908c10a5850a_image_hires_174116.jpg
- Props rebeldes (300–1.500): picape civil com metralhadora na caçamba (technical), barricada de pneu e tambor, mina terrestre, bandeira improvisada no prédio principal, moto de mensageiro.
- Prompt: "low-poly guerrilla fighter game asset, mixed civilian clothes with military vest, bandana, old rifle, varied colors, readable silhouette from high RTS camera, 2000 triangles, single texture 512"
