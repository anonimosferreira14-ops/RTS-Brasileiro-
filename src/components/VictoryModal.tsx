import { RotateCcw, Trophy, AlertTriangle } from 'lucide-react';
import { BattleStats, TeamId } from '../game/types';

interface VictoryModalProps {
  winner: TeamId;
  reason: string;
  stats: BattleStats;
  elapsedSeconds: number;
  playerTickets: number;
  enemyTickets: number;
  pointsHeld: { player: number; enemy: number };
  onPlayAgain: () => void;
  onBackToMenu: () => void;
}

export function VictoryModal({
  winner,
  reason,
  stats,
  elapsedSeconds,
  playerTickets,
  enemyTickets,
  pointsHeld,
  onPlayAgain,
  onBackToMenu,
}: VictoryModalProps) {
  const isWin = winner === 'player';
  const mins = Math.floor(elapsedSeconds / 60);
  const secs = Math.floor(elapsedSeconds % 60);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="max-w-lg w-full bg-[#181f16] border border-[#344230] rounded-lg p-6 space-y-5 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className={`p-3 rounded-md ${isWin ? 'bg-[#65a30d]/20 text-[#a3e635]' : 'bg-red-500/20 text-red-400'}`}>
            {isWin ? <Trophy className="w-7 h-7" /> : <AlertTriangle className="w-7 h-7" />}
          </div>
          <div>
            <h2 className="font-display text-3xl font-bold text-white">
              {isWin ? 'Vitória Estratégica' : 'Operação Encerrada'}
            </h2>
            <p className="text-sm text-[#b9c6b4]">{reason}</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 bg-[#121710] border border-[#263023] rounded-md p-4 text-xs">
          <div>
            <div className="text-[#8d9c87]">Duração da Partida</div>
            <div className="font-mono-num text-base font-semibold text-white">
              {mins}m {secs.toString().padStart(2, '0')}s
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Pontos A/B/C (você / inimigo)</div>
            <div className="font-mono-num text-base font-semibold text-white">
              {pointsHeld.player} / {pointsHeld.enemy}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Tickets Restantes (você / inimigo)</div>
            <div className="font-mono-num text-base font-semibold text-white">
              {Math.ceil(playerTickets)} / {Math.ceil(enemyTickets)}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Baixas Aliadas / Inimigas</div>
            <div className="font-mono-num text-base font-semibold text-white">
              {stats.playerSoldiersLost} / {stats.enemySoldiersLost}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Prisioneiros Entregues</div>
            <div className="font-mono-num text-base font-semibold text-[#a3e635]">
              {stats.prisonersCaptured}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Blindados Perdidos (você / inimigo)</div>
            <div className="font-mono-num text-base font-semibold text-white">
              {stats.playerVehiclesLost} / {stats.enemyVehiclesLost}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Alimento Colhido</div>
            <div className="font-mono-num text-base font-semibold text-[#fbbf24]">
              {stats.foodHarvested} un
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Comboios Interceptados</div>
            <div className="font-mono-num text-base font-semibold text-[#a3e635]">
              {stats.convoysIntercepted}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Obras Construídas</div>
            <div className="font-mono-num text-base font-semibold text-white">
              {stats.buildingsBuilt}
            </div>
          </div>
          <div>
            <div className="text-[#8d9c87]">Aeronaves Abatidas</div>
            <div className="font-mono-num text-base font-semibold text-[#38bdf8]">
              {stats.aircraftShotDown}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <button
            onClick={onPlayAgain}
            className="flex-1 py-2.5 px-4 bg-[#65a30d] hover:bg-[#76bd10] text-[#0c1208] font-semibold text-sm rounded-md flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
            <span>Jogar Novamente</span>
          </button>
          <button
            onClick={onBackToMenu}
            className="py-2.5 px-4 bg-[#222b20] hover:bg-[#2c3829] border border-[#364432] text-[#e2e8df] text-sm font-medium rounded-md cursor-pointer transition-colors"
          >
            Menu Inicial
          </button>
        </div>
      </div>
    </div>
  );
}
