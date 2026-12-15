# Pluggable Game Modules (`src/games`)

## Overview
Contains all first-party mini-games built against the GamesP2 `GameModule` SDK and registered centrally in `src/games/index.ts`. Each game lives in an isolated directory with its own deterministic rules engine, React UI, manifest, lazy module entrypoint, and EGM contract.

## Local Interface & Invariants
- `[index.ts:registerBuiltinGames]` — Idempotent bootstrap function invoked by `src/main.tsx` before mounting `<App />` to populate `gameRegistry`.
- **Isolation Invariant:** Game subdirectories MUST NOT import from sibling games (`src/games/<other>/`). All multiplayer sync goes through `PeerManager` (`GAME_STATE`, `GAME_ACTION`, `GAME_STREAM`) using each game's unique `GameManifest.id`.
- **Standalone Module Invariant:** Every registered game exports a declarative `manifest.ts`, a lazy-loaded `index.ts` (`GameModule`), a Peanuts `README.md`, and a matching spec under `docs/designs/games/<id>.md`.

## Subdirectories & Boundaries
- [`ludo/`](./ludo/README.md) — *Ludo Party* standalone `GameModule` (`manifest.ts`, `index.ts`, `ludoEngine.ts`, `LudoGame.tsx`, `ludoEngine.test.ts`). Spec: [docs/designs/games/ludo.md](../../docs/designs/games/ludo.md).
- [`skribbl/`](./skribbl/README.md) — *Skribbl Offline* standalone `GameModule` (`manifest.ts`, `index.ts`, `skribblStream.ts`, `skribblEngine.ts`, `wordBank.ts`, `SkribblGame.tsx`, `skribblEngine.test.ts`). Spec: [docs/designs/games/skribbl.md](../../docs/designs/games/skribbl.md).
