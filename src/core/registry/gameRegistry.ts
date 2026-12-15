import type { GameId } from '../protocol/messages';
import type { GameCategory, GameModule } from './gameModule';

export type PlayerCountFilter = 'all' | 'fits-room' | '2p' | '3-4p';

export interface GameFilterCriteria {
  query?: string;
  playerFilter?: PlayerCountFilter;
  roomPlayerCount?: number;
  category?: GameCategory | 'all';
}

/**
 * Central in-memory registry of installed GamesP2 game modules.
 * Core shell components (App, GameHub) read exclusively from this registry
 * so adding or removing games requires zero edits to shell or networking code.
 */
export class GameRegistry {
  private readonly modules = new Map<GameId, GameModule>();
  private readonly insertionOrder: GameId[] = [];

  public register(module: GameModule): void {
    const { id, minPlayers, maxPlayers } = module.manifest;
    if (!id.trim()) {
      throw new Error('GameModule manifest.id must be a non-empty string.');
    }
    if (minPlayers < 1 || maxPlayers < minPlayers) {
      throw new Error(
        `Invalid player range [${minPlayers}, ${maxPlayers}] for game "${id}".`,
      );
    }
    if (this.modules.has(id)) {
      throw new Error(`GameModule "${id}" is already registered.`);
    }
    this.modules.set(id, module);
    this.insertionOrder.push(id);
  }

  public get(id: GameId): GameModule | undefined {
    return this.modules.get(id);
  }

  public has(id: GameId): boolean {
    return this.modules.has(id);
  }

  public list(): GameModule[] {
    return this.insertionOrder
      .map((id) => this.modules.get(id))
      .filter((mod): mod is GameModule => mod !== undefined);
  }

  public filter(criteria: GameFilterCriteria): GameModule[] {
    const normalizedQuery = criteria.query?.trim().toLowerCase() ?? '';
    const playerFilter = criteria.playerFilter ?? 'all';
    const category = criteria.category ?? 'all';

    return this.list().filter(({ manifest }) => {
      if (category !== 'all' && manifest.category !== category) {
        return false;
      }

      if (playerFilter === '2p') {
        if (!(manifest.minPlayers <= 2 && manifest.maxPlayers >= 2)) {
          return false;
        }
      } else if (playerFilter === '3-4p') {
        if (!(manifest.maxPlayers >= 3 && manifest.minPlayers <= 4)) {
          return false;
        }
      } else if (playerFilter === 'fits-room' && typeof criteria.roomPlayerCount === 'number') {
        const count = criteria.roomPlayerCount;
        if (count < manifest.minPlayers || count > manifest.maxPlayers) {
          return false;
        }
      }

      if (normalizedQuery) {
        const haystack = [
          manifest.id,
          manifest.title,
          manifest.tagline,
          manifest.category,
          ...manifest.tags,
          ...manifest.highlights,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }

      return true;
    });
  }

  public unregister(id: GameId): boolean {
    const removed = this.modules.delete(id);
    if (removed) {
      const idx = this.insertionOrder.indexOf(id);
      if (idx >= 0) {
        this.insertionOrder.splice(idx, 1);
      }
    }
    return removed;
  }

  public clear(): void {
    this.modules.clear();
    this.insertionOrder.length = 0;
  }
}

export const gameRegistry = new GameRegistry();
