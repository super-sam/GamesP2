import type { GameManifest } from '../../core/registry/gameModule';

export const SKRIBBL_MANIFEST: GameManifest = {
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
  specPath: 'docs/designs/games/skribbl.md',
};
