import {
  BuildingKind,
  CombatRecord,
  FactionId,
  SoldierBio,
  SoldierRole,
  SoldierTrait,
  UrbanBuildingKind,
  VehicleSpec,
  VeterancyRank,
} from './types';

/**
 * Lore & identity layer (David 15/12 23:39, item 1): every soldier is
 * generated with a name, age, hometown coherent with his faction, a
 * previous profession, a motive and a short backstory; buildings, urban
 * blocks, roles and vehicles carry a "what it is / what it is for / lore"
 * sheet. Pure data + generators — no simulation state lives here.
 */

export function emptyRecord(): CombatRecord {
  return {
    battles: 0,
    kills: 0,
    vehicleKills: 0,
    shotsFired: 0,
    damageDealt: 0,
    damageTaken: 0,
    lastCombatAt: -999,
  };
}

/** Crew a vehicle needs before it may leave the workshop. Heavy hulls need
 *  a full crew; light/recon hulls run lean. These men come from the
 *  barracks and occupy personnel slots for as long as the vehicle lives. */
export function vehicleCrewSize(spec: VehicleSpec): number {
  switch (spec.turretStyle) {
    case 'tank':
      return 4; // comandante, motorista, atirador, municiador
    case 'artillery':
      return 5; // + operador de tiro
    case 'autocannon':
      return 3;
    case 'radar':
      return 3;
    case 'mg':
      return 2;
    default:
      return 2;
  }
}

export function crewDuties(spec: VehicleSpec): string[] {
  const base = ['Comandante', 'Motorista', 'Atirador', 'Municiador', 'Operador de tiro'];
  if (spec.turretStyle === 'radar') return ['Comandante', 'Motorista', 'Operador de radar'];
  if (spec.turretStyle === 'mg' || spec.turretStyle === 'none') return ['Motorista', 'Atirador'];
  return base.slice(0, vehicleCrewSize(spec));
}

const CALLSIGNS: Record<FactionId | 'rebel', string[]> = {
  brasil: ['Onça', 'Jaguar', 'Tucano', 'Lobo', 'Águia', 'Sucuri', 'Capivara', 'Arara'],
  eua: ['Viper', 'Badger', 'Falcon', 'Rhino', 'Ghost', 'Cobra', 'Jackal', 'Bison'],
  russia: ['Medved', 'Volk', 'Sokol', 'Tigr', 'Bars', 'Kobra', 'Orel', 'Rys'],
  china: ['Long', 'Hu', 'Bao', 'Ying', 'Lang', 'Xiong', 'Feng', 'Lei'],
  rebel: ['Sucata', 'Bicho', 'Trovão', 'Fumaça'],
};

export function vehicleCallsign(faction: FactionId | 'rebel', seed: number): string {
  const pool = CALLSIGNS[faction];
  return `${pool[Math.abs(seed) % pool.length]} ${1 + (Math.abs(seed * 7) % 9)}`;
}

export const VEHICLE_VETERANCY_LABELS = ['Recruta', 'Batizado', 'Veterano', 'Ás de aço'] as const;

// ---------------------------------------------------------------------------
// Soldier identity generation
// ---------------------------------------------------------------------------

const FIRST_NAMES: Record<FactionId | 'rebel', string[]> = {
  brasil: ['João', 'Pedro', 'Lucas', 'Rafael', 'Gabriel', 'Matheus', 'Thiago', 'Bruno', 'Felipe', 'André', 'Caio', 'Diego', 'Vinícius', 'Rodrigo', 'Marcos', 'Eduardo', 'Leandro', 'Anderson', 'Wesley', 'Kauã'],
  eua: ['James', 'Michael', 'David', 'Chris', 'Tyler', 'Joshua', 'Brandon', 'Kyle', 'Austin', 'Derek', 'Marcus', 'Travis', 'Cole', 'Ethan', 'Ryan', 'Jake'],
  russia: ['Ivan', 'Dmitri', 'Sergei', 'Alexei', 'Nikolai', 'Pavel', 'Andrei', 'Mikhail', 'Vladimir', 'Oleg', 'Yuri', 'Anton', 'Igor', 'Roman', 'Viktor', 'Boris'],
  china: ['Wei', 'Lei', 'Jun', 'Tao', 'Chao', 'Ming', 'Hao', 'Feng', 'Bo', 'Kai', 'Dong', 'Peng', 'Jian', 'Long', 'Rui', 'Bin'],
  rebel: ['Zeca', 'Beto', 'Duda', 'Marquinho', 'Rafa', 'Tonho', 'Nando', 'Léo', 'Chico', 'Vitor', 'Tião', 'Paulinho', 'Renan', 'Guga', 'Fabrício', 'Ceará'],
};

const HOMETOWNS: Record<FactionId | 'rebel', string[]> = {
  brasil: [
    'Porto Alegre/RS', 'Osório/RS', 'Palmares do Sul/RS', 'Santa Maria/RS', 'Pelotas/RS', 'Caxias do Sul/RS',
    'Passo Fundo/RS', 'Uruguaiana/RS', 'Bagé/RS', 'São Paulo/SP', 'Campinas/SP', 'Belo Horizonte/MG',
    'Goiânia/GO', 'Curitiba/PR', 'Florianópolis/SC', 'Salvador/BA', 'Fortaleza/CE', 'Recife/PE',
    'Manaus/AM', 'Belém/PA', 'Campo Grande/MS', 'Cuiabá/MT', 'Vitória/ES', 'Natal/RN', 'João Pessoa/PB',
    'Maceió/AL', 'Teresina/PI', 'São Luís/MA', 'Aracaju/SE', 'Palmas/TO', 'Rio Branco/AC', 'Boa Vista/RR',
    'Macapá/AP', 'Porto Velho/RO', 'Rio de Janeiro/RJ', 'Brasília/DF', 'Santarém/PA', 'Chapecó/SC',
    'Dourados/MS', 'Rondonópolis/MT',
  ],
  eua: ['Austin/TX', 'Columbus/OH', 'Fayetteville/NC', 'San Diego/CA', 'Denver/CO', 'Nashville/TN', 'Boise/ID', 'Richmond/VA', 'Tucson/AZ', 'Omaha/NE', 'Lexington/KY', 'Spokane/WA'],
  russia: ['Novosibirsk', 'Ecaterimburgo', 'Kazan', 'Samara', 'Omsk', 'Voronezh', 'Perm', 'Volgogrado', 'Krasnodar', 'Ufa', 'Cheliabinsk', 'Níjni Novgorod'],
  china: ['Chengdu', 'Wuhan', 'Xi’an', 'Zhengzhou', 'Changsha', 'Kunming', 'Harbin', 'Shenyang', 'Jinan', 'Hefei', 'Fuzhou', 'Lanzhou'],
  rebel: ['Osório/RS', 'Tramandaí/RS', 'Capão da Canoa/RS', 'Palmares do Sul/RS', 'Mostardas/RS', 'Santo Antônio da Patrulha/RS', 'Torres/RS', 'Viamão/RS', 'Alvorada/RS', 'Gravataí/RS'],
};

const PROFESSIONS: Record<FactionId | 'rebel', string[]> = {
  brasil: ['pedreiro', 'motorista de ônibus', 'agricultor', 'mecânico', 'eletricista', 'professor', 'entregador', 'pescador', 'soldador', 'técnico de informática', 'vigia', 'comerciante', 'operador de máquinas', 'bombeiro civil', 'caminhoneiro', 'enfermeiro'],
  eua: ['mecânico', 'eletricista', 'fazendeiro', 'bombeiro', 'técnico de TI', 'soldador', 'caminhoneiro', 'paramédico', 'carpinteiro', 'operador de empilhadeira'],
  russia: ['torneiro mecânico', 'motorista', 'operário metalúrgico', 'eletricista', 'agricultor', 'soldador', 'técnico de manutenção', 'bombeiro', 'minerador', 'carpinteiro'],
  china: ['operário de fábrica', 'técnico eletrônico', 'agricultor', 'motorista', 'eletricista', 'soldador', 'mecânico', 'programador', 'operador de guindaste', 'enfermeiro'],
  rebel: ['pescador', 'pedreiro', 'motoboy', 'agricultor', 'mecânico de bairro', 'vigia', 'feirante', 'servente de obra', 'borracheiro', 'entregador'],
};

const ROLE_PROFESSIONS: Partial<Record<SoldierRole, string[]>> = {
  medico: ['enfermeiro', 'socorrista do SAMU', 'técnico de enfermagem', 'bombeiro civil'],
  engenheiro: ['pedreiro', 'eletricista', 'mecânico', 'técnico em edificações'],
  sniper: ['caçador', 'guarda florestal', 'atirador esportivo', 'vigia de fazenda'],
  fpv: ['técnico de drones', 'piloto de drone agrícola', 'técnico de informática', 'operador de câmera'],
  morteiro: ['operador de máquinas', 'agricultor', 'topógrafo'],
  mg: ['vigia', 'segurança patrimonial', 'operário'],
  manpads: ['técnico eletrônico', 'operador de radar civil'],
  comandante: ['professor', 'gerente de loja', 'sargento da reserva'],
  rocket: ['soldador', 'mecânico', 'operário metalúrgico'],
  suprimento: ['entregador', 'caminhoneiro', 'estoquista', 'operador de empilhadeira'],
};

const MOTIVES: Record<FactionId | 'rebel', string[]> = {
  brasil: [
    'defender a terra onde nasceu',
    'proteger a família que ficou na cidade',
    'seguir os passos do pai, que também serviu',
    'garantir um futuro melhor para os filhos',
    'não deixar a fronteira cair nas mãos de invasores',
    'honrar o juramento que fez ao se alistar',
    'pagar as contas e voltar com a cabeça erguida',
    'vingar a cidade natal atingida pela guerra',
  ],
  eua: [
    'servir ao país longe de casa',
    'proteger os companheiros de pelotão',
    'honrar a tradição militar da família',
    'cumprir o contrato e voltar inteiro',
    'provar o próprio valor sob fogo',
  ],
  russia: [
    'defender a pátria',
    'proteger os camaradas da unidade',
    'seguir a tradição da família',
    'cumprir o dever até o fim',
    'não recuar diante do inimigo',
  ],
  china: [
    'servir ao povo e ao país',
    'honrar a família e a aldeia natal',
    'proteger os camaradas',
    'cumprir a missão designada',
    'mostrar disciplina e coragem',
  ],
  rebel: [
    'defender o bairro onde cresceu',
    'não deixar gente de fora mandar na cidade',
    'proteger a família e os vizinhos',
    'vingar quem caiu nas barricadas',
    'segurar a praça custe o que custar',
  ],
};

const TRAIT_PHRASES: Record<SoldierTrait, string> = {
  calmo_sob_fogo: 'é o cara que continua mirando quando todo mundo abaixa a cabeça',
  nervoso: 'treme antes do primeiro tiro, mas nunca fica para trás',
  veterano_trincheira: 'já cavou trincheira em três frentes e conhece cada palmo de lama',
  bom_de_mira: 'ganhou fama no estande: erra pouco e fala menos ainda',
  protetor_esquadrao: 'é o primeiro a arrastar um companheiro ferido para a cobertura',
};

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function createSoldierBio(
  faction: FactionId | 'rebel',
  role: SoldierRole,
  rank: VeterancyRank,
  displayName: string,
  trait: SoldierTrait
): SoldierBio {
  const surname = displayName.replace(/^(Cb\.|Sd\.|Sgt\.|Pfc\.|Cpl\.|Pvt\.|Spc\.|Ryad\.|Yefr\.|Ml\.Szt\.|Bing\.|Shang\.|Ban\.|Fu\.)\s*/, '');
  const fullName =
    faction === 'rebel' ? displayName : `${pick(FIRST_NAMES[faction])} ${surname}`;
  const age =
    role === 'comandante'
      ? 32 + Math.floor(Math.random() * 14)
      : rank === 'veterano'
      ? 28 + Math.floor(Math.random() * 15)
      : rank === 'experiente'
      ? 22 + Math.floor(Math.random() * 11)
      : 18 + Math.floor(Math.random() * 7);
  const hometown = pick(HOMETOWNS[faction]);
  const rolePool = ROLE_PROFESSIONS[role];
  const previousProfession =
    rolePool && Math.random() < 0.65 ? pick(rolePool) : pick(PROFESSIONS[faction]);
  const motive = pick(MOTIVES[faction]);
  const backstory = `De ${hometown}, trabalhava como ${previousProfession} antes da guerra. Entrou para ${motive}. No pelotão, ${TRAIT_PHRASES[trait]}.`;
  return { fullName, age, hometown, previousProfession, motive, backstory };
}

// ---------------------------------------------------------------------------
// Sheets: what it is / what it is for / lore
// ---------------------------------------------------------------------------

export interface LoreSheet {
  title: string;
  purpose: string;
  lore: string;
}

export const BUILDING_LORE: Record<BuildingKind, LoreSheet> = {
  hq: {
    title: 'Centro de Comando',
    purpose: 'Núcleo da base: coordena a operação, expande o raio de obras e é o alvo que decide a partida — se cair, a guerra acaba.',
    lore: 'Montado às pressas no coração da mini-cidade, entre mapas de papel, rádios chiando e café frio. Quem segura o HQ segura a fronteira.',
  },
  fazenda: {
    title: 'Posto Agrícola',
    purpose: 'Aumenta o rendimento da colheita e coloca um caminhão extra na rota do alimento.',
    lore: 'A guerra também se ganha com panela cheia: cada saco de grão que sai daqui vira moral, munição e mais um dia de resistência.',
  },
  galpao: {
    title: 'Galpão de Supply',
    purpose: 'Amplia o teto de estoque de Supply e é o ponto de descarga dos comboios da fazenda e da FOB.',
    lore: 'Caixotes empilhados até o teto, cheiro de diesel e lona. Se o galpão seca, a frente inteira sente em minutos.',
  },
  fabrica_municao: {
    title: 'Fábrica de Munição',
    purpose: 'Refina o alimento entregue em Supply contínuo — é a engrenagem que transforma colheita em poder de fogo.',
    lore: 'Prensas batendo dia e noite atrás de sacos de areia. Os operários dizem que cada cartucho daqui carrega um pouco da terra que o pagou.',
  },
  quartel: {
    title: 'Quartel de Infantaria',
    purpose: 'Recruta e treina os pelotões no pátio (físico e tiro) e fornece a tripulação dos blindados. Cada quartel sustenta um número limitado de homens em campo; há um teto de quartéis por jogador.',
    lore: 'Alvorada às cinco, formatura no pátio, cheiro de graxa e café. É aqui que civis viram soldados — e onde cada nome da ficha começa a sua história.',
  },
  oficina: {
    title: 'Oficina Blindada',
    purpose: 'Produz blindados e artilharia. Veículo pronto só sai com tripulação vinda do quartel: sem gente, ele fica parado no galpão.',
    lore: 'Guindastes, faísca de solda e cascos esperando alma. Os mecânicos batizam cada blindado antes da tripulação — o nome fica para o resto da guerra.',
  },
  heliponto: {
    title: 'Heliponto & Pista Tática',
    purpose: 'Libera os call-ins aéreos da facção: apoio aproximado, ataque, carga e radar.',
    lore: 'Um círculo pintado no asfalto e um controlador com binóculos. Quando o rotor bate no peito, a infantaria sabe que não está sozinha.',
  },
  pista: {
    title: 'Pista Estratégica',
    purpose: 'Reduz a recarga dos call-ins aéreos e gera combustível contínuo para a força blindada.',
    lore: 'Asfalto remendado sobre a antiga estrada da cidade. Cada pouso aqui encurta a guerra em alguns minutos.',
  },
  estacao_medica: {
    title: 'Estação Médica',
    purpose: 'Cura feridos e recupera a moral dos pelotões próximos — o lugar para onde o médico arrasta quem caiu.',
    lore: 'Lona branca, cheiro de antisséptico e uma cruz pintada à mão. Muitos soldados devem a segunda chance a esta tenda.',
  },
  base_avancada: {
    title: 'Mini Base Avançada (FOB)',
    purpose: 'Posto avançado fora da cidade, abastecido por comboio próprio pela estrada. Se a rota for cortada, o estoque seca e a posição morre de fome.',
    lore: 'Um punhado de tendas e sacos de areia plantados no meio do nada — e, mesmo assim, o pedaço de chão mais disputado do mapa.',
  },
  trincheira: {
    title: 'Trincheira Reforçada',
    purpose: 'Posição escavada que reduz drasticamente o dano na infantaria dentro do perímetro. Chuva alaga: engenharia drena.',
    lore: 'Lama, tábuas e o céu recortado em faixa estreita. Quem já passou uma noite aqui nunca mais chama de “só um buraco”.',
  },
  posto_mg: {
    title: 'Posto de Metralhadora',
    purpose: 'Casamata automática contra infantaria, com munição finita: seco, não atira. Reabastece devagar pela cadeia de suprimento.',
    lore: 'O som dela virou o relógio do setor: enquanto a MG canta, a linha está de pé. Quando cala, todo mundo olha para o céu.',
  },
  bunker_aa: {
    title: 'Bateria Antiaérea',
    purpose: 'Mísseis terra-ar contra aeronaves e helicópteros, com estoque finito de mísseis reabastecido pela logística.',
    lore: 'O radar gira sem parar, farejando o céu. Piloto inimigo que cruza este setor aprende rápido a voar baixo — ou a não voltar.',
  },
};

export const URBAN_LORE: Record<UrbanBuildingKind, LoreSheet> = {
  casa: {
    title: 'Casa de bairro',
    purpose: 'Guarnição de infantaria: dentro dela o pelotão atira com vantagem e sofre menos dano. Ruína expulsa quem estiver dentro.',
    lore: 'Uma família morava aqui até a guerra chegar na esquina. Ainda há foto na parede e panela no fogão.',
  },
  apartamento: {
    title: 'Prédio de apartamentos',
    purpose: 'Guarnição alta e resistente: ótimo ponto de observação e de tiro sobre a rua.',
    lore: 'Varandas viraram postos de tiro e o hall, depósito de munição. O síndico, dizem, ainda cobra o condomínio.',
  },
  mercado: {
    title: 'Mercado',
    purpose: 'Prédio amplo para guarnecer e segurar cruzamentos; o coração comercial do bairro.',
    lore: 'Prateleiras saqueadas, letreiro torto. Quem controla o mercado controla a esquina — e a esquina controla o bairro.',
  },
  escola: {
    title: 'Escola',
    purpose: 'Guarnição espaçosa, boa para pelotões grandes e posto de comando improvisado.',
    lore: 'Carteiras empilhadas contra as janelas e um quadro ainda com a lição do último dia de aula.',
  },
  posto_saude: {
    title: 'Posto de saúde',
    purpose: 'Guarnição com valor simbólico e prático: segurar aqui protege o bairro e a moral de quem defende.',
    lore: 'A fila da vacinação virou fila de curativo. O posto continua aberto — do jeito que dá.',
  },
  igreja: {
    title: 'Igreja',
    purpose: 'Ponto alto e referência visual do bairro; guarnecer a torre domina as ruas ao redor.',
    lore: 'O sino ainda toca ao meio-dia, mesmo com a frente a poucos quarteirões. Ninguém teve coragem de mandar parar.',
  },
  praca: {
    title: 'Praça',
    purpose: 'Espaço aberto: sem cobertura de prédio, mas é onde as ruas se cruzam e os pontos de captura se decidem.',
    lore: 'Banco quebrado, fonte seca e o nome da cidade no letreiro. Toda guerra de bairro passa pela praça.',
  },
};

export const ROLE_LORE: Record<SoldierRole, LoreSheet> = {
  fuzileiro: { title: 'Fuzileiro', purpose: 'Espinha dorsal do pelotão: segura linha, avança por cobertura e guarnece prédio e trincheira.', lore: 'Não é o mais forte nem o mais rápido — é o que está sempre lá quando a linha precisa segurar.' },
  medico: { title: 'Médico de combate', purpose: 'Estabiliza quem cai, arrasta ferido para a cobertura e devolve homens à luta.', lore: 'Corre na direção contrária de todo mundo: para onde o tiro está pegando, com a mochila de curativo nas costas.' },
  sniper: { title: 'Atirador de elite', purpose: 'Alcance longo e tiro preciso: derruba alvos-chave antes que o pelotão entre em contato.', lore: 'Passa horas imóvel por um único disparo. O pelotão inteiro anda mais devagar — e mais vivo — por causa dele.' },
  rocket: { title: 'Lança-foguete AT', purpose: 'Resposta da infantaria contra blindados: um foguete bem colocado para um tanque.', lore: 'Carrega nas costas o peso de parar uma máquina de 40 toneladas. Mira uma vez; não pode errar.' },
  mg: { title: 'Metralhador', purpose: 'Fogo de supressão: fixa o inimigo no chão para o pelotão manobrar.', lore: 'Quando a MG abre fogo, o campo de batalha inteiro muda de ritmo — e o inimigo aprende a amar o chão.' },
  fpv: { title: 'Operador FPV', purpose: 'Pilota drones kamikaze contra blindados, comboios e posições guarnecidas.', lore: 'Óculos no rosto, dedos no controle e a guerra vista de cima a 120 km/h. O futuro chegou ao pelotão.' },
  morteiro: { title: 'Morteiro', purpose: 'Fogo indireto sobre trincheiras e concentrações, sem precisar ver o alvo.', lore: 'Ouve a ordem pelo rádio, calcula de cabeça e manda a bomba cair do céu do outro lado da colina.' },
  granadeiro: { title: 'Granadeiro', purpose: 'Explosivos de curto alcance para limpar cobertura, vala e esquina.', lore: 'Onde o fuzil não alcança atrás do muro, a granada dele chega por cima.' },
  engenheiro: { title: 'Engenheiro de combate', purpose: 'Cava trincheira, estende arame, constrói obra, drena vala alagada e repara blindado.', lore: 'A guerra se decide na pá tanto quanto no fuzil — e ninguém cava, constrói e conserta como ele.' },
  comandante: { title: 'Comandante', purpose: 'Aura de moral sobre os pelotões próximos e liderança sob fogo.', lore: 'A voz no rádio que ninguém quer decepcionar. Onde ele está, a linha dobra — mas não quebra.' },
  suprimento: { title: 'Suprimento/Logística', purpose: 'Carrega munição nas costas e transfere aos pelotões próximos; fora de fogo, comida e água levantam a moral. O estoque dele é finito: reabasteça no Galpão, Quartel ou FOB.', lore: 'Ninguém faz filme sobre quem carrega a caixa — mas sem ele, o fuzil do herói vira peso morto em dez minutos.' },
  manpads: { title: 'Antiaérea MANPADS', purpose: 'Míssil portátil terra-ar contra helicópteros, aeronaves e drones.', lore: 'Um tubo no ombro contra milhões em aeronave. O céu, aqui, tem dono — e é ele.' },
  rebelde_ak: { title: 'Guerrilheiro', purpose: 'Infantaria rebelde que segura as barricadas e os pontos da cidade.', lore: 'Conhece cada beco pelo nome. Não tem quartel nem uniforme — tem a cidade inteira como trincheira.' },
  rebelde_rpg: { title: 'Guerrilheiro RPG', purpose: 'Antitanque improvisado das células rebeldes.', lore: 'Um RPG velho, dois foguetes e a certeza de que blindado nenhum passa na rua dele.' },
  rebelde_aa: { title: 'Guerrilheiro AA', purpose: 'Antiaérea portátil rebelde contra helicópteros e drones.', lore: 'Aprendeu sozinho, com manual surrado e muita paciência mirando para o céu.' },
  milicia: { title: 'Milícia local', purpose: 'Moradores armados defendendo o próprio bairro.', lore: 'Ontem era vizinho; hoje está na barricada com o fuzil do primo. A guerra não pediu licença.' },
};

const FACTION_VEHICLE_FLAVOR: Record<FactionId | 'rebel', string> = {
  brasil: 'Pintado de verde-oliva e batizado pela tripulação no pátio da oficina, carrega um pedaço do Brasil em cada placa de blindagem.',
  eua: 'Veio de navio, com manual em inglês e cheiro de graxa nova. A tripulação já trocou o nome de fábrica por um apelido próprio.',
  russia: 'Aço grosso, motor que não conhece inverno e uma tripulação que trata o casco como casa.',
  china: 'Saiu da linha de montagem direto para a fronteira; a tripulação pintou o nome à mão na torre.',
  rebel: 'Montado com o que havia: chapa soldada, motor de caminhão e coragem. Funciona — e é isso que importa.',
};

export function vehicleLore(spec: VehicleSpec, faction: FactionId | 'rebel'): LoreSheet {
  const rolePurpose: Record<VehicleSpec['turretStyle'], string> = {
    tank: 'Carro de combate: canhão principal contra blindados e posições fortificadas, blindagem para liderar o avanço.',
    artillery: 'Artilharia autopropulsada: fogo indireto de longo alcance sobre trincheiras, prédios e concentrações.',
    autocannon: 'Blindado de combate de infantaria: canhão automático e transporte de pelotão sob blindagem.',
    mg: 'Veículo leve de reconhecimento e apoio: rápido, com metralhadora e espaço para tropa.',
    radar: 'Plataforma de sensores: enxerga longe e alimenta a consciência situacional da força.',
    none: 'Transporte blindado: leva o pelotão inteiro sob proteção até a linha de frente.',
  };
  return {
    title: spec.name,
    purpose: `${spec.roleLabel}. ${rolePurpose[spec.turretStyle]} Tripulação de ${vehicleCrewSize(spec)} homens vindos do quartel.`,
    lore: FACTION_VEHICLE_FLAVOR[faction],
  };
}
