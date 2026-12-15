import { gameRegistry } from '../core/registry/gameRegistry';
import type { GameModule } from '../core/registry/gameModule';
import { ludoModule } from './ludo';
import { skribblModule } from './skribbl';

/**
 * First-party GamesP2 game modules registered in deterministic Hub display order.
 * Add one line here when shipping a new game module + EGM spec doc.
 */
const BUILTIN_GAMES: readonly GameModule[] = [ludoModule, skribblModule];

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
