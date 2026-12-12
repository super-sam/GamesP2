import { describe, expect, it } from 'vitest';
import type { PlayerInfo } from '../../core/protocol/messages';
import {
  LUDO_HOME_STEP,
  SAFE_TRACK_INDICES,
  applyLudoAction,
  createInitialLudoState,
  getGlobalTrackIndex,
} from './ludoEngine';

const TWO_PLAYERS: PlayerInfo[] = [
  { id: 'p1', name: 'Red', color: 'red', isHost: true, connected: true },
  { id: 'p2', name: 'Green', color: 'green', isHost: false, connected: true },
];

describe('ludoEngine', () => {
  it('requires rolling a 6 to exit base and passes turn on non-6 when all tokens are in base', () => {
    const init = createInitialLudoState(TWO_PLAYERS);
    const afterRoll4 = applyLudoAction(init, { type: 'ROLL_DICE', forcedRoll: 4 }, 'p1');
    expect(afterRoll4.phase).toBe('awaiting_roll');
    expect(afterRoll4.currentTurnIndex).toBe(1);

    const afterRoll6 = applyLudoAction(init, { type: 'ROLL_DICE', forcedRoll: 6 }, 'p1');
    expect(afterRoll6.phase).toBe('awaiting_move');
    expect(afterRoll6.movableTokenIds).toEqual([0, 1, 2, 3]);

    const afterExit = applyLudoAction(afterRoll6, { type: 'MOVE_TOKEN', tokenId: 0 }, 'p1');
    expect(afterExit.players[0].tokens[0].step).toBe(0);
    // Bonus roll for rolling 6
    expect(afterExit.currentTurnIndex).toBe(0);
    expect(afterExit.phase).toBe('awaiting_roll');
  });

  it('captures opponent token on non-safe tile and awards bonus roll', () => {
    const state = createInitialLudoState(TWO_PLAYERS);
    // Place Green token at step 2 -> global track (13 + 2) = 15 (not safe)
    state.players[1].tokens[0].step = 2;
    expect(SAFE_TRACK_INDICES.has(getGlobalTrackIndex('green', 2)!)).toBe(false);

    // Place Red token at step 12 -> global track 12; rolling 3 lands on track 15!
    state.players[0].tokens[0].step = 12;

    const rolled = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 3 }, 'p1');
    const moved = applyLudoAction(rolled, { type: 'MOVE_TOKEN', tokenId: 0 }, 'p1');

    expect(moved.players[0].tokens[0].step).toBe(15);
    expect(moved.players[1].tokens[0].step).toBe(-1); // Sent back to base
    expect(moved.currentTurnIndex).toBe(0); // Bonus roll on capture!
  });

  it('protects tokens on safe star tiles from capture', () => {
    const state = createInitialLudoState(TWO_PLAYERS);
    // Track index 21 is a star safe tile: Green step 8 -> (13 + 8) = 21, Red step 18 + 3 = 21
    state.players[1].tokens[0].step = 8;
    state.players[0].tokens[0].step = 18;
    expect(SAFE_TRACK_INDICES.has(21)).toBe(true);

    const rolled = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 3 }, 'p1');
    const moved = applyLudoAction(rolled, { type: 'MOVE_TOKEN', tokenId: 0 }, 'p1');

    expect(moved.players[0].tokens[0].step).toBe(21);
    expect(moved.players[1].tokens[0].step).toBe(8); // Still safe!
    expect(moved.currentTurnIndex).toBe(1); // No capture bonus roll
  });

  it('forfeits turn on three consecutive sixes', () => {
    let state = createInitialLudoState(TWO_PLAYERS);
    state = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 6 }, 'p1');
    state = applyLudoAction(state, { type: 'MOVE_TOKEN', tokenId: 0 }, 'p1');
    state = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 6 }, 'p1');
    state = applyLudoAction(state, { type: 'MOVE_TOKEN', tokenId: 0 }, 'p1');
    // Third consecutive 6 forfeits turn
    state = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 6 }, 'p1');
    expect(state.currentTurnIndex).toBe(1);
    expect(state.consecutiveSixes).toBe(0);
  });

  it('requires exact roll to enter home and declares winner when all 4 tokens finish', () => {
    const state = createInitialLudoState(TWO_PLAYERS);
    state.players[0].tokens = [
      { id: 0, step: LUDO_HOME_STEP },
      { id: 1, step: LUDO_HOME_STEP },
      { id: 2, step: LUDO_HOME_STEP },
      { id: 3, step: 54 }, // Needs exact 2
    ];

    const overshoot = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 4 }, 'p1');
    expect(overshoot.currentTurnIndex).toBe(1); // No legal move

    const exact = applyLudoAction(state, { type: 'ROLL_DICE', forcedRoll: 2 }, 'p1');
    expect(exact.movableTokenIds).toEqual([3]);
    const won = applyLudoAction(exact, { type: 'MOVE_TOKEN', tokenId: 3 }, 'p1');
    expect(won.phase).toBe('finished');
    expect(won.winnerId).toBe('p1');
  });
});
