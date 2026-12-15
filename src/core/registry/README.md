# Core Game Registry (`src/core/registry`)

## Overview
Provides the pluggable game module SDK (`GameManifest`, `GameModule`, `GameComponentProps`) and central in-memory registry (`GameRegistry`, `gameRegistry`) that decouples the Parent Shell and Game Hub from individual game implementations.

## Interface
- `[gameModule.ts:GameCategory]` — Discovery categories (`'board' | 'drawing' | 'party' | 'word' | 'duel' | 'trivia'`).
- `[gameModule.ts:GameIconKey]` — Symbolic icon tokens resolved by `GameHub`.
- `[gameModule.ts:GameComponentProps]` — Standard React props contract (`peerManager`, `snapshot`, `onReturnHub`) implemented by every game entrypoint.
- `[gameModule.ts:GameManifest]` — Declarative metadata (ID, title, tagline, category, player count bounds, duration, styling, tags, offline/pass-and-play flags, and optional `specPath`).
- `[gameModule.ts:GameModule]` — Pairs `manifest` with a lazy dynamic loader `load: () => Promise<{ default: ComponentType<GameComponentProps> }>`.
- `[gameRegistry.ts:GameRegistry]` — Registry class supporting `register`, `get`, `has`, `list`, `filter`, `unregister`, and `clear`.
- `[gameRegistry.ts:PlayerCountFilter]`, `[gameRegistry.ts:GameFilterCriteria]` — Multi-criteria search, category, and player-count filter contracts.
- `[gameRegistry.ts:gameRegistry]` — Application singleton consumed by `App`, `GameHub`, and `src/games/index.ts`.

## Invariants
- `GameRegistry.register` rejects empty/whitespace `manifest.id`, invalid player bounds (`minPlayers < 1` or `maxPlayers < minPlayers`), and duplicate IDs.
- `GameRegistry.list()` returns modules in deterministic registration order.
- `GameRegistry.filter()` performs case-insensitive substring matching across `id`, `title`, `tagline`, `category`, `tags`, and `highlights`, combined via logical AND with `playerFilter` and `category`.
- This package MUST NOT import from `src/games/*` or `src/core/components/*`.

## Side Effects
Mutates the in-memory `Map` and insertion-order array inside `GameRegistry` instances (`register`, `unregister`, `clear`). No DOM, network, or storage side effects.

## Verification
```bash
npx vitest run src/core/registry/gameRegistry.test.ts
```
