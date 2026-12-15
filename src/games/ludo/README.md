# Ludo Party (`src/games/ludo`)

## Overview
Standalone 2–4 player Ludo board game module implementing classic race-to-home rules on a responsive 15×15 SVG board with animated stacked token fan-out and Host-authoritative P2P state sync.

Full specification: [docs/designs/games/ludo.md](../../../docs/designs/games/ludo.md).

## Interface
- `[manifest.ts:LUDO_MANIFEST]` — `GameManifest` declaring `id: 'ludo'`, 2–4 player bounds, metadata, tags, and `specPath`.
- `[index.ts:ludoModule]` — Lazy-loaded `GameModule` (`load: () => import('./LudoGame')`) registered in `src/games/index.ts`.
- `[LudoGame.tsx:LudoGame]` (default + named export) — Interactive 15×15 SVG Ludo board & turn controller implementing `GameComponentProps`.
- `[ludoEngine.ts:createInitialLudoState]`, `[ludoEngine.ts:applyLudoAction]` — Pure deterministic reducer handling `ROLL_DICE`, `MOVE_TOKEN`, and `RESTART`.
- `[ludoEngine.ts:getGlobalTrackIndex]`, `[ludoEngine.ts:getTokenBoardCoord]`, `[ludoEngine.ts:canMoveToken]`, `[ludoEngine.ts:getMovableTokenIds]` — Track geometry and move validation helpers.
- `[ludoEngine.ts:LUDO_HOME_STEP]`, `[ludoEngine.ts:LUDO_TRACK_LENGTH]`, `[ludoEngine.ts:LUDO_MAX_CONSECUTIVE_SIXES]`, `[ludoEngine.ts:START_TRACK_INDEX]`, `[ludoEngine.ts:SAFE_TRACK_INDICES]`, `[ludoEngine.ts:STAR_TRACK_INDICES]`, `[ludoEngine.ts:OUTER_TRACK_COORDS]`, `[ludoEngine.ts:HOME_STRETCH_COORDS]`, `[ludoEngine.ts:BASE_SLOT_COORDS]`, `[ludoEngine.ts:HOME_FINISH_COORDS]` — Board geometry & rule constants.
- `[ludoEngine.ts:LudoToken]`, `[ludoEngine.ts:LudoPlayerState]`, `[ludoEngine.ts:LudoPhase]`, `[ludoEngine.ts:LudoState]`, `[ludoEngine.ts:LudoAction]` — State & action contracts.

## Invariants
- `ludoEngine.ts` MUST remain a 100% pure deterministic TypeScript module with zero React, DOM, or WebRTC imports.
- Tokens use step space `-1` (base), `0..50` (shared 52-tile outer track), `51..55` (private 5-tile colored home stretch), and `56` (`LUDO_HOME_STEP`, finished).
- Captures occur only on outer-track indices NOT in `SAFE_TRACK_INDICES` (`0, 8, 13, 21, 26, 34, 39, 47`); exact rolls are required to reach step `56`; three consecutive 6s immediately forfeit the turn.
- Only the current turn owner's `actingPlayerId` can trigger `ROLL_DICE` or `MOVE_TOKEN`; out-of-turn actions return the unchanged state reference.
- Uses exclusively the `reliable` channel (`GAME_ACTION` and `GAME_STATE` with `gameId: 'ludo'`).

## Side Effects
- Subscribes to `peerManager.subscribeGameEvents(...)` on mount and cleans up on unmount.
- In `'host'` mode, broadcasts authoritative `LudoState` via `peerManager.broadcastGameState('ludo', ...)` whenever `applyLudoAction` yields a new state reference.

## Verification
```bash
npx vitest run src/games/ludo/ludoEngine.test.ts
```
