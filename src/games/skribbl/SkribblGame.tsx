import {
  ArrowLeft,
  Clock,
  Eraser,
  Eye,
  EyeOff,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
  Trophy,
  Undo2,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { PLAYER_COLOR_META } from '../../core/protocol/messages';
import type { GameComponentProps } from '../../core/registry/gameModule';
import { SKRIBBL_MANIFEST } from './manifest';
import {
  applySkribblAction,
  buildMaskedWord,
  createInitialSkribblState,
  type SkribblAction,
  type SkribblState,
} from './skribblEngine';
import type { SkribblStreamPayload, SkribblStrokePoint } from './skribblStream';

const GAME_ID = SKRIBBL_MANIFEST.id;

interface StrokeRecord {
  id: string;
  color: string;
  size: number;
  points: SkribblStrokePoint[];
}

const CANVAS_BG = '#f8fafc';

const PALETTE = [
  '#0f172a', // Charcoal ink
  '#ffffff', // White
  '#f95738', // Coral Red
  '#fbbf24', // Amber
  '#10b981', // Emerald
  '#06b6d4', // Cyan
  '#2563eb', // Cobalt
  '#ec4899', // Magenta
  '#92400e', // Earth Brown
  '#64748b', // Slate
] as const;

const BRUSH_SIZES = [
  { label: 'Fine', value: 4 },
  { label: 'Medium', value: 10 },
  { label: 'Bold', value: 20 },
] as const;

function drawSegmentOnCtx(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  color: string,
  size: number,
  from: SkribblStrokePoint,
  to: SkribblStrokePoint,
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = (size / 500) * width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x * width, from.y * height);
  ctx.lineTo(to.x * width, to.y * height);
  ctx.stroke();
  ctx.restore();
}

function redrawCanvas(
  canvas: HTMLCanvasElement,
  strokes: readonly StrokeRecord[],
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, w, h);

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      drawSegmentOnCtx(ctx, w, h, stroke.color, stroke.size, p, {
        x: p.x + 0.0005,
        y: p.y + 0.0005,
      });
      continue;
    }
    for (let i = 1; i < stroke.points.length; i++) {
      drawSegmentOnCtx(
        ctx,
        w,
        h,
        stroke.color,
        stroke.size,
        stroke.points[i - 1],
        stroke.points[i],
      );
    }
  }
}

export function SkribblGame({
  peerManager,
  snapshot,
  onReturnHub,
}: GameComponentProps) {
  const isAuthority = snapshot.mode === 'host' || snapshot.mode === 'local';
  const seqRef = useRef(1);

  const [state, setState] = useState<SkribblState>(() =>
    createInitialSkribblState(snapshot.players),
  );

  // Local Pass-and-Play seat override keyed to turnCounter so new turns auto-focus the new drawer
  const [localSeatChoice, setLocalSeatChoice] = useState<{
    turn: number;
    playerId: string;
  } | null>(null);
  const [hideSecretChoice, setHideSecretChoice] = useState<{
    turn: number;
    hidden: boolean;
  } | null>(null);

  // Brush & Canvas state (turn-scoped stroke count resets automatically when turnCounter advances)
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<StrokeRecord[]>([]);
  const activeStrokeRef = useRef<StrokeRecord | null>(null);
  const [brushColor, setBrushColor] = useState<string>(PALETTE[0]);
  const [brushSize, setBrushSize] = useState<number>(BRUSH_SIZES[1].value);
  const [isErasing, setIsErasing] = useState(false);
  const [strokeCounter, setStrokeCounter] = useState<{ turn: number; count: number }>({
    turn: 1,
    count: 0,
  });

  // Guess input (turn-scoped so unsubmitted text never lingers across turns)
  const [guessDraft, setGuessDraft] = useState<{ turn: number; text: string }>({
    turn: 1,
    text: '',
  });
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const drawer = state.players[state.drawerIndex];
  const localSeatId =
    localSeatChoice && localSeatChoice.turn === state.turnCounter
      ? localSeatChoice.playerId
      : drawer?.playerId ?? snapshot.localPlayerId;
  const hideSecretInLocal =
    hideSecretChoice && hideSecretChoice.turn === state.turnCounter
      ? hideSecretChoice.hidden
      : false;
  const strokeCount = strokeCounter.turn === state.turnCounter ? strokeCounter.count : 0;

  const activePerspectiveId =
    snapshot.mode === 'local' ? localSeatId : snapshot.localPlayerId;
  const isDrawer = Boolean(drawer && drawer.playerId === activePerspectiveId);
  const myPlayerState = state.players.find((p) => p.playerId === activePerspectiveId);
  const guessText =
    !isDrawer && state.phase === 'drawing' && guessDraft.turn === state.turnCounter
      ? guessDraft.text
      : '';

  // Clear canvas pixels cleanly whenever a new turn starts
  useEffect(() => {
    strokesRef.current = [];
    activeStrokeRef.current = null;
    if (canvasRef.current) {
      redrawCanvas(canvasRef.current, []);
    }
  }, [state.turnCounter]);

  // Host broadcasts initial state on launch
  useEffect(() => {
    if (snapshot.mode === 'host') {
      peerManager.broadcastGameState(GAME_ID, seqRef.current++, state);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.matchId]);

  // Authority drives the 1-second round countdown timer
  useEffect(() => {
    if (!isAuthority || state.phase === 'game_over') return;
    const timer = setInterval(() => {
      setState((prev) => {
        const next = applySkribblAction(prev, { type: 'TICK' }, snapshot.localPlayerId);
        if (next !== prev && snapshot.mode === 'host') {
          peerManager.broadcastGameState(GAME_ID, seqRef.current++, next);
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isAuthority, state.phase, peerManager, snapshot.localPlayerId, snapshot.mode]);

  // Subscribe directly to PeerManager state, actions, and 60fps canvas stroke stream
  useEffect(() => {
    return peerManager.subscribeGameEvents({
      onGameState: (msg) => {
        if (snapshot.mode !== 'guest' || msg.gameId !== GAME_ID) return;
        setState(msg.state as SkribblState);
      },
      onGameAction: (msg) => {
        if (!isAuthority || msg.gameId !== GAME_ID) return;
        const action = msg.action as SkribblAction;
        setState((prev) => {
          const next = applySkribblAction(prev, action, msg.playerId);
          if (next !== prev && snapshot.mode === 'host') {
            peerManager.broadcastGameState(GAME_ID, seqRef.current++, next);
          }
          return next;
        });
      },
      onGameStream: (msg) => {
        if (msg.gameId !== GAME_ID) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const payload = msg.payload as SkribblStreamPayload;
        if (payload.type === 'STROKE_SEGMENT') {
          drawSegmentOnCtx(
            ctx,
            canvas.width,
            canvas.height,
            payload.color,
            payload.size,
            payload.from,
            payload.to,
          );
        } else if (payload.type === 'STROKE_COMMIT') {
          const exists = strokesRef.current.some((s) => s.id === payload.strokeId);
          if (!exists) {
            strokesRef.current = [
              ...strokesRef.current,
              {
                id: payload.strokeId,
                color: payload.color,
                size: payload.size,
                points: payload.points,
              },
            ];
            setStrokeCounter({ turn: state.turnCounter, count: strokesRef.current.length });
            redrawCanvas(canvas, strokesRef.current);
          }
        } else if (payload.type === 'CANVAS_CLEAR') {
          strokesRef.current = [];
          setStrokeCounter({ turn: state.turnCounter, count: 0 });
          redrawCanvas(canvas, []);
        } else if (payload.type === 'CANVAS_UNDO') {
          strokesRef.current = strokesRef.current.slice(0, -1);
          setStrokeCounter({ turn: state.turnCounter, count: strokesRef.current.length });
          redrawCanvas(canvas, strokesRef.current);
        }
      },
    });
  }, [peerManager, isAuthority, snapshot.mode, state.turnCounter]);

  // Auto-scroll guess feed
  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [state.feed.length]);

  // Initialize crisp canvas backing dimensions on mount
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 960;
    canvas.height = 600;
    redrawCanvas(canvas, strokesRef.current);
  }, []);

  const dispatchAction = useCallback(
    (action: SkribblAction, asPlayerId?: string) => {
      peerManager.sendGameAction(GAME_ID, action, asPlayerId ?? activePerspectiveId);
    },
    [peerManager, activePerspectiveId],
  );

  const getNormalizedPoint = (ev: ReactPointerEvent<HTMLCanvasElement>): SkribblStrokePoint => {
    const rect = ev.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
    };
  };

  const canDrawNow = isDrawer && state.phase === 'drawing';
  const effectiveColor = isErasing ? CANVAS_BG : brushColor;
  const effectiveSize = isErasing ? brushSize * 1.8 : brushSize;

  const handlePointerDown = (ev: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!canDrawNow) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const pt = getNormalizedPoint(ev);
    const stroke: StrokeRecord = {
      id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      color: effectiveColor,
      size: effectiveSize,
      points: [pt],
    };
    activeStrokeRef.current = stroke;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      drawSegmentOnCtx(ctx, canvas.width, canvas.height, stroke.color, stroke.size, pt, {
        x: pt.x + 0.0005,
        y: pt.y + 0.0005,
      });
    }
  };

  const handlePointerMove = (ev: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!canDrawNow || !activeStrokeRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stroke = activeStrokeRef.current;
    const pt = getNormalizedPoint(ev);
    const prev = stroke.points[stroke.points.length - 1];
    const distSq = (pt.x - prev.x) ** 2 + (pt.y - prev.y) ** 2;
    if (distSq < 0.00001) return; // skip sub-pixel jitter

    stroke.points.push(pt);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      drawSegmentOnCtx(ctx, canvas.width, canvas.height, stroke.color, stroke.size, prev, pt);
    }

    peerManager.sendGameStream<SkribblStreamPayload>(
      GAME_ID,
      {
        type: 'STROKE_SEGMENT',
        strokeId: stroke.id,
        color: stroke.color,
        size: stroke.size,
        from: prev,
        to: pt,
      },
      activePerspectiveId,
    );
  };

  const finishStroke = () => {
    const stroke = activeStrokeRef.current;
    if (!stroke) return;
    activeStrokeRef.current = null;
    strokesRef.current = [...strokesRef.current, stroke];
    setStrokeCounter({ turn: state.turnCounter, count: strokesRef.current.length });
    peerManager.sendGameStream<SkribblStreamPayload>(
      GAME_ID,
      {
        type: 'STROKE_COMMIT',
        strokeId: stroke.id,
        color: stroke.color,
        size: stroke.size,
        points: stroke.points,
      },
      activePerspectiveId,
    );
  };

  const handleClearCanvas = () => {
    if (!canDrawNow) return;
    strokesRef.current = [];
    setStrokeCounter({ turn: state.turnCounter, count: 0 });
    if (canvasRef.current) redrawCanvas(canvasRef.current, []);
    peerManager.sendGameStream<SkribblStreamPayload>(
      GAME_ID,
      { type: 'CANVAS_CLEAR' },
      activePerspectiveId,
    );
  };

  const handleUndoStroke = () => {
    if (!canDrawNow || strokesRef.current.length === 0) return;
    strokesRef.current = strokesRef.current.slice(0, -1);
    setStrokeCounter({ turn: state.turnCounter, count: strokesRef.current.length });
    if (canvasRef.current) redrawCanvas(canvasRef.current, strokesRef.current);
    peerManager.sendGameStream<SkribblStreamPayload>(
      GAME_ID,
      { type: 'CANVAS_UNDO' },
      activePerspectiveId,
    );
  };

  const handleGuessSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    if (!guessText.trim()) return;
    dispatchAction({ type: 'SUBMIT_GUESS', text: guessText });
    setGuessDraft({ turn: state.turnCounter, text: '' });
  };

  const sortedLeaderboard = useMemo(
    () => [...state.players].sort((a, b) => b.score - a.score),
    [state.players],
  );

  const displayedPrompt = useMemo(() => {
    if (state.phase === 'choosing_word') {
      return isDrawer ? 'Pick a word to draw' : `${drawer?.name ?? 'Drawer'} is picking a word...`;
    }
    if (state.phase === 'round_over') {
      return state.currentWord?.toUpperCase() ?? '';
    }
    if (isDrawer && !hideSecretInLocal) {
      return state.currentWord?.toUpperCase() ?? '';
    }
    if (myPlayerState?.hasGuessed) {
      return state.currentWord?.toUpperCase() ?? '';
    }
    return buildMaskedWord(state.currentWord, state.revealedIndices);
  }, [
    state.phase,
    state.currentWord,
    state.revealedIndices,
    isDrawer,
    hideSecretInLocal,
    drawer,
    myPlayerState?.hasGuessed,
  ]);

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-4xl flex-col px-3 py-3 sm:px-4 sm:py-5">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex items-center gap-2">
          <button
            id="btn-skribbl-back-hub"
            type="button"
            onClick={onReturnHub}
            disabled={snapshot.mode === 'guest'}
            className="tactile-btn inline-flex items-center gap-1.5 rounded-xl bg-slate-800/90 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <ArrowLeft className="h-4 w-4" />
            {snapshot.mode === 'guest' ? 'Skribbl' : 'Hub'}
          </button>

          <span className="rounded-xl bg-slate-900/90 px-3 py-2 text-xs font-bold text-slate-300 border border-slate-800">
            Round {Math.min(state.round, state.totalRounds)}/{state.totalRounds}
          </span>
        </div>

        {/* Center Word Banner */}
        <div className="flex items-center gap-2 rounded-2xl bg-slate-900/95 px-4 py-2 border border-slate-700/70">
          <span className="font-mono text-sm sm:text-base font-bold tracking-[0.18em] text-amber-300">
            {displayedPrompt || 'SKRIBBL'}
          </span>
          {snapshot.mode === 'local' && isDrawer && state.phase === 'drawing' && (
            <button
              type="button"
              onClick={() =>
                setHideSecretChoice({ turn: state.turnCounter, hidden: !hideSecretInLocal })
              }
              title={hideSecretInLocal ? 'Reveal secret word' : 'Hide secret word'}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              {hideSecretInLocal ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            </button>
          )}
        </div>

        {/* Timer */}
        <div
          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 font-mono text-sm font-bold ${
            state.timeLeft <= 12 && state.phase === 'drawing'
              ? 'bg-rose-500/20 text-rose-300'
              : 'bg-slate-900/90 text-cyan-300 border border-slate-800'
          }`}
        >
          <Clock className="h-4 w-4" />
          <span>{state.timeLeft}s</span>
        </div>
      </header>

      {/* Pass-and-Play Seat Switcher */}
      {snapshot.mode === 'local' && state.phase !== 'game_over' && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-slate-900/80 px-3 py-2 border border-slate-800">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Pass-and-Play View:
          </span>
          {state.players.map((p) => {
            const isSeatDrawer = drawer?.playerId === p.playerId;
            const selected = activePerspectiveId === p.playerId;
            return (
              <button
                key={p.playerId}
                id={`btn-seat-${p.playerId}`}
                type="button"
                onClick={() =>
                  setLocalSeatChoice({ turn: state.turnCounter, playerId: p.playerId })
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-semibold transition-colors ${
                  selected
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: PLAYER_COLOR_META[p.color].hex }}
                />
                {p.name}
                {isSeatDrawer && <Pencil className="h-3 w-3" />}
              </button>
            );
          })}
        </div>
      )}

      {/* Score Strip */}
      <div className="grid grid-cols-2 gap-2 pb-3 sm:grid-cols-4">
        {state.players.map((p) => {
          const isPlayerDrawer = drawer?.playerId === p.playerId;
          const meta = PLAYER_COLOR_META[p.color];
          return (
            <div
              key={p.playerId}
              className={`flex items-center justify-between rounded-2xl px-3 py-2 border ${
                p.hasGuessed
                  ? 'bg-emerald-500/12 border-emerald-500/30'
                  : isPlayerDrawer
                    ? 'bg-slate-800 border-cyan-400/50'
                    : 'bg-slate-900/75 border-slate-800/90'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: meta.hex }}
                />
                <span className="truncate text-xs font-bold text-white">{p.name}</span>
                {isPlayerDrawer && <Pencil className="h-3 w-3 shrink-0 text-cyan-400" />}
              </div>
              <span className="font-mono text-xs font-bold text-amber-300">{p.score}</span>
            </div>
          );
        })}
      </div>

      {/* Main Play Area: Canvas + Live Guess Feed */}
      <div className="grid flex-1 grid-cols-1 gap-3 lg:grid-cols-[1fr_290px]">
        {/* Canvas Column */}
        <div className="flex flex-col gap-3">
          <div className="surface-panel relative overflow-hidden rounded-3xl p-2">
            <canvas
              ref={canvasRef}
              id="skribbl-canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
              className={`aspect-[16/10] w-full rounded-2xl bg-slate-50 touch-none select-none ${
                canDrawNow ? 'cursor-crosshair' : 'cursor-default'
              }`}
            />

            {/* Word Choice Overlay */}
            {state.phase === 'choosing_word' && (
              <div className="absolute inset-0 flex items-center justify-center rounded-3xl bg-slate-950/85 p-4 backdrop-blur-sm">
                <div className="surface-elevated w-full max-w-sm rounded-3xl p-5 text-center space-y-4">
                  {isDrawer ? (
                    <>
                      <div className="space-y-1">
                        <span className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                          Your Turn to Draw
                        </span>
                        <h2 className="text-lg font-bold text-white">Choose a Secret Word</h2>
                      </div>
                      <div className="grid grid-cols-1 gap-2.5">
                        {state.wordChoices.map((word, idx) => (
                          <button
                            key={word}
                            id={`btn-word-choice-${idx}`}
                            type="button"
                            onClick={() => dispatchAction({ type: 'CHOOSE_WORD', word })}
                            className="tactile-btn rounded-2xl bg-slate-800 px-4 py-3 text-base font-bold capitalize text-white border border-slate-700 hover:border-cyan-400 hover:bg-slate-700"
                          >
                            {word}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="space-y-2 py-4">
                      <Pencil className="mx-auto h-7 w-7 text-cyan-400" />
                      <h2 className="text-lg font-bold text-white">
                        {drawer?.name} is choosing a word...
                      </h2>
                      <p className="text-xs text-slate-400">
                        Get ready to guess as fast as you can for bonus points!
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Round Over Overlay */}
            {state.phase === 'round_over' && (
              <div className="absolute inset-0 flex items-center justify-center rounded-3xl bg-slate-950/80 p-4 backdrop-blur-sm">
                <div className="surface-elevated w-full max-w-xs rounded-3xl p-5 text-center space-y-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
                    Turn Complete
                  </span>
                  <h2 className="text-2xl font-bold capitalize text-white">
                    {state.currentWord}
                  </h2>
                  <div className="space-y-1 text-xs text-slate-300">
                    {state.players.map((p) => {
                      const gained = state.roundPoints[p.playerId] ?? 0;
                      return (
                        <div key={p.playerId} className="flex items-center justify-between px-2">
                          <span>{p.name}</span>
                          <span className="font-mono font-bold text-emerald-400">
                            {gained > 0 ? `+${gained}` : '+0'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {isAuthority && (
                    <button
                      type="button"
                      onClick={() => dispatchAction({ type: 'NEXT_TURN' })}
                      className="tactile-btn mt-1 w-full rounded-xl bg-cyan-400 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300"
                    >
                      Next Drawer ({state.timeLeft}s)
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Final Podium Overlay */}
            {state.phase === 'game_over' && (
              <div className="absolute inset-0 flex items-center justify-center overflow-y-auto rounded-3xl bg-slate-950/90 p-3 backdrop-blur-sm">
                <div className="surface-elevated my-auto w-full max-w-sm rounded-3xl p-4 sm:p-5 text-center space-y-3">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-400/20 text-amber-300">
                    <Trophy className="h-6 w-6" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-2xl font-bold text-white">
                      {sortedLeaderboard[0]?.name} Wins!
                    </h2>
                    <p className="text-xs text-slate-400">Final Skribbl Standings</p>
                  </div>

                  <div className="space-y-2 text-left">
                    {sortedLeaderboard.map((p, rank) => (
                      <div
                        key={p.playerId}
                        className="flex items-center justify-between rounded-xl bg-slate-900/90 px-3.5 py-2.5 text-sm"
                      >
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono text-xs font-bold text-slate-400">
                            #{rank + 1}
                          </span>
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: PLAYER_COLOR_META[p.color].hex }}
                          />
                          <span className="font-bold text-white">{p.name}</span>
                        </div>
                        <span className="font-mono font-bold text-amber-300">{p.score} pts</span>
                      </div>
                    ))}
                  </div>

                  {isAuthority ? (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => dispatchAction({ type: 'RESTART' })}
                        className="tactile-btn inline-flex items-center justify-center gap-1.5 rounded-2xl bg-amber-400 px-4 py-3 text-xs font-bold text-slate-950 hover:bg-amber-300"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Play Again
                      </button>
                      <button
                        type="button"
                        onClick={onReturnHub}
                        className="tactile-btn rounded-2xl bg-slate-800 px-4 py-3 text-xs font-bold text-slate-200 hover:bg-slate-700"
                      >
                        Game Hub
                      </button>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">Waiting for Host...</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Drawing Toolbar (visible to active drawer) */}
          {isDrawer && (
            <section className="surface-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3">
              {/* Colors */}
              <div className="flex flex-wrap items-center gap-1.5">
                {PALETTE.map((hex) => {
                  const selected = !isErasing && brushColor === hex;
                  return (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Color ${hex}`}
                      onClick={() => {
                        setIsErasing(false);
                        setBrushColor(hex);
                      }}
                      className={`h-7 w-7 rounded-full border-2 transition-transform ${
                        selected
                          ? 'scale-110 border-amber-400 ring-2 ring-amber-400/40'
                          : 'border-slate-600/80 hover:scale-105'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
                <button
                  type="button"
                  aria-label="Eraser"
                  onClick={() => setIsErasing((v) => !v)}
                  className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-semibold border ${
                    isErasing
                      ? 'bg-amber-400 text-slate-950 border-amber-300'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  <Eraser className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Brush sizes + Undo/Clear */}
              <div className="flex items-center gap-1.5">
                {BRUSH_SIZES.map((sz) => (
                  <button
                    key={sz.value}
                    type="button"
                    aria-label={`${sz.label} brush`}
                    onClick={() => setBrushSize(sz.value)}
                    className={`flex h-8 w-8 items-center justify-center rounded-xl border ${
                      brushSize === sz.value
                        ? 'bg-cyan-400/20 border-cyan-400 text-cyan-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                    }`}
                  >
                    <span
                      className="rounded-full bg-current"
                      style={{
                        width: Math.max(4, sz.value * 0.7),
                        height: Math.max(4, sz.value * 0.7),
                      }}
                    />
                  </button>
                ))}

                <button
                  id="btn-canvas-undo"
                  type="button"
                  disabled={!canDrawNow || strokeCount === 0}
                  onClick={handleUndoStroke}
                  aria-label="Undo last stroke"
                  className="tactile-btn flex h-8 w-8 items-center justify-center rounded-xl bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  <Undo2 className="h-4 w-4" />
                </button>
                <button
                  id="btn-canvas-clear"
                  type="button"
                  disabled={!canDrawNow || strokeCount === 0}
                  onClick={handleClearCanvas}
                  aria-label="Clear canvas"
                  className="tactile-btn flex h-8 w-8 items-center justify-center rounded-xl bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 disabled:opacity-40"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </section>
          )}
        </div>

        {/* Live Guess Feed Column */}
        <aside className="surface-panel flex h-[280px] flex-col rounded-3xl p-3 lg:h-auto lg:min-h-[420px]">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2 px-1">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Live Guess Feed
            </h2>
            <span className="text-[10px] font-medium text-slate-500">
              {snapshot.mode === 'local' ? 'Local Sync' : 'P2P Stream'}
            </span>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto pr-1 text-xs">
            {state.feed.map((entry) => {
              if (entry.kind === 'system') {
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl bg-slate-900/90 px-2.5 py-1.5 text-slate-400"
                  >
                    {entry.text}
                  </div>
                );
              }
              if (entry.kind === 'correct') {
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl bg-emerald-500/15 px-2.5 py-1.5 font-semibold text-emerald-300"
                  >
                    {entry.playerName} {entry.text}
                  </div>
                );
              }
              if (entry.kind === 'close') {
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl bg-amber-400/15 px-2.5 py-1.5 text-amber-200"
                  >
                    <strong className="font-bold">{entry.playerName}:</strong> {entry.text}
                  </div>
                );
              }
              return (
                <div key={entry.id} className="rounded-xl bg-slate-900/60 px-2.5 py-1.5 text-slate-200">
                  <strong
                    className="font-bold mr-1"
                    style={
                      entry.color ? { color: PLAYER_COLOR_META[entry.color].hex } : undefined
                    }
                  >
                    {entry.playerName}:
                  </strong>
                  <span>{entry.text}</span>
                </div>
              );
            })}
            <div ref={feedEndRef} />
          </div>

          {/* Guess Input */}
          <form onSubmit={handleGuessSubmit} className="mt-2.5 flex items-center gap-2">
            <input
              id="input-skribbl-guess"
              type="text"
              value={guessText}
              onChange={(e) =>
                setGuessDraft({ turn: state.turnCounter, text: e.target.value })
              }
              disabled={
                isDrawer || state.phase !== 'drawing' || Boolean(myPlayerState?.hasGuessed)
              }
              placeholder={
                isDrawer
                  ? 'You are drawing...'
                  : myPlayerState?.hasGuessed
                    ? 'You guessed it!'
                    : 'Type your guess...'
              }
              className="w-full rounded-xl bg-slate-950 px-3 py-2.5 text-xs font-medium text-white placeholder:text-slate-500 border border-slate-700/80 focus:border-cyan-400 focus:outline-none disabled:opacity-50"
            />
            <button
              id="btn-skribbl-send-guess"
              type="submit"
              disabled={
                isDrawer ||
                state.phase !== 'drawing' ||
                Boolean(myPlayerState?.hasGuessed) ||
                !guessText.trim()
              }
              aria-label="Send guess"
              className="tactile-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-400 text-slate-950 hover:bg-cyan-300 disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </aside>
      </div>
    </div>
  );
}

export default SkribblGame;
