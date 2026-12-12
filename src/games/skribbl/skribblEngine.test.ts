import { describe, expect, it } from 'vitest';
import type { PlayerInfo } from '../../core/protocol/messages';
import {
  applySkribblAction,
  buildMaskedWord,
  createInitialSkribblState,
  isCloseGuess,
} from './skribblEngine';
import { SKRIBBL_WORD_BANK, pickWordChoices } from './wordBank';

const PLAYERS: PlayerInfo[] = [
  { id: 'p1', name: 'Alex', color: 'red', isHost: true, connected: true },
  { id: 'p2', name: 'Maya', color: 'green', isHost: false, connected: true },
  { id: 'p3', name: 'Sam', color: 'yellow', isHost: false, connected: true },
];

describe('wordBank & skribblEngine', () => {
  it('bundles at least 150 unique offline words', () => {
    expect(SKRIBBL_WORD_BANK.length).toBeGreaterThanOrEqual(150);
    const choices = pickWordChoices(3, ['pizza', 'rocket']);
    expect(choices).toHaveLength(3);
    expect(new Set(choices).size).toBe(3);
    expect(choices).not.toContain('pizza');
    expect(choices).not.toContain('rocket');
  });

  it('handles word selection, close guesses, scoring, and early round completion', () => {
    const init = createInitialSkribblState(PLAYERS, 1);
    const chosenWord = init.wordChoices[0];
    expect(init.phase).toBe('choosing_word');

    let state = applySkribblAction(init, { type: 'CHOOSE_WORD', word: chosenWord }, 'p1');
    expect(state.phase).toBe('drawing');
    expect(state.currentWord).toBe(chosenWord);
    expect(buildMaskedWord('ice cream', [0])).toBe('I _ _   _ _ _ _ _');

    // Close typo test
    expect(isCloseGuess('pizzz', 'pizza')).toBe(true);
    expect(isCloseGuess('banana', 'pizza')).toBe(false);

    // Wrong guess
    state = applySkribblAction(state, { type: 'SUBMIT_GUESS', text: 'definitely wrong' }, 'p2');
    expect(state.players[1].hasGuessed).toBe(false);

    // First correct guess
    state = applySkribblAction(
      state,
      { type: 'SUBMIT_GUESS', text: `  ${chosenWord.toUpperCase()}  ` },
      'p2',
    );
    expect(state.players[1].hasGuessed).toBe(true);
    expect(state.players[1].score).toBeGreaterThanOrEqual(450);
    expect(state.players[0].score).toBe(100); // Drawer bonus
    expect(state.phase).toBe('drawing'); // p3 hasn't guessed yet

    // Second correct guess completes the turn immediately
    state = applySkribblAction(state, { type: 'SUBMIT_GUESS', text: chosenWord }, 'p3');
    expect(state.phase).toBe('round_over');
    expect(state.players[0].score).toBe(200);
    expect(state.players[2].score).toBeGreaterThan(0);

    // Advance rotates to next drawer
    state = applySkribblAction(state, { type: 'NEXT_TURN' }, 'p1');
    expect(state.phase).toBe('choosing_word');
    expect(state.drawerIndex).toBe(1);
  });
});
