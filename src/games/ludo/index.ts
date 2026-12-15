import type { GameModule } from '../../core/registry/gameModule';
import { LUDO_MANIFEST } from './manifest';

export { LUDO_MANIFEST } from './manifest';

export const ludoModule: GameModule = {
  manifest: LUDO_MANIFEST,
  load: () => import('./LudoGame'),
};
