import type { GameModule } from '../../core/registry/gameModule';
import { SKRIBBL_MANIFEST } from './manifest';

export { SKRIBBL_MANIFEST } from './manifest';

export const skribblModule: GameModule = {
  manifest: SKRIBBL_MANIFEST,
  load: () => import('./SkribblGame'),
};
