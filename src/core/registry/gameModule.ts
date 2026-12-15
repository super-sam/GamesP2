import type { ComponentType } from 'react';
import type { GameId } from '../protocol/messages';
import type { PeerManager, PeerSnapshot } from '../webrtc/PeerManager';

export type GameCategory = 'board' | 'drawing' | 'party' | 'word' | 'duel' | 'trivia';

export type GameIconKey = 'ludo' | 'skribbl' | 'psych' | 'duel' | 'cards' | 'puzzle';

export interface GameComponentProps {
  peerManager: PeerManager;
  snapshot: PeerSnapshot;
  onReturnHub: () => void;
}

/**
 * Declarative metadata for any game module registered in the GamesP2 ecosystem.
 * Used by GameHub for launcher cards, player-count eligibility, search/filtering,
 * and future on-demand offline game pack downloads.
 */
export interface GameManifest {
  /** Unique stable identifier (also used as WireMessage.gameId). */
  id: GameId;
  /** Human-readable display title shown on Hub cards. */
  title: string;
  /** Short 1–2 sentence pitch shown under the title. */
  tagline: string;
  /** Primary discovery category. */
  category: GameCategory;
  /** Minimum connected players required to launch (inclusive). */
  minPlayers: number;
  /** Maximum players supported by this game (inclusive). */
  maxPlayers: number;
  /** Estimated match duration label (e.g. '10–15 min'). */
  durationLabel: string;
  /** Primary brand accent hex color (e.g. '#f95738'). */
  accentHex: string;
  /** Launch button foreground text hex for contrast. */
  buttonTextHex: string;
  /** Feature badges shown on the launcher card. */
  highlights: readonly string[];
  /** Search keywords for instant discovery in GameHub. */
  tags: readonly string[];
  /** Icon token resolved by GameHub. */
  icon: GameIconKey;
  /** Whether the game works 100% offline with bundled assets. */
  offlineReady: boolean;
  /** Whether the game supports single-device Pass-and-Play mode. */
  supportsPassAndPlay: boolean;
  /** Relative repository path to the game's EGM spec doc, if documented. */
  specPath?: string;
}

/**
 * Self-contained pluggable game module contract.
 * `load()` returns a dynamic import so each game can be code-split into its own chunk
 * (the foundation for on-demand offline game pack downloads).
 */
export interface GameModule {
  manifest: GameManifest;
  load: () => Promise<{ default: ComponentType<GameComponentProps> }>;
}
