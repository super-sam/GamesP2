import { gameRegistry } from '../core/registry/gameRegistry';
import type { GameModule } from '../core/registry/gameModule';
import { ludoModule } from './ludo';

/**
 * Registered GamesP2 game modules.
 * Ludo Party is now a standalone GameModule; Skribbl Offline migrates in the next PR.
 */
const BUILTIN_GAMES: readonly GameModule[] = [
  ludoModule,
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
