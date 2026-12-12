import type { PlayerColor, PlayerInfo } from '../../core/protocol/messages';
import { pickWordChoices } from './wordBank';

export const ROUND_DURATION_SEC = 75;
export const WORD_CHOICE_DURATION_SEC = 18;
export const ROUND_OVER_DURATION_SEC = 4;
export const DEFAULT_TOTAL_ROUNDS = 2;

export interface SkribblPlayerState {
  playerId: string;
  name: string;
  color: PlayerColor;
  score: number;
  hasGuessed: boolean;
}

export interface GuessFeedEntry {
  id: string;
  playerId: string | null;
  playerName: string;
  color?: PlayerColor;
  text: string;
  kind: 'guess' | 'close' | 'correct' | 'system';
}

export type SkribblPhase = 'choosing_word' | 'drawing' | 'round_over' | 'game_over';

export interface SkribblState {
  players: SkribblPlayerState[];
  round: number;
  totalRounds: number;
  drawerIndex: number;
  phase: SkribblPhase;
  wordChoices: string[];
  currentWord: string | null;
  revealedIndices: number[];
  timeLeft: number;
  usedWords: string[];
  feed: GuessFeedEntry[];
  roundPoints: Record<string, number>;
  turnCounter: number;
}

export type SkribblAction =
  | { type: 'CHOOSE_WORD'; word: string }
  | { type: 'SUBMIT_GUESS'; text: string }
  | { type: 'TICK' }
  | { type: 'NEXT_TURN' }
  | { type: 'RESTART' };

function makeFeedId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeGuess(input: string): string {
  return input.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Computes Levenshtein edit distance for "So close!" typo hints.
 */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export function isCloseGuess(guess: string, secretWord: string): boolean {
  const g = normalizeGuess(guess);
  const w = normalizeGuess(secretWord);
  if (!g || !w || g === w) return false;
  if (w.length < 4) return false;
  return editDistance(g, w) === 1;
}

export function buildMaskedWord(word: string | null, revealedIndices: readonly number[]): string {
  if (!word) return '';
  const revealed = new Set(revealedIndices);
  return word
    .split('')
    .map((ch, idx) => {
      if (ch === ' ' || ch === '-') return ch;
      return revealed.has(idx) ? ch.toUpperCase() : '_';
    })
    .join(' ');
}

export function calculateGuesserPoints(timeLeft: number, alreadyGuessedCount: number): number {
  const ratio = Math.max(0, Math.min(1, timeLeft / ROUND_DURATION_SEC));
  const speedPoints = Math.round(150 + ratio * 350);
  const rankPenalty = alreadyGuessedCount * 35;
  return Math.max(120, speedPoints - rankPenalty);
}

export function createInitialSkribblState(
  players: PlayerInfo[],
  totalRounds = DEFAULT_TOTAL_ROUNDS,
): SkribblState {
  const skribblPlayers: SkribblPlayerState[] = players.slice(0, 4).map((p) => ({
    playerId: p.id,
    name: p.name,
    color: p.color,
    score: 0,
    hasGuessed: false,
  }));

  const choices = pickWordChoices(3, []);
  const firstDrawer = skribblPlayers[0];

  return {
    players: skribblPlayers,
    round: 1,
    totalRounds,
    drawerIndex: 0,
    phase: 'choosing_word',
    wordChoices: choices,
    currentWord: null,
    revealedIndices: [],
    timeLeft: WORD_CHOICE_DURATION_SEC,
    usedWords: [],
    feed: [
      {
        id: makeFeedId('sys'),
        playerId: null,
        playerName: 'Skribbl',
        text: firstDrawer
          ? `${firstDrawer.name} is choosing a secret word...`
          : 'Waiting for players...',
        kind: 'system',
      },
    ],
    roundPoints: {},
    turnCounter: 1,
  };
}

function revealOneHintLetter(word: string, currentRevealed: number[]): number[] {
  const eligible: number[] = [];
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (ch !== ' ' && ch !== '-' && !currentRevealed.includes(i)) {
      eligible.push(i);
    }
  }
  // Never reveal more than ~40% of letters
  const letterCount = word.replace(/[^a-zA-Z]/g, '').length;
  const maxHints = Math.max(1, Math.floor(letterCount * 0.4));
  if (eligible.length === 0 || currentRevealed.length >= maxHints) {
    return currentRevealed;
  }
  const pick = eligible[Math.floor(Math.random() * eligible.length)];
  return [...currentRevealed, pick];
}

function advanceToNextTurn(state: SkribblState): SkribblState {
  const nextDrawerIndex = (state.drawerIndex + 1) % state.players.length;
  const completedCycle = nextDrawerIndex === 0;
  const nextRound = completedCycle ? state.round + 1 : state.round;

  if (nextRound > state.totalRounds) {
    return {
      ...state,
      phase: 'game_over',
      timeLeft: 0,
      wordChoices: [],
      feed: [
        ...state.feed.slice(-40),
        {
          id: makeFeedId('sys'),
          playerId: null,
          playerName: 'Skribbl',
          text: 'Game Over! Check the final podium!',
          kind: 'system',
        },
      ],
    };
  }

  const nextPlayers = state.players.map((p) => ({ ...p, hasGuessed: false }));
  const choices = pickWordChoices(3, state.usedWords);
  const nextDrawer = nextPlayers[nextDrawerIndex];

  return {
    ...state,
    players: nextPlayers,
    round: nextRound,
    drawerIndex: nextDrawerIndex,
    phase: 'choosing_word',
    wordChoices: choices,
    currentWord: null,
    revealedIndices: [],
    timeLeft: WORD_CHOICE_DURATION_SEC,
    roundPoints: {},
    turnCounter: state.turnCounter + 1,
    feed: [
      ...state.feed.slice(-40),
      {
        id: makeFeedId('sys'),
        playerId: null,
        playerName: 'Skribbl',
        text: `Round ${nextRound}: ${nextDrawer.name} is picking a word!`,
        kind: 'system',
      },
    ],
  };
}

function finishCurrentTurn(state: SkribblState, reason: string): SkribblState {
  return {
    ...state,
    phase: 'round_over',
    timeLeft: ROUND_OVER_DURATION_SEC,
    feed: [
      ...state.feed.slice(-40),
      {
        id: makeFeedId('sys'),
        playerId: null,
        playerName: 'Skribbl',
        text: `${reason} The word was "${state.currentWord ?? ''}".`,
        kind: 'system',
      },
    ],
  };
}

export function applySkribblAction(
  state: SkribblState,
  action: SkribblAction,
  actingPlayerId: string,
): SkribblState {
  if (action.type === 'RESTART') {
    return createInitialSkribblState(
      state.players.map((p, i) => ({
        id: p.playerId,
        name: p.name,
        color: p.color,
        isHost: i === 0,
        connected: true,
      })),
      state.totalRounds,
    );
  }

  if (state.phase === 'game_over') return state;

  const drawer = state.players[state.drawerIndex];

  if (action.type === 'CHOOSE_WORD') {
    if (state.phase !== 'choosing_word') return state;
    if (!drawer || drawer.playerId !== actingPlayerId) return state;
    if (!state.wordChoices.includes(action.word)) return state;

    return {
      ...state,
      phase: 'drawing',
      currentWord: action.word,
      wordChoices: [],
      revealedIndices: [],
      timeLeft: ROUND_DURATION_SEC,
      usedWords: [...state.usedWords, action.word],
      roundPoints: {},
      feed: [
        ...state.feed.slice(-40),
        {
          id: makeFeedId('sys'),
          playerId: null,
          playerName: 'Skribbl',
          text: `${drawer.name} started drawing! (${action.word.length} chars)`,
          kind: 'system',
        },
      ],
    };
  }

  if (action.type === 'SUBMIT_GUESS') {
    if (state.phase !== 'drawing' || !state.currentWord) return state;
    const rawText = action.text.trim();
    if (!rawText) return state;

    const guesser = state.players.find((p) => p.playerId === actingPlayerId);
    if (!guesser) return state;
    // Drawer and players who already guessed cannot guess again
    if (drawer && guesser.playerId === drawer.playerId) return state;
    if (guesser.hasGuessed) return state;

    const normalized = normalizeGuess(rawText);
    const target = normalizeGuess(state.currentWord);

    if (normalized === target) {
      const alreadyGuessedCount = state.players.filter((p) => p.hasGuessed).length;
      const guesserPts = calculateGuesserPoints(state.timeLeft, alreadyGuessedCount);
      const drawerBonus = 100;

      const nextPlayers = state.players.map((p) => {
        if (p.playerId === guesser.playerId) {
          return { ...p, score: p.score + guesserPts, hasGuessed: true };
        }
        if (drawer && p.playerId === drawer.playerId) {
          return { ...p, score: p.score + drawerBonus };
        }
        return p;
      });

      const nextRoundPoints: Record<string, number> = {
        ...state.roundPoints,
        [guesser.playerId]: (state.roundPoints[guesser.playerId] ?? 0) + guesserPts,
        ...(drawer
          ? { [drawer.playerId]: (state.roundPoints[drawer.playerId] ?? 0) + drawerBonus }
          : {}),
      };

      const nextFeed: GuessFeedEntry[] = [
        ...state.feed.slice(-40),
        {
          id: makeFeedId('ok'),
          playerId: guesser.playerId,
          playerName: guesser.name,
          color: guesser.color,
          text: `guessed the word! (+${guesserPts} pts)`,
          kind: 'correct',
        },
      ];

      const everyoneGuessed = nextPlayers
        .filter((p) => !drawer || p.playerId !== drawer.playerId)
        .every((p) => p.hasGuessed);

      const updated: SkribblState = {
        ...state,
        players: nextPlayers,
        roundPoints: nextRoundPoints,
        feed: nextFeed,
      };

      if (everyoneGuessed) {
        return finishCurrentTurn(updated, 'Everyone guessed it!');
      }
      return updated;
    }

    if (isCloseGuess(rawText, state.currentWord)) {
      return {
        ...state,
        feed: [
          ...state.feed.slice(-40),
          {
            id: makeFeedId('close'),
            playerId: guesser.playerId,
            playerName: guesser.name,
            color: guesser.color,
            text: `${rawText} — So close!`,
            kind: 'close',
          },
        ],
      };
    }

    return {
      ...state,
      feed: [
        ...state.feed.slice(-40),
        {
          id: makeFeedId('g'),
          playerId: guesser.playerId,
          playerName: guesser.name,
          color: guesser.color,
          text: rawText,
          kind: 'guess',
        },
      ],
    };
  }

  if (action.type === 'NEXT_TURN') {
    if (state.phase !== 'round_over') return state;
    return advanceToNextTurn(state);
  }

  if (action.type === 'TICK') {
    const nextTime = Math.max(0, state.timeLeft - 1);

    if (state.phase === 'choosing_word') {
      if (nextTime === 0 && state.wordChoices.length > 0 && drawer) {
        return applySkribblAction(
          state,
          { type: 'CHOOSE_WORD', word: state.wordChoices[0] },
          drawer.playerId,
        );
      }
      return { ...state, timeLeft: nextTime };
    }

    if (state.phase === 'drawing') {
      if (nextTime === 0) {
        return finishCurrentTurn({ ...state, timeLeft: 0 }, "Time's up!");
      }
      let nextRevealed = state.revealedIndices;
      if (state.currentWord && (nextTime === 42 || nextTime === 20)) {
        nextRevealed = revealOneHintLetter(state.currentWord, state.revealedIndices);
      }
      return {
        ...state,
        timeLeft: nextTime,
        revealedIndices: nextRevealed,
      };
    }

    if (state.phase === 'round_over') {
      if (nextTime === 0) {
        return advanceToNextTurn(state);
      }
      return { ...state, timeLeft: nextTime };
    }
  }

  return state;
}
