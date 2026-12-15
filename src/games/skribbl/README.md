# Skribbl Offline (`src/games/skribbl`)

## Overview
Standalone 2–4 player drawing-and-guessing party game module with a bundled 160+ offline word dictionary, touch-friendly HTML5 canvas (`960×600` normalized coordinates), dual-channel P2P synchronization (`fast` stroke stream + `reliable` authoritative state/guesses), progressive letter hints, Levenshtein `"So close!"` matching, and speed-bonus scoring.

Full specification: [docs/designs/games/skribbl.md](../../../docs/designs/games/skribbl.md).

## Interface
- `[manifest.ts:SKRIBBL_MANIFEST]` — `GameManifest` declaring `id: 'skribbl'`, 2–4 player bounds, metadata, tags, and `specPath`.
- `[index.ts:skribblModule]` — Lazy-loaded `GameModule` (`load: () => import('./SkribblGame')`) registered in `src/games/index.ts`.
- `[skribblStream.ts:SkribblStrokePoint]`, `[skribblStream.ts:SkribblStreamPayload]` — Normalized canvas coordinates and ephemeral `GAME_STREAM` message union (`STROKE_SEGMENT`, `STROKE_COMMIT`, `CANVAS_CLEAR`, `CANVAS_UNDO`).
- `[SkribblGame.tsx:SkribblGame]` (default + named export) — Touch HTML5 canvas (10 colors, eraser, 3 brush sizes, undo/clear), live guess feed, and Pass-and-Play perspective switcher implementing `GameComponentProps`.
- `[skribblEngine.ts:createInitialSkribblState]`, `[skribblEngine.ts:applySkribblAction]` — Pure deterministic reducer handling `CHOOSE_WORD`, `SUBMIT_GUESS`, `TICK`, `NEXT_TURN`, and `RESTART`.
- `[skribblEngine.ts:normalizeGuess]`, `[skribblEngine.ts:editDistance]`, `[skribblEngine.ts:isCloseGuess]`, `[skribblEngine.ts:buildMaskedWord]`, `[skribblEngine.ts:calculateGuesserPoints]` — Guess normalization, Levenshtein distance, word masking, and speed-scoring helpers.
- `[skribblEngine.ts:ROUND_DURATION_SEC]`, `[skribblEngine.ts:WORD_CHOICE_DURATION_SEC]`, `[skribblEngine.ts:ROUND_OVER_DURATION_SEC]`, `[skribblEngine.ts:DEFAULT_TOTAL_ROUNDS]` — Round timing constants.
- `[skribblEngine.ts:SkribblPlayerState]`, `[skribblEngine.ts:GuessFeedEntry]`, `[skribblEngine.ts:SkribblPhase]`, `[skribblEngine.ts:SkribblState]`, `[skribblEngine.ts:SkribblAction]` — State & action contracts.
- `[wordBank.ts:SKRIBBL_WORD_BANK]`, `[wordBank.ts:pickWordChoices]` — Deduplicated offline word bank (~166 unique drawable words) and non-repeating Fisher-Yates picker.

## Invariants
- `skribblEngine.ts`, `wordBank.ts`, and `skribblStream.ts` MUST remain 100% pure TypeScript modules with zero React, DOM, or WebRTC imports.
- All canvas coordinates transmitted over `GAME_STREAM` are normalized to `[0, 1]` on both axes so strokes render identically across portrait phones, tablets, and desktops.
- `STROKE_SEGMENT` frames stream over the `fast` unreliable channel for low-latency rendering while `STROKE_COMMIT` reconciles full stroke paths on pointer-up and enables deterministic `CANVAS_UNDO`.
- Letter hints trigger at `42s` and `20s` remaining and NEVER reveal more than `floor(letterCount * 0.4)` (minimum 1) characters.
- Only the Host (or local Pass-and-Play authority) drives the 1-second `TICK` interval and broadcasts authoritative `SkribblState` snapshots via `GAME_STATE`.

## Side Effects
- Subscribes to `peerManager.subscribeGameEvents(...)` (`onGameState`, `onGameAction`, `onGameStream`) and cleans up on unmount.
- Runs a `1000ms` `setInterval` timer on the authority device during active phases (`choosing_word`, `drawing`, `round_over`).
- Draws onto an HTML5 `<canvas>` via 2D rendering context and captures pointer input via `setPointerCapture`.

## Verification
```bash
npx vitest run src/games/skribbl/skribblEngine.test.ts
```
