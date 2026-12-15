import {
  Crown,
  Dices,
  Layers,
  LogOut,
  Palette,
  Play,
  Puzzle,
  Sparkles,
  Sun,
  Swords,
  UserPlus,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { PLAYER_COLOR_META, type GameId } from '../protocol/messages';
import type { GameIconKey } from '../registry/gameModule';
import { gameRegistry } from '../registry/gameRegistry';
import { MAX_PLAYERS, type PeerSnapshot } from '../webrtc/PeerManager';

interface GameHubProps {
  snapshot: PeerSnapshot;
  isOffline: boolean;
  wakeLockActive: boolean;
  onLaunchGame: (gameId: GameId) => void;
  onAddPlayer: () => void;
  onRemoveGuest: (peerId: string) => void;
  onLeaveRoom: () => void;
}

function renderGameIcon(icon: GameIconKey) {
  switch (icon) {
    case 'ludo':
      return <Dices className="h-6 w-6" />;
    case 'skribbl':
      return <Palette className="h-6 w-6" />;
    case 'psych':
      return <Sparkles className="h-6 w-6" />;
    case 'duel':
      return <Swords className="h-6 w-6" />;
    case 'cards':
      return <Layers className="h-6 w-6" />;
    case 'puzzle':
    default:
      return <Puzzle className="h-6 w-6" />;
  }
}

function formatPlayerRange(minPlayers: number, maxPlayers: number): string {
  return minPlayers === maxPlayers
    ? `${minPlayers} Players`
    : `${minPlayers}–${maxPlayers} Players`;
}

export function GameHub({
  snapshot,
  isOffline,
  wakeLockActive,
  onLaunchGame,
  onAddPlayer,
  onRemoveGuest,
  onLeaveRoom,
}: GameHubProps) {
  const isHostOrLocal = snapshot.mode === 'host' || snapshot.mode === 'local';
  const connectedPlayers = snapshot.players.filter((p) => p.connected);
  const canAddFriend = snapshot.mode === 'host' && snapshot.players.length < MAX_PLAYERS;
  const needsMorePlayers = snapshot.mode === 'host' && connectedPlayers.length < 2;
  const games = gameRegistry.list();

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-2xl flex-col px-4 py-5 sm:py-8">
      {/* Top Status Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 pb-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#161d28] border border-slate-700/70">
            <div className="grid grid-cols-2 gap-1 p-1.5">
              <span className="h-2 w-2 rounded-xs bg-[#f95738]" />
              <span className="h-2 w-2 rounded-xs bg-emerald-400" />
              <span className="h-2 w-2 rounded-xs bg-cyan-400" />
              <span className="h-2 w-2 rounded-xs bg-amber-400" />
            </div>
          </div>
          <div>
            <h1 className="text-lg font-bold text-white leading-tight">{snapshot.roomName}</h1>
            <p className="text-xs text-slate-400">
              {snapshot.mode === 'local'
                ? 'Pass-and-Play Mode'
                : snapshot.mode === 'host'
                  ? 'Hosting P2P Room'
                  : 'Connected to Host'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            title="Offline PWA Ready"
            className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 border border-emerald-500/20"
          >
            <WifiOff className="h-3 w-3" />
            {isOffline ? 'Offline Active' : 'Offline Ready'}
          </span>

          {wakeLockActive && (
            <span
              title="Screen Wake Lock active"
              className="inline-flex items-center gap-1 rounded-full bg-amber-400/12 px-2.5 py-1 text-[11px] font-semibold text-amber-300 border border-amber-400/20"
            >
              <Sun className="h-3 w-3" />
              Awake
            </span>
          )}

          <button
            id="btn-leave-room"
            type="button"
            onClick={onLeaveRoom}
            aria-label="Leave room"
            className="tactile-btn inline-flex items-center gap-1.5 rounded-xl bg-slate-800/90 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            Leave
          </button>
        </div>
      </header>

      {/* Connected Players Roster */}
      <section className="surface-panel rounded-3xl p-4 sm:p-5 mb-6 space-y-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-slate-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300">
              Players ({connectedPlayers.length}/{MAX_PLAYERS})
            </h2>
          </div>

          {canAddFriend && (
            <button
              id="btn-pair-another"
              type="button"
              onClick={onAddPlayer}
              className="tactile-btn inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-300"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Pair Friend via QR
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {snapshot.players.map((player) => {
            const meta = PLAYER_COLOR_META[player.color];
            const isMe = player.id === snapshot.localPlayerId;
            return (
              <div
                key={player.id}
                className={`relative flex items-center justify-between gap-2 rounded-2xl bg-slate-900/90 px-3 py-2.5 border ${
                  player.connected ? 'border-slate-700/70' : 'border-rose-500/30 opacity-60'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: meta.hex }}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 truncate text-xs font-bold text-white">
                      <span className="truncate">{player.name}</span>
                      {player.isHost && (
                        <Crown className="h-3 w-3 shrink-0 text-amber-400" />
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {!player.connected
                        ? 'Disconnected'
                        : isMe && snapshot.mode !== 'local'
                          ? 'You'
                          : meta.label}
                    </div>
                  </div>
                </div>

                {snapshot.mode === 'host' && !player.isHost && (
                  <button
                    type="button"
                    onClick={() => onRemoveGuest(player.id)}
                    aria-label={`Remove ${player.name}`}
                    className="rounded-lg p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}

          {snapshot.mode === 'host' &&
            Array.from({ length: Math.max(0, MAX_PLAYERS - snapshot.players.length) }).map(
              (_, idx) => (
                <button
                  key={`slot-${idx}`}
                  type="button"
                  onClick={onAddPlayer}
                  className="flex items-center justify-center gap-1.5 rounded-2xl border border-dashed border-slate-700/80 bg-slate-900/35 px-3 py-2.5 text-xs font-medium text-slate-500 hover:border-amber-400/50 hover:text-amber-300 transition-colors"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Open Slot
                </button>
              ),
            )}
        </div>

        {needsMorePlayers && (
          <p className="rounded-xl bg-amber-400/10 px-3.5 py-2 text-xs text-amber-200">
            Pair at least 1 nearby friend using <strong>Pair Friend via QR</strong> to play head-to-head, or leave and pick <strong>Pass-and-Play</strong> for single-device games.
          </p>
        )}
      </section>

      {/* Game Launcher Grid */}
      <main className="flex-1 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-300">
            Party Games
          </h2>
          {!isHostOrLocal && (
            <span className="text-xs text-slate-400">Waiting for Host to pick a game...</span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {games.map(({ manifest }) => {
            const tooFew = connectedPlayers.length < manifest.minPlayers;
            const tooMany = connectedPlayers.length > manifest.maxPlayers;
            const disabled = !isHostOrLocal || tooFew || tooMany;

            let launchLabel = `Play ${manifest.title}`;
            if (!isHostOrLocal) {
              launchLabel = 'Host Starts Game';
            } else if (tooFew) {
              launchLabel =
                manifest.minPlayers === 2
                  ? 'Pair a Friend First'
                  : `Need ${manifest.minPlayers}+ Players`;
            } else if (tooMany) {
              launchLabel = `Max ${manifest.maxPlayers} Players`;
            }

            return (
              <article
                key={manifest.id}
                className="surface-elevated flex flex-col justify-between rounded-3xl p-5 space-y-5"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div
                      className="flex h-12 w-12 items-center justify-center rounded-2xl"
                      style={{
                        backgroundColor: `${manifest.accentHex}22`,
                        color: manifest.accentHex,
                      }}
                    >
                      {renderGameIcon(manifest.icon)}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
                      <span className="rounded-lg bg-slate-900/90 px-2.5 py-1">
                        {formatPlayerRange(manifest.minPlayers, manifest.maxPlayers)}
                      </span>
                      <span className="rounded-lg bg-slate-900/90 px-2.5 py-1">
                        {manifest.durationLabel}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <h3 className="text-xl font-bold text-white">{manifest.title}</h3>
                    <p className="text-xs leading-relaxed text-slate-400">{manifest.tagline}</p>
                  </div>

                  <ul className="flex flex-wrap gap-1.5">
                    {manifest.highlights.map((item) => (
                      <li
                        key={item}
                        className="rounded-lg bg-slate-900/80 px-2.5 py-1 text-[11px] font-medium text-slate-300"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  id={`btn-launch-${manifest.id}`}
                  type="button"
                  disabled={disabled}
                  onClick={() => onLaunchGame(manifest.id)}
                  className="tactile-btn flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-45"
                  style={{
                    backgroundColor: manifest.accentHex,
                    color: manifest.buttonTextHex,
                  }}
                >
                  <Play className="h-4 w-4 fill-current" />
                  {launchLabel}
                </button>
              </article>
            );
          })}
        </div>
      </main>
    </div>
  );
}
