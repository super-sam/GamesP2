import { describe, expect, it } from 'vitest';
import type { GameModule } from './gameModule';
import { GameRegistry } from './gameRegistry';

function makeMockModule(overrides: Partial<GameModule['manifest']>): GameModule {
  return {
    manifest: {
      id: 'mock-game',
      title: 'Mock Game',
      tagline: 'Test game for registry verification',
      category: 'party',
      minPlayers: 2,
      maxPlayers: 4,
      durationLabel: '5 min',
      accentHex: '#f95738',
      buttonTextHex: '#ffffff',
      highlights: ['Offline', 'Fast'],
      tags: ['party', 'quick'],
      icon: 'ludo',
      offlineReady: true,
      supportsPassAndPlay: true,
      ...overrides,
    },
    load: async () => ({ default: () => null }),
  };
}

describe('GameRegistry', () => {
  it('registers, retrieves, lists in insertion order, and rejects duplicates', () => {
    const registry = new GameRegistry();
    const alpha = makeMockModule({ id: 'alpha', title: 'Alpha Board' });
    const beta = makeMockModule({ id: 'beta', title: 'Beta Draw' });

    registry.register(alpha);
    registry.register(beta);

    expect(registry.has('alpha')).toBe(true);
    expect(registry.get('beta')?.manifest.title).toBe('Beta Draw');
    expect(registry.list().map((m) => m.manifest.id)).toEqual(['alpha', 'beta']);
    expect(() => registry.register(alpha)).toThrow(/already registered/i);
  });

  it('rejects invalid player bounds or empty IDs', () => {
    const registry = new GameRegistry();
    expect(() => registry.register(makeMockModule({ id: '   ' }))).toThrow();
    expect(() =>
      registry.register(makeMockModule({ id: 'broken', minPlayers: 4, maxPlayers: 2 })),
    ).toThrow(/Invalid player range/);
  });

  it('filters by query, player-count presets, room size, and category', () => {
    const registry = new GameRegistry();
    registry.register(
      makeMockModule({
        id: 'duel',
        title: 'Blitz Duel',
        category: 'duel',
        minPlayers: 2,
        maxPlayers: 2,
        tags: ['chess', 'head-to-head'],
      }),
    );
    registry.register(
      makeMockModule({
        id: 'psych',
        title: 'Psych Bluff',
        category: 'party',
        minPlayers: 3,
        maxPlayers: 8,
        tags: ['bluff', 'trivia'],
      }),
    );
    registry.register(
      makeMockModule({
        id: 'ludo',
        title: 'Ludo Party',
        category: 'board',
        minPlayers: 2,
        maxPlayers: 4,
        tags: ['dice', 'board'],
      }),
    );

    expect(registry.filter({ query: 'bluff' }).map((m) => m.manifest.id)).toEqual(['psych']);
    expect(registry.filter({ playerFilter: '2p' }).map((m) => m.manifest.id)).toEqual([
      'duel',
      'ludo',
    ]);
    expect(registry.filter({ playerFilter: '3-4p' }).map((m) => m.manifest.id)).toEqual([
      'psych',
      'ludo',
    ]);
    expect(
      registry
        .filter({ playerFilter: 'fits-room', roomPlayerCount: 2 })
        .map((m) => m.manifest.id),
    ).toEqual(['duel', 'ludo']);
    expect(
      registry
        .filter({ playerFilter: 'fits-room', roomPlayerCount: 3 })
        .map((m) => m.manifest.id),
    ).toEqual(['psych', 'ludo']);
    expect(registry.filter({ category: 'board' }).map((m) => m.manifest.id)).toEqual(['ludo']);
  });

  it('handles case-insensitive whitespace-trimmed queries, combined criteria, and zero matches', () => {
    const registry = new GameRegistry();
    registry.register(
      makeMockModule({
        id: 'duel',
        title: 'Connect Four Blitz',
        tagline: 'Drop discs in a classic 2-player vertical duel',
        category: 'duel',
        minPlayers: 2,
        maxPlayers: 2,
        highlights: ['Gravity drop', 'Instant rematch'],
        tags: ['connect4', '2p', 'strategy'],
      }),
    );
    registry.register(
      makeMockModule({
        id: 'skribbl',
        title: 'Skribbl Offline',
        tagline: 'Draw party words while friends guess live',
        category: 'drawing',
        minPlayers: 2,
        maxPlayers: 4,
        highlights: ['160+ offline words', 'Smooth live strokes'],
        tags: ['drawing', 'pictionary'],
      }),
    );

    // Case-insensitive + surrounding whitespace matches highlights & tags
    expect(registry.filter({ query: '  GRAVITY DROP  ' }).map((m) => m.manifest.id)).toEqual([
      'duel',
    ]);
    expect(registry.filter({ query: '  PICTIONARY ' }).map((m) => m.manifest.id)).toEqual([
      'skribbl',
    ]);

    // Combined query + playerFilter narrows via logical AND
    expect(
      registry
        .filter({ query: 'duel', playerFilter: '3-4p' })
        .map((m) => m.manifest.id),
    ).toEqual([]);
    expect(
      registry
        .filter({ query: 'duel', playerFilter: '2p' })
        .map((m) => m.manifest.id),
    ).toEqual(['duel']);

    // Single connected player returns empty for 2+ player catalog under fits-room
    expect(
      registry.filter({ playerFilter: 'fits-room', roomPlayerCount: 1 }),
    ).toEqual([]);

    // Non-matching query returns empty list
    expect(registry.filter({ query: 'nonexistent-xyz' })).toEqual([]);
  });

  it('supports unregister and clear without stale insertion order entries', () => {
    const registry = new GameRegistry();
    registry.register(makeMockModule({ id: 'one' }));
    registry.register(makeMockModule({ id: 'two' }));

    expect(registry.unregister('one')).toBe(true);
    expect(registry.unregister('one')).toBe(false);
    expect(registry.has('one')).toBe(false);
    expect(registry.list().map((m) => m.manifest.id)).toEqual(['two']);

    registry.clear();
    expect(registry.list()).toEqual([]);
  });
});
