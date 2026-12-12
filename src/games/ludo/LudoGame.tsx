import { ArrowLeft, Dices, RotateCcw, Sparkles, Trophy } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAYER_COLOR_META,
  type PlayerColor,
} from '../../core/protocol/messages';
import type { PeerManager, PeerSnapshot } from '../../core/webrtc/PeerManager';
import {
  BASE_SLOT_COORDS,
  HOME_STRETCH_COORDS,
  LUDO_HOME_STEP,
  OUTER_TRACK_COORDS,
  STAR_TRACK_INDICES,
  START_TRACK_INDEX,
  applyLudoAction,
  createInitialLudoState,
  getTokenBoardCoord,
  type LudoAction,
  type LudoState,
} from './ludoEngine';

interface LudoGameProps {
  peerManager: PeerManager;
  snapshot: PeerSnapshot;
  onReturnHub: () => void;
}

const CELL = 40;
const BOARD_PX = CELL * 15; // 600x600 crisp vector coordinate space

const COLOR_HEX: Record<PlayerColor, string> = {
  red: '#f95738',
  green: '#10b981',
  yellow: '#fbbf24',
  blue: '#06b6d4',
};

const COLOR_DARK: Record<PlayerColor, string> = {
  red: '#5c1e15',
  green: '#0b4432',
  yellow: '#5b410a',
  blue: '#0b4250',
};

const COLOR_SOFT_TILE: Record<PlayerColor, string> = {
  red: '#3a1d1c',
  green: '#14332a',
  yellow: '#382d14',
  blue: '#13313b',
};

function DiceFace({ value, rolling }: { value: number | null; rolling: boolean }) {
  const pipsMap: Record<number, number[]> = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };
  const pips = value ? pipsMap[value] ?? [] : [];

  if (value === null) {
    return (
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-800/90 text-slate-400 border-2 border-slate-700/80 shadow-inner">
        <Dices className="h-6 w-6" />
      </div>
    );
  }

  return (
    <div
      className={`grid h-14 w-14 grid-cols-3 grid-rows-3 place-items-center rounded-2xl bg-slate-100 p-2.5 shadow-lg shadow-black/40 border-2 border-white ${
        rolling ? 'animate-dice-tumble' : ''
      }`}
    >
      {Array.from({ length: 9 }).map((_, idx) => (
        <span
          key={idx}
          className={`h-2.5 w-2.5 rounded-full transition-opacity duration-150 ${
            pips.includes(idx) ? 'bg-slate-900 opacity-100' : 'opacity-0'
          }`}
        />
      ))}
    </div>
  );
}

export function LudoGame({
  peerManager,
  snapshot,
  onReturnHub,
}: LudoGameProps) {
  const isAuthority = snapshot.mode === 'host' || snapshot.mode === 'local';
  const seqRef = useRef(1);

  const [state, setState] = useState<LudoState>(() =>
    createInitialLudoState(snapshot.players),
  );

  // Host broadcasts initial state to guests on match start
  useEffect(() => {
    if (snapshot.mode === 'host') {
      peerManager.broadcastGameState('ludo', seqRef.current++, state);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.matchId]);

  // Subscribe directly to PeerManager game events (Host actions / Guest state sync)
  useEffect(() => {
    return peerManager.subscribeGameEvents({
      onGameState: (msg) => {
        if (snapshot.mode !== 'guest' || msg.gameId !== 'ludo') return;
        setState(msg.state as LudoState);
      },
      onGameAction: (msg) => {
        if (!isAuthority || msg.gameId !== 'ludo') return;
        const action = msg.action as LudoAction;
        setState((prev) => {
          const next = applyLudoAction(prev, action, msg.playerId);
          if (next !== prev && snapshot.mode === 'host') {
            peerManager.broadcastGameState('ludo', seqRef.current++, next);
          }
          return next;
        });
      },
    });
  }, [peerManager, isAuthority, snapshot.mode]);

  const currentPlayer = state.players[state.currentTurnIndex];
  const isMyTurn =
    snapshot.mode === 'local' ||
    (currentPlayer && currentPlayer.playerId === snapshot.localPlayerId);

  const actingId =
    snapshot.mode === 'local'
      ? currentPlayer?.playerId ?? snapshot.localPlayerId
      : snapshot.localPlayerId;

  const dispatchAction = (action: LudoAction) => {
    peerManager.sendGameAction('ludo', action, actingId);
  };

  // Group tokens occupying the exact same visual tile so stacked tokens fan out cleanly
  const tokenRenderItems = useMemo(() => {
    const groups = new Map<
      string,
      Array<{
        playerId: string;
        color: PlayerColor;
        tokenId: number;
        step: number;
        row: number;
        col: number;
        movable: boolean;
      }>
    >();

    for (const p of state.players) {
      const isTurnOwner = currentPlayer?.playerId === p.playerId;
      for (const token of p.tokens) {
        const [row, col] = getTokenBoardCoord(p.color, token.id, token.step);
        const key = `${row.toFixed(2)},${col.toFixed(2)}`;
        const movable =
          isTurnOwner &&
          isMyTurn &&
          state.phase === 'awaiting_move' &&
          state.movableTokenIds.includes(token.id);
        const list = groups.get(key) ?? [];
        list.push({
          playerId: p.playerId,
          color: p.color,
          tokenId: token.id,
          step: token.step,
          row,
          col,
          movable,
        });
        groups.set(key, list);
      }
    }

    const result: Array<{
      key: string;
      playerId: string;
      color: PlayerColor;
      tokenId: number;
      cx: number;
      cy: number;
      radius: number;
      movable: boolean;
      step: number;
    }> = [];

    const offsets: readonly (readonly [number, number])[] = [
      [-7, -7],
      [7, -7],
      [-7, 7],
      [7, 7],
    ];

    for (const list of groups.values()) {
      const multi = list.length > 1;
      list.forEach((item, idx) => {
        const [dx, dy] = multi ? offsets[idx % offsets.length] : [0, 0];
        result.push({
          key: `${item.playerId}-${item.tokenId}`,
          playerId: item.playerId,
          color: item.color,
          tokenId: item.tokenId,
          cx: (item.col + 0.5) * CELL + dx,
          cy: (item.row + 0.5) * CELL + dy,
          radius: multi ? 11.5 : 14.5,
          movable: item.movable,
          step: item.step,
        });
      });
    }

    // Render movable tokens last (on top) so they're always easy to tap
    return result.sort((a, b) => Number(a.movable) - Number(b.movable));
  }, [state.players, state.phase, state.movableTokenIds, currentPlayer, isMyTurn]);

  const winner = state.winnerId
    ? state.players.find((p) => p.playerId === state.winnerId)
    : null;

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-2xl flex-col px-3 py-4 sm:px-4 sm:py-6">
      {/* Top Bar */}
      <header className="flex items-center justify-between gap-2 pb-3">
        <button
          id="btn-ludo-back-hub"
          type="button"
          onClick={onReturnHub}
          disabled={snapshot.mode === 'guest'}
          className="tactile-btn inline-flex items-center gap-1.5 rounded-xl bg-slate-800/90 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
        >
          <ArrowLeft className="h-4 w-4" />
          {snapshot.mode === 'guest' ? 'Ludo Party' : 'Hub'}
        </button>

        <div className="flex items-center gap-2">
          <h1 className="text-base font-bold text-white">Ludo Party</h1>
          {snapshot.mode === 'local' && (
            <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">
              Pass &amp; Play
            </span>
          )}
        </div>

        {isAuthority ? (
          <button
            id="btn-ludo-restart"
            type="button"
            onClick={() => dispatchAction({ type: 'RESTART' })}
            className="tactile-btn inline-flex items-center gap-1 rounded-xl bg-slate-800/90 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        ) : (
          <div className="w-16" />
        )}
      </header>

      {/* Player Turn Score Strip */}
      <div className="grid grid-cols-2 gap-2 pb-3 sm:grid-cols-4">
        {state.players.map((p, idx) => {
          const isActive = idx === state.currentTurnIndex && state.phase !== 'finished';
          const homeCount = p.tokens.filter((t) => t.step === LUDO_HOME_STEP).length;
          const meta = PLAYER_COLOR_META[p.color];
          return (
            <div
              key={p.playerId}
              className={`flex items-center justify-between rounded-2xl px-3 py-2 transition-all ${
                isActive
                  ? 'bg-slate-800 ring-2'
                  : 'bg-slate-900/75 border border-slate-800/90 opacity-80'
              }`}
              style={isActive ? { boxShadow: `0 0 0 2px ${meta.hex}` } : undefined}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-3 w-3 shrink-0 rounded-full"
                  style={{ backgroundColor: meta.hex }}
                />
                <span className="truncate text-xs font-bold text-white">{p.name}</span>
              </div>
              <span className="shrink-0 font-mono text-[11px] font-bold text-slate-300">
                {homeCount}/4
              </span>
            </div>
          );
        })}
      </div>

      {/* Interactive SVG Ludo Board */}
      <div className="surface-panel relative mx-auto w-full max-w-[440px] rounded-3xl p-2 sm:p-2.5">
        <svg
          viewBox={`0 0 ${BOARD_PX} ${BOARD_PX}`}
          className="h-auto w-full select-none rounded-2xl bg-[#101620] touch-manipulation"
          role="img"
          aria-label="Interactive Ludo Board"
        >
          {/* Base Yard Quadrants (6x6 each) */}
          {(
            [
              { color: 'red' as PlayerColor, x: 0, y: 0 },
              { color: 'green' as PlayerColor, x: 9 * CELL, y: 0 },
              { color: 'yellow' as PlayerColor, x: 9 * CELL, y: 9 * CELL },
              { color: 'blue' as PlayerColor, x: 0, y: 9 * CELL },
            ] as const
          ).map(({ color, x, y }) => {
            const isOccupied = state.players.some((p) => p.color === color);
            return (
              <g key={color} opacity={isOccupied ? 1 : 0.42}>
                <rect
                  x={x}
                  y={y}
                  width={6 * CELL}
                  height={6 * CELL}
                  fill={COLOR_DARK[color]}
                  stroke="#1f2a3c"
                  strokeWidth={2}
                />
                <rect
                  x={x + 26}
                  y={y + 26}
                  width={6 * CELL - 52}
                  height={6 * CELL - 52}
                  rx={24}
                  fill="#0f151f"
                  stroke={COLOR_HEX[color]}
                  strokeWidth={3}
                  strokeOpacity={0.7}
                />
                {BASE_SLOT_COORDS[color].map(([r, c], slotIdx) => (
                  <circle
                    key={slotIdx}
                    cx={(c + 0.5) * CELL}
                    cy={(r + 0.5) * CELL}
                    r={18}
                    fill={COLOR_SOFT_TILE[color]}
                    stroke={COLOR_HEX[color]}
                    strokeWidth={2}
                    strokeOpacity={0.65}
                  />
                ))}
              </g>
            );
          })}

          {/* 52 Outer Track Tiles */}
          {OUTER_TRACK_COORDS.map(([row, col], idx) => {
            const startColor = (Object.keys(START_TRACK_INDEX) as PlayerColor[]).find(
              (c) => START_TRACK_INDEX[c] === idx,
            );
            const isStar = STAR_TRACK_INDICES.has(idx);
            const fill = startColor ? COLOR_HEX[startColor] : '#17202e';
            return (
              <g key={idx}>
                <rect
                  x={col * CELL}
                  y={row * CELL}
                  width={CELL}
                  height={CELL}
                  fill={fill}
                  fillOpacity={startColor ? 0.85 : 1}
                  stroke="#283548"
                  strokeWidth={1.25}
                />
                {(isStar || startColor) && (
                  <text
                    x={(col + 0.5) * CELL}
                    y={(row + 0.5) * CELL + 6}
                    textAnchor="middle"
                    fontSize={startColor ? 16 : 18}
                    fill={startColor ? '#0d1117' : '#fbbf24'}
                    opacity={startColor ? 0.85 : 0.9}
                  >
                    ★
                  </text>
                )}
              </g>
            );
          })}

          {/* Colored 5-Tile Home Stretches */}
          {(Object.keys(HOME_STRETCH_COORDS) as PlayerColor[]).map((color) =>
            HOME_STRETCH_COORDS[color].map(([row, col], idx) => (
              <rect
                key={`${color}-hs-${idx}`}
                x={col * CELL}
                y={row * CELL}
                width={CELL}
                height={CELL}
                fill={COLOR_HEX[color]}
                fillOpacity={0.28 + idx * 0.08}
                stroke="#283548"
                strokeWidth={1.25}
              />
            )),
          )}

          {/* Center 3x3 Home Finish Triangles */}
          <g>
            {/* Red Left Triangle */}
            <polygon
              points={`${6 * CELL},${6 * CELL} ${7.5 * CELL},${7.5 * CELL} ${6 * CELL},${9 * CELL}`}
              fill={COLOR_HEX.red}
              fillOpacity={0.85}
              stroke="#0d1117"
              strokeWidth={2}
            />
            {/* Green Top Triangle */}
            <polygon
              points={`${6 * CELL},${6 * CELL} ${9 * CELL},${6 * CELL} ${7.5 * CELL},${7.5 * CELL}`}
              fill={COLOR_HEX.green}
              fillOpacity={0.85}
              stroke="#0d1117"
              strokeWidth={2}
            />
            {/* Yellow Right Triangle */}
            <polygon
              points={`${9 * CELL},${6 * CELL} ${9 * CELL},${9 * CELL} ${7.5 * CELL},${7.5 * CELL}`}
              fill={COLOR_HEX.yellow}
              fillOpacity={0.85}
              stroke="#0d1117"
              strokeWidth={2}
            />
            {/* Blue Bottom Triangle */}
            <polygon
              points={`${6 * CELL},${9 * CELL} ${9 * CELL},${9 * CELL} ${7.5 * CELL},${7.5 * CELL}`}
              fill={COLOR_HEX.blue}
              fillOpacity={0.85}
              stroke="#0d1117"
              strokeWidth={2}
            />
            <circle
              cx={7.5 * CELL}
              cy={7.5 * CELL}
              r={16}
              fill="#0d1117"
              stroke="#e2e8f0"
              strokeWidth={2}
            />
            <text
              x={7.5 * CELL}
              y={7.5 * CELL + 5}
              textAnchor="middle"
              fontSize={14}
              fill="#fbbf24"
            >
              ♛
            </text>
          </g>

          {/* Animated Tokens */}
          {tokenRenderItems.map((item) => (
            <g
              key={item.key}
              onClick={() => {
                if (item.movable) {
                  dispatchAction({ type: 'MOVE_TOKEN', tokenId: item.tokenId });
                }
              }}
              style={{
                transform: `translate(${item.cx}px, ${item.cy}px)`,
                transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                cursor: item.movable ? 'pointer' : 'default',
              }}
            >
              {item.movable && (
                <circle
                  cx={0}
                  cy={0}
                  r={item.radius + 7}
                  fill="none"
                  stroke="#ffffff"
                  strokeWidth={3}
                  className="animate-token-pulse"
                />
              )}
              {/* Drop shadow */}
              <circle cx={0} cy={2.5} r={item.radius} fill="rgba(0,0,0,0.45)" />
              {/* Outer token body */}
              <circle
                cx={0}
                cy={0}
                r={item.radius}
                fill={COLOR_HEX[item.color]}
                stroke="#ffffff"
                strokeWidth={item.movable ? 3 : 2}
              />
              {/* Inner highlight pip */}
              <circle cx={0} cy={0} r={item.radius * 0.42} fill="#ffffff" fillOpacity={0.9} />
            </g>
          ))}
        </svg>

        {/* Winner Overlay */}
        {winner && (
          <div className="absolute inset-0 flex items-center justify-center rounded-3xl bg-slate-950/85 p-6 backdrop-blur-sm">
            <div className="surface-elevated w-full max-w-xs rounded-3xl p-6 text-center space-y-4">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400/20 text-amber-300">
                <Trophy className="h-8 w-8" />
              </div>
              <div className="space-y-1">
                <h2 className="text-2xl font-bold text-white">{winner.name} Wins!</h2>
                <p className="text-xs text-slate-400">All 4 tokens safely home</p>
              </div>
              {isAuthority ? (
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={() => dispatchAction({ type: 'RESTART' })}
                    className="tactile-btn w-full rounded-2xl bg-amber-400 px-4 py-3 text-sm font-bold text-slate-950 hover:bg-amber-300"
                  >
                    Play Again
                  </button>
                  <button
                    type="button"
                    onClick={onReturnHub}
                    className="tactile-btn w-full rounded-2xl bg-slate-800 px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    Return to Game Hub
                  </button>
                </div>
              ) : (
                <p className="text-xs text-slate-400">Waiting for Host to rematch or exit...</p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Turn Controls & Dice Tray */}
      <section className="surface-panel mt-3 rounded-3xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <DiceFace key={state.rollCount} value={state.diceValue} rolling={state.rollCount > 0} />
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                {currentPlayer && (
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: COLOR_HEX[currentPlayer.color] }}
                  />
                )}
                <span className="truncate text-sm font-bold text-white">
                  {currentPlayer?.name}&apos;s Turn
                </span>
              </div>
              <p className="text-xs text-slate-400 leading-snug">{state.lastEvent}</p>
            </div>
          </div>

          <button
            id="btn-ludo-roll"
            type="button"
            disabled={!isMyTurn || state.phase !== 'awaiting_roll'}
            onClick={() => dispatchAction({ type: 'ROLL_DICE' })}
            className="tactile-btn shrink-0 inline-flex items-center gap-2 rounded-2xl bg-[#f95738] px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-[#f95738]/25 hover:bg-[#ff6a4d] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Dices className="h-4 w-4" />
            {state.phase === 'awaiting_move' && isMyTurn ? 'Pick Token' : 'Roll Dice'}
          </button>
        </div>

        {/* Quick accessible token selector buttons when awaiting move */}
        {state.phase === 'awaiting_move' && isMyTurn && state.movableTokenIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-2.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300">
              <Sparkles className="h-3 w-3" />
              Tap a pulsing token or choose:
            </span>
            {state.movableTokenIds.map((tokenId) => {
              const token = currentPlayer?.tokens[tokenId];
              const label =
                token?.step === -1
                  ? `Token #${tokenId + 1} (Exit Base)`
                  : `Token #${tokenId + 1} (Step ${token?.step ?? 0})`;
              return (
                <button
                  key={tokenId}
                  id={`btn-ludo-move-${tokenId}`}
                  type="button"
                  onClick={() => dispatchAction({ type: 'MOVE_TOKEN', tokenId })}
                  className="tactile-btn rounded-xl bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 border border-slate-600/60"
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
