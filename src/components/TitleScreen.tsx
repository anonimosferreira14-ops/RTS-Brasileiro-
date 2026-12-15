import { useState } from 'react';
import { Shield, Crosshair, Truck, Plane, CloudRain, Sun } from 'lucide-react';
import { PHILOSOPHY_INFO } from '../game/buildings';
import { FACTIONS } from '../game/factions';
import { Difficulty, FactionId, GameConfig, GameMode, PhilosophyId, WeatherType } from '../game/types';

interface TitleScreenProps {
  onStart: (config: GameConfig) => void;
}

export function TitleScreen({ onStart }: TitleScreenProps) {
  const [playerFaction, setPlayerFaction] = useState<FactionId>('brasil');
  const [enemyFaction, setEnemyFaction] = useState<FactionId>('russia');
  const [difficulty, setDifficulty] = useState<Difficulty>('tatico');
  const [philosophy, setPhilosophy] = useState<PhilosophyId>('tatica');
  const [mode, setMode] = useState<GameMode>('fronteira');
  const [weather, setWeather] = useState<WeatherType>('limpo');
  const [sideChoice, setSideChoice] = useState<'random' | 'west' | 'east'>('random');

  const selectedSpec = FACTIONS[playerFaction];

  const handleLaunch = () => {
    const resolvedSide: 'west' | 'east' =
      sideChoice === 'random' ? (Math.random() < 0.5 ? 'west' : 'east') : sideChoice;
    onStart({
      playerFaction,
      enemyFaction,
      difficulty,
      philosophy,
      mode,
      weather,
      playerSide: resolvedSide,
    });
  };

  return (
    <div className="h-screen w-screen overflow-y-auto bg-[#111610] text-[#eceee8] flex flex-col justify-between p-5 md:p-8">
      <div className="max-w-6xl w-full mx-auto space-y-6">
        {/* Header */}
        <header className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#2b3428] pb-5">
          <div>
            <p className="text-xs tracking-wider text-[#a3b899] font-medium">
              Teatro de Operações Sul-Americano · Guerra Moderna em Tempo Real
            </p>
            <h1 className="font-display text-4xl md:text-5xl font-bold tracking-tight text-white mt-1">
              Fronteira Verde-Oliva
            </h1>
          </div>
          <div className="flex items-center gap-3 text-xs text-[#9ca896]">
            <span>3 Cidades</span>
            <span aria-hidden="true">·</span>
            <span>Logística Física de Fazendas</span>
            <span aria-hidden="true">·</span>
            <span>Névoa de Guerra Real</span>
          </div>
        </header>

        {/* Main 2-column Briefing Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left: Faction Selection & Doctrine */}
          <section className="lg:col-span-7 bg-[#181f16] border border-[#2b3428] rounded-lg p-5 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-white">
                  1. Escolha sua Força Armada
                </h2>
                <span className="text-xs text-[#a3b899]">{selectedSpec.doctrine}</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {(Object.keys(FACTIONS) as FactionId[]).map((fid) => {
                  const fac = FACTIONS[fid];
                  const active = playerFaction === fid;
                  return (
                    <button
                      key={fid}
                      onClick={() => setPlayerFaction(fid)}
                      className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#263322] border-[#84cc16] text-white'
                          : 'bg-[#131812] border-[#283125] text-[#a7b3a2] hover:border-[#4d5d47]'
                      }`}
                    >
                      <div className="font-display text-base font-bold whitespace-nowrap">{fac.shortName}</div>
                      <div className="text-[11px] text-[#9aa895] truncate mt-0.5">{fac.doctrine}</div>
                    </button>
                  );
                })}
              </div>

              <p className="text-sm text-[#c4cec0] leading-relaxed">{selectedSpec.description}</p>

              {/* Fleet & Air Overview */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#252e22]">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#c5d1bf] mb-2">
                    <Truck className="w-3.5 h-3.5 text-[#84cc16]" />
                    <span>Frota Blindada</span>
                  </div>
                  <ul className="space-y-1.5 text-xs text-[#9ca896]">
                    {selectedSpec.vehicles.map((v) => (
                      <li key={v.id} className="flex items-center justify-between gap-2">
                        <span className="text-[#e2e8df] truncate">{v.name}</span>
                        <span className="text-[11px] text-[#8ea086] shrink-0">
                          {v.amphibious ? 'Anfíbio' : `HP ${v.maxHp}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#c5d1bf] mb-2">
                    <Plane className="w-3.5 h-3.5 text-[#38bdf8]" />
                    <span>Apoio Aéreo (Call-ins)</span>
                  </div>
                  <ul className="space-y-1.5 text-xs text-[#9ca896]">
                    {selectedSpec.aircraft.map((a) => (
                      <li key={a.id} className="flex items-center justify-between gap-2">
                        <span className="text-[#e2e8df] truncate">{a.name}</span>
                        <span className="font-mono-num text-[11px] text-[#8ea086] shrink-0">
                          {a.costSupply} Sup
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Quick Controls Strip */}
            <div className="pt-4 border-t border-[#252e22] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs text-[#9ca896]">
              <div>
                <div className="text-[#e2e8df] font-medium">WASD / Setas</div>
                <div>Mover câmera</div>
              </div>
              <div>
                <div className="text-[#e2e8df] font-medium">Arrastar Esq.</div>
                <div>Caixa de seleção</div>
              </div>
              <div>
                <div className="text-[#e2e8df] font-medium">Botão Direito</div>
                <div>Mover / Guarnecer / Embarcar</div>
              </div>
              <div>
                <div className="text-[#e2e8df] font-medium">Tecla Q + Dir.</div>
                <div>Atacar-Movendo</div>
              </div>
            </div>
          </section>

          {/* Right: Operation Settings & Launch */}
          <section className="lg:col-span-5 bg-[#181f16] border border-[#2b3428] rounded-lg p-5 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <h2 className="font-display text-xl font-semibold text-white">
                2. Parâmetros da Operação
              </h2>

              {/* Mode */}
              <div>
                <label className="block text-xs font-medium text-[#a3b899] mb-1.5">Modo de Jogo</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setMode('fronteira')}
                    className={`px-3 py-2 rounded text-xs font-medium border text-left cursor-pointer transition-colors ${
                      mode === 'fronteira'
                        ? 'bg-[#263322] border-[#84cc16] text-white'
                        : 'bg-[#131812] border-[#283125] text-[#9ca896] hover:border-[#4d5d47]'
                    }`}
                  >
                    <div className="font-semibold">Batalha de Fronteira</div>
                    <div className="text-[11px] opacity-80">Tickets e Pontos A / B / C</div>
                  </button>
                  <button
                    onClick={() => setMode('ondas')}
                    className={`px-3 py-2 rounded text-xs font-medium border text-left cursor-pointer transition-colors ${
                      mode === 'ondas'
                        ? 'bg-[#263322] border-[#84cc16] text-white'
                        : 'bg-[#131812] border-[#283125] text-[#9ca896] hover:border-[#4d5d47]'
                    }`}
                  >
                    <div className="font-semibold">Defesa em Ondas</div>
                    <div className="text-[11px] opacity-80">Ataques crescentes da IA</div>
                  </button>
                </div>
              </div>

              {/* Enemy Faction & Difficulty */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#a3b899] mb-1.5">Facção Adversária</label>
                  <select
                    value={enemyFaction}
                    onChange={(e) => setEnemyFaction(e.target.value as FactionId)}
                    className="w-full bg-[#131812] border border-[#2b3428] rounded px-2.5 py-2 text-xs text-white focus:outline-none focus:border-[#84cc16]"
                  >
                    {(Object.keys(FACTIONS) as FactionId[]).map((fid) => (
                      <option key={fid} value={fid}>
                        {FACTIONS[fid].shortName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#a3b899] mb-1.5">IA Comandante</label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as Difficulty)}
                    className="w-full bg-[#131812] border border-[#2b3428] rounded px-2.5 py-2 text-xs text-white focus:outline-none focus:border-[#84cc16]"
                  >
                    <option value="recruta">Recruta (Ritmo calmo)</option>
                    <option value="tatico">Tático (Equilibrado)</option>
                    <option value="comandante">Comandante (Adaptativo)</option>
                  </select>
                </div>
              </div>

              {/* Philosophy */}
              <div>
                <label className="block text-xs font-medium text-[#a3b899] mb-1.5">Filosofia de Comando</label>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(PHILOSOPHY_INFO) as PhilosophyId[]).map((pid) => {
                    const p = PHILOSOPHY_INFO[pid];
                    const active = philosophy === pid;
                    return (
                      <button
                        key={pid}
                        onClick={() => setPhilosophy(pid)}
                        className={`p-2 rounded border text-left cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#263322] border-[#84cc16] text-white'
                            : 'bg-[#131812] border-[#283125] text-[#9ca896] hover:border-[#4d5d47]'
                        }`}
                      >
                        <div className="text-xs font-semibold">{p.name.replace('Doutrina ', '')}</div>
                        <div className="text-[10px] leading-tight text-[#98a692] mt-0.5">{p.bonus}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Weather & Spawn Side */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#a3b899] mb-1.5">Clima</label>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => setWeather('limpo')}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded text-xs border cursor-pointer ${
                        weather === 'limpo'
                          ? 'bg-[#263322] border-[#84cc16] text-white'
                          : 'bg-[#131812] border-[#283125] text-[#9ca896]'
                      }`}
                    >
                      <Sun className="w-3.5 h-3.5" />
                      <span>Limpo</span>
                    </button>
                    <button
                      onClick={() => setWeather('chuva')}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded text-xs border cursor-pointer ${
                        weather === 'chuva'
                          ? 'bg-[#263322] border-[#84cc16] text-white'
                          : 'bg-[#131812] border-[#283125] text-[#9ca896]'
                      }`}
                    >
                      <CloudRain className="w-3.5 h-3.5" />
                      <span>Chuva</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#a3b899] mb-1.5">Nascimento</label>
                  <select
                    value={sideChoice}
                    onChange={(e) => setSideChoice(e.target.value as 'random' | 'west' | 'east')}
                    className="w-full bg-[#131812] border border-[#2b3428] rounded px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-[#84cc16]"
                  >
                    <option value="random">Aleatório</option>
                    <option value="west">Oeste (Lado do Rio)</option>
                    <option value="east">Leste (Planície)</option>
                  </select>
                </div>
              </div>
            </div>

            <button
              onClick={handleLaunch}
              className="w-full py-3.5 px-5 bg-[#65a30d] hover:bg-[#76bd10] text-[#0c1208] font-display text-xl font-bold tracking-wide rounded-md transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Crosshair className="w-5 h-5" />
              <span>Iniciar Operação</span>
            </button>
          </section>
        </div>
      </div>

      <footer className="max-w-6xl w-full mx-auto pt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#798575]">
        <div className="flex items-center gap-2">
          <Shield className="w-3.5 h-3.5 text-[#84cc16]" />
          <span>Sistema de esquadrões individuais com cobertura, médico, moral, veículos anfíbios e logística física.</span>
        </div>
        <span>Cidade Neutra defendida por Rebeldes com MANPADS</span>
      </footer>
    </div>
  );
}
