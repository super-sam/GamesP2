import type { PlayerColor, PlayerInfo } from '../../core/protocol/messages';

export const LUDO_HOME_STEP = 56;
export const LUDO_TRACK_LENGTH = 52;
export const LUDO_MAX_CONSECUTIVE_SIXES = 3;

export const START_TRACK_INDEX: Record<PlayerColor, number> = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

/** 4 colored start squares + 4 star squares (8 symmetric safe tiles) */
export const SAFE_TRACK_INDICES: ReadonlySet<number> = new Set([
  0, 8, 13, 21, 26, 34, 39, 47,
]);

export const STAR_TRACK_INDICES: ReadonlySet<number> = new Set([8, 21, 34, 47]);

/** 52 clockwise outer track coordinates on the 15x15 Ludo grid: [row, col] */
export const OUTER_TRACK_COORDS: readonly (readonly [number, number])[] = [
  // 0..4: Red start arm moving right
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  // 5..10: Moving up toward top
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],
  // 11..12: Top turn
  [0, 7], [0, 8],
  // 13..17: Green start arm moving down
  [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
  // 18..23: Moving right
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
  // 24..25: Right turn
  [7, 14], [8, 14],
  // 26..30: Yellow start arm moving left
  [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
  // 31..36: Moving down
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
  // 37..38: Bottom turn
  [14, 7], [14, 6],
  // 39..43: Blue start arm moving up
  [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
  // 44..49: Moving left
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  // 50..51: Left turn into Red home lane
  [7, 0], [6, 0],
] as const;

/** Private 5-tile colored home stretch for each player (steps 51..55) */
export const HOME_STRETCH_COORDS: Record<PlayerColor, readonly (readonly [number, number])[]> = {
  red: [
    [7, 1], [7, 2], [7, 3], [7, 4], [7, 5],
  ],
  green: [
    [1, 7], [2, 7], [3, 7], [4, 7], [5, 7],
  ],
  yellow: [
    [7, 13], [7, 12], [7, 11], [7, 10], [7, 9],
  ],
  blue: [
    [13, 7], [12, 7], [11, 7], [10, 7], [9, 7],
  ],
};

/** Base yard token resting slots on the 15x15 coordinate space */
export const BASE_SLOT_COORDS: Record<PlayerColor, readonly (readonly [number, number])[]> = {
  red: [
    [1.6, 1.6], [1.6, 3.4], [3.4, 1.6], [3.4, 3.4],
  ],
  green: [
    [1.6, 10.6], [1.6, 12.4], [3.4, 10.6], [3.4, 12.4],
  ],
  yellow: [
    [10.6, 10.6], [10.6, 12.4], [12.4, 10.6], [12.4, 12.4],
  ],
  blue: [
    [10.6, 1.6], [10.6, 3.4], [12.4, 1.6], [12.4, 3.4],
  ],
};

/** Home finish triangle resting points inside center 3x3 area */
export const HOME_FINISH_COORDS: Record<PlayerColor, readonly [number, number]> = {
  red: [7, 6.22],
  green: [6.22, 7],
  yellow: [7, 7.78],
  blue: [7.78, 7],
};

export interface LudoToken {
  id: number; // 0..3
  /** -1 = in base, 0..50 = outer track progress, 51..55 = home stretch, 56 = finished home */
  step: number;
}

export interface LudoPlayerState {
  playerId: string;
  name: string;
  color: PlayerColor;
  tokens: [LudoToken, LudoToken, LudoToken, LudoToken];
  finished: boolean;
}

export type LudoPhase = 'awaiting_roll' | 'awaiting_move' | 'finished';

export interface LudoState {
  players: LudoPlayerState[];
  currentTurnIndex: number;
  phase: LudoPhase;
  diceValue: number | null;
  rollCount: number;
  consecutiveSixes: number;
  movableTokenIds: number[];
  winnerId: string | null;
  lastEvent: string;
}

export type LudoAction =
  | { type: 'ROLL_DICE'; forcedRoll?: number }
  | { type: 'MOVE_TOKEN'; tokenId: number }
  | { type: 'RESTART' };

export function createInitialLudoState(players: PlayerInfo[]): LudoState {
  const activePlayers = players.slice(0, 4);
  const ludoPlayers: LudoPlayerState[] = activePlayers.map((p) => ({
    playerId: p.id,
    name: p.name,
    color: p.color,
    tokens: [
      { id: 0, step: -1 },
      { id: 1, step: -1 },
      { id: 2, step: -1 },
      { id: 3, step: -1 },
    ],
    finished: false,
  }));

  const first = ludoPlayers[0];
  return {
    players: ludoPlayers,
    currentTurnIndex: 0,
    phase: 'awaiting_roll',
    diceValue: null,
    rollCount: 0,
    consecutiveSixes: 0,
    movableTokenIds: [],
    winnerId: null,
    lastEvent: first ? `${first.name}'s turn — roll the dice!` : 'Ready to play Ludo',
  };
}

/**
 * Converts a player's token progress step (0..50) into global outer track index (0..51).
 * Returns null if the token is in base (-1), on home stretch (51..55), or finished (56).
 */
export function getGlobalTrackIndex(color: PlayerColor, step: number): number | null {
  if (step < 0 || step > 50) return null;
  return (START_TRACK_INDEX[color] + step) % LUDO_TRACK_LENGTH;
}

/**
 * Returns the visual [row, col] center coordinate on the 15x15 board for any token.
 */
export function getTokenBoardCoord(
  color: PlayerColor,
  tokenId: number,
  step: number,
): readonly [number, number] {
  if (step === -1) {
    return BASE_SLOT_COORDS[color][tokenId] ?? BASE_SLOT_COORDS[color][0];
  }
  if (step <= 50) {
    const idx = getGlobalTrackIndex(color, step)!;
    return OUTER_TRACK_COORDS[idx];
  }
  if (step <= 55) {
    return HOME_STRETCH_COORDS[color][step - 51];
  }
  return HOME_FINISH_COORDS[color];
}

export function canMoveToken(token: LudoToken, dice: number): boolean {
  if (token.step === LUDO_HOME_STEP) return false;
  if (token.step === -1) {
    return dice === 6;
  }
  return token.step + dice <= LUDO_HOME_STEP;
}

export function getMovableTokenIds(player: LudoPlayerState, dice: number): number[] {
  return player.tokens.filter((t) => canMoveToken(t, dice)).map((t) => t.id);
}

function getNextTurnIndex(players: LudoPlayerState[], currentIdx: number): number {
  const n = players.length;
  for (let offset = 1; offset <= n; offset++) {
    const candidate = (currentIdx + offset) % n;
    if (!players[candidate].finished) {
      return candidate;
    }
  }
  return currentIdx;
}

function rollDie(forced?: number): number {
  if (forced !== undefined && forced >= 1 && forced <= 6) {
    return Math.floor(forced);
  }
  return Math.floor(Math.random() * 6) + 1;
}

/**
 * Pure deterministic reducer for all Ludo rules:
 * - Roll 6 to exit base
 * - Safe star & start tiles protect tokens
 * - Captures return rival tokens to base & grant bonus roll
 * - Reaching home grants bonus roll
 * - Rolling 6 grants bonus roll (3 consecutive 6s forfeits turn)
 * - Exact roll required to enter home
 */
export function applyLudoAction(
  state: LudoState,
  action: LudoAction,
  actingPlayerId: string,
): LudoState {
  if (action.type === 'RESTART') {
    return createInitialLudoState(
      state.players.map((p, i) => ({
        id: p.playerId,
        name: p.name,
        color: p.color,
        isHost: i === 0,
        connected: true,
      })),
    );
  }

  if (state.phase === 'finished') return state;

  const currentPlayer = state.players[state.currentTurnIndex];
  if (!currentPlayer || currentPlayer.playerId !== actingPlayerId) {
    return state;
  }

  if (action.type === 'ROLL_DICE') {
    if (state.phase !== 'awaiting_roll') return state;

    const dice = rollDie(action.forcedRoll);
    const nextSixes = dice === 6 ? state.consecutiveSixes + 1 : 0;

    // Three consecutive 6s forfeits turn
    if (nextSixes >= LUDO_MAX_CONSECUTIVE_SIXES) {
      const nextTurnIdx = getNextTurnIndex(state.players, state.currentTurnIndex);
      const nextPlayer = state.players[nextTurnIdx];
      return {
        ...state,
        diceValue: dice,
        rollCount: state.rollCount + 1,
        consecutiveSixes: 0,
        phase: 'awaiting_roll',
        currentTurnIndex: nextTurnIdx,
        movableTokenIds: [],
        lastEvent: `${currentPlayer.name} rolled three 6s in a row — turn forfeited! ${nextPlayer.name}'s turn.`,
      };
    }

    const movable = getMovableTokenIds(currentPlayer, dice);
    if (movable.length === 0) {
      const nextTurnIdx = getNextTurnIndex(state.players, state.currentTurnIndex);
      const nextPlayer = state.players[nextTurnIdx];
      return {
        ...state,
        diceValue: dice,
        rollCount: state.rollCount + 1,
        consecutiveSixes: 0,
        phase: 'awaiting_roll',
        currentTurnIndex: nextTurnIdx,
        movableTokenIds: [],
        lastEvent: `${currentPlayer.name} rolled ${dice} with no valid moves. ${nextPlayer.name}'s turn.`,
      };
    }

    return {
      ...state,
      diceValue: dice,
      rollCount: state.rollCount + 1,
      consecutiveSixes: nextSixes,
      phase: 'awaiting_move',
      movableTokenIds: movable,
      lastEvent: `${currentPlayer.name} rolled a ${dice}! Pick a highlighted token.`,
    };
  }

  if (action.type === 'MOVE_TOKEN') {
    if (state.phase !== 'awaiting_move' || state.diceValue === null) return state;
    if (!state.movableTokenIds.includes(action.tokenId)) return state;

    const dice = state.diceValue;
    const nextPlayers: LudoPlayerState[] = state.players.map((p) => ({
      ...p,
      tokens: p.tokens.map((t) => ({ ...t })) as [
        LudoToken,
        LudoToken,
        LudoToken,
        LudoToken,
      ],
    }));

    const mover = nextPlayers[state.currentTurnIndex];
    const token = mover.tokens[action.tokenId];
    const wasInBase = token.step === -1;
    const targetStep = wasInBase ? 0 : token.step + dice;
    token.step = targetStep;

    let capturedNames: string[] = [];
    const targetTrackIdx = getGlobalTrackIndex(mover.color, targetStep);

    // Check capture on non-safe outer track tiles
    if (targetTrackIdx !== null && !SAFE_TRACK_INDICES.has(targetTrackIdx)) {
      for (const rival of nextPlayers) {
        if (rival.playerId === mover.playerId) continue;
        for (const rivalToken of rival.tokens) {
          const rivalTrackIdx = getGlobalTrackIndex(rival.color, rivalToken.step);
          if (rivalTrackIdx !== null && rivalTrackIdx === targetTrackIdx) {
            rivalToken.step = -1;
            if (!capturedNames.includes(rival.name)) {
              capturedNames.push(rival.name);
            }
          }
        }
      }
    }

    const reachedHome = targetStep === LUDO_HOME_STEP;
    const allHome = mover.tokens.every((t) => t.step === LUDO_HOME_STEP);
    if (allHome) {
      mover.finished = true;
      return {
        ...state,
        players: nextPlayers,
        phase: 'finished',
        movableTokenIds: [],
        consecutiveSixes: 0,
        winnerId: mover.playerId,
        lastEvent: `${mover.name} brought all 4 tokens home and wins Ludo Party!`,
      };
    }

    const earnedBonusRoll = dice === 6 || capturedNames.length > 0 || reachedHome;
    const nextTurnIdx = earnedBonusRoll
      ? state.currentTurnIndex
      : getNextTurnIndex(nextPlayers, state.currentTurnIndex);
    const nextPlayer = nextPlayers[nextTurnIdx];

    let message: string;
    if (capturedNames.length > 0) {
      message = `${mover.name} captured ${capturedNames.join(' & ')}! Bonus roll!`;
    } else if (reachedHome) {
      message = `${mover.name} reached Home! Bonus roll!`;
    } else if (wasInBase) {
      message = `${mover.name} exited base with a 6! Bonus roll!`;
    } else if (dice === 6) {
      message = `${mover.name} rolled a 6 — bonus roll!`;
    } else {
      message = `${mover.name} moved ${dice}. ${nextPlayer.name}'s turn!`;
    }

    return {
      ...state,
      players: nextPlayers,
      currentTurnIndex: nextTurnIdx,
      phase: 'awaiting_roll',
      consecutiveSixes: dice === 6 ? state.consecutiveSixes : 0,
      movableTokenIds: [],
      lastEvent: message,
    };
  }

  return state;
}
