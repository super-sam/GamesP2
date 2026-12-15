import type { GameManifest } from '../../core/registry/gameModule';

export const LUDO_MANIFEST: GameManifest = {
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
  specPath: 'docs/designs/games/ludo.md',
};
