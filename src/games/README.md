# Pluggable Game Modules (`src/games`)

## Overview
Contains all first-party mini-games built against the GamesP2 `GameModule` SDK and registered centrally in `src/games/index.ts`. Each game lives in an isolated directory with its own deterministic rules engine, React UI, manifest, lazy module entrypoint, and EGM contract.

## Local Interface & Invariants
- `[index.ts:registerBuiltinGames]` — Idempotent bootstrap function invoked by `src/main.tsx` before mounting `<App />` to populate `gameRegistry`.
- **Isolation Invariant:** Game subdirectories MUST NOT import from sibling games (`src/games/<other>/`). All multiplayer sync goes through `PeerManager` (`GAME_STATE`, `GAME_ACTION`, `GAME_STREAM`) using each game's unique `GameManifest.id`.
- **Playability Invariant:** During the incremental per-game migration PRs, `src/games/index.ts` retains temporary thin adapters for games not yet extracted into standalone `manifest.ts` / `index.ts` modules so `main` stays 100% playable at every commit.

## Subdirectories & Boundaries
- `ludo/` — *Ludo Party* (`ludoEngine.ts`, `LudoGame.tsx`, `ludoEngine.test.ts`). Currently wired via temporary thin adapter in `index.ts`; standalone `GameModule`, `ludo/README.md`, and `docs/designs/games/ludo.md` land in PR 2.
- `skribbl/` — *Skribbl Offline* (`skribblEngine.ts`, `wordBank.ts`, `SkribblGame.tsx`, `skribblEngine.test.ts`). Currently wired via temporary thin adapter in `index.ts`; standalone `GameModule`, `skribblStream.ts`, `skribbl/README.md`, and `docs/designs/games/skribbl.md` land in PR 3.
