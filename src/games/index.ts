import { gameRegistry } from '../core/registry/gameRegistry';
import type { GameModule } from '../core/registry/gameModule';

/**
 * Temporary thin adapters keeping Ludo and Skribbl playable on `main`
 * while each game is migrated to its own standalone module and EGM spec doc
 * in subsequent incremental PRs.
 */
const BUILTIN_GAMES: readonly GameModule[] = [
  {
    manifest: {
      id: 'ludo',
      title: 'Ludo Party',
      tagline:
        'Race all 4 tokens home across safe star tiles, ambush rivals, and chain bonus rolls.',
      category: 'board',
      minPlayers: 2,
      maxPlayers: 4,
      durationLabel: '10–15 min',
      accentHex: '#f95738',
      buttonTextHex: '#ffffff',
      highlights: ['Roll 6 to exit', 'Safe star tiles', 'Captures & bonus turns'],
      tags: ['ludo', 'board', 'dice', 'race', 'tokens', 'classic', 'family', '2-4'],
      icon: 'ludo',
      offlineReady: true,
      supportsPassAndPlay: true,
    },
    load: () => import('./ludo/LudoGame').then((m) => ({ default: m.LudoGame })),
  },
  {
    manifest: {
      id: 'skribbl',
      title: 'Skribbl Offline',
      tagline:
        'Draw from 160+ bundled party words while friends race to guess live over fast P2P.',
      category: 'drawing',
      minPlayers: 2,
      maxPlayers: 4,
      durationLabel: '5–10 min',
      accentHex: '#06b6d4',
      buttonTextHex: '#082f49',
      highlights: ['160+ offline words', 'Smooth live strokes', 'Speed-bonus scoring'],
      tags: ['skribbl', 'drawing', 'pictionary', 'sketch', 'guess', 'canvas', 'party', '2-4'],
      icon: 'skribbl',
      offlineReady: true,
      supportsPassAndPlay: true,
    },
    load: () => import('./skribbl/SkribblGame').then((m) => ({ default: m.SkribblGame })),
  },
];

/**
 * Idempotently registers all bundled GamesP2 game modules in the central GameRegistry.
 */
export function registerBuiltinGames(): void {
  for (const mod of BUILTIN_GAMES) {
    if (!gameRegistry.has(mod.manifest.id)) {
      gameRegistry.register(mod);
    }
  }
}
