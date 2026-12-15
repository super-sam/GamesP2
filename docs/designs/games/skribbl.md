# Skribbl Offline Game Specification

- **Author:** GamesP2 Engineering
- **Status:** Implemented
- **Date:** 2026-12-15

## Overview

**Skribbl Offline** (`gameId: 'skribbl'`) is a 2–4 player live drawing-and-guessing party game module for the **GamesP2** offline P2P ecosystem. Players take turns drawing secret words chosen from a bundled 160+ offline party dictionary (`src/games/skribbl/wordBank.ts`) on a touch-friendly HTML5 canvas while friends race to guess in real time.

Skribbl Offline showcases GamesP2's **dual-channel transport architecture**: high-frequency normalized canvas strokes stream over the unreliable `fast` DataChannel for smooth 60fps feedback, while authoritative turn timers, guess validation, progressive letter hints, and speed-bonus scores synchronize deterministically over the `reliable` DataChannel.

## The Problem

1. **Core Protocol Leakage (Pre-Migration):** Before this PR, Skribbl's stroke types (`SkribblStrokePoint`, `GameStreamPayload`) were hardcoded inside `src/core/protocol/messages.ts`, violating the game-agnostic core boundary.
2. **Real-Time Canvas Bandwidth & Latency Offline:** Broadcasting full canvas bitmaps or forcing reliable TCP-like retransmission on every 60fps pointer move causes head-of-line blocking and stutter over mobile Wi-Fi hotspots.
3. **Offline Dictionary & Forgiving Guess Matching:** Without a server API or NLP service, the game needs a rich bundled drawable dictionary, typo-forgiving `"So close!"` hints, and anti-spoiler masking entirely on-device.

## Goals

- Package Skribbl Offline as a self-contained, lazy-loaded `GameModule` (`src/games/skribbl/manifest.ts`, `index.ts`, `skribblStream.ts`) implementing `GameComponentProps`.
- Completely remove Skribbl-specific types (`SkribblStrokePoint`, `GameStreamPayload`) from `src/core/protocol/messages.ts`, making the core wire protocol 100% game-agnostic.
- Deliver smooth cross-device canvas syncing using normalized `[0, 1]` coordinates with `STROKE_SEGMENT` (live preview) + `STROKE_COMMIT` (final path + undo stack reconciliation) + `CANVAS_UNDO` + `CANVAS_CLEAR`.
- Support single-device Pass-and-Play mode with perspective seat switching and a one-tap `"Hide / Show Secret"` privacy toggle.

## Non-Goals

- **Flood-Fill Bucket Tool:** Omitted to keep canvas replication vector-stroke-based (a few hundred bytes per stroke) rather than raster pixel sync.
- **Custom User-Uploaded Dictionaries:** Deferred to a future enhancement; the bundled ~166-word dictionary covers 6 themed categories out of the box.
- **5+ Player Rooms:** Constrained by current `PeerManager` `MAX_PLAYERS = 4` (`minPlayers: 2, maxPlayers: 4`).

## Open Questions

- **Q1 (Late-Joining / Reconnecting Stroke Replay):** Currently strokes live in memory for the active turn (`strokesRef`). If a future reconnect feature is added, should the Host replay `strokesRef` via `STROKE_COMMIT` on reconnect? Deferred until reconnect support is specified.

## Critical User Journeys (CUJs)

### CUJ-1: Word Selection & Live Multi-Device Drawing
- **Given** a 3-player room launches Skribbl Offline (`phase: 'choosing_word'`, `timeLeft: 18s`),
- **When** the active drawer taps one of 3 non-repeating choices from `SKRIBBL_WORD_BANK` (or lets the 18s timer auto-pick choice #1),
- **Then** `phase` transitions to `'drawing'` (`75s`), guessers see only the masked blanks (`_ _ _ _`), and every brush stroke drawn on the drawer's canvas streams live to all guessers' canvases in normalized coordinates.

### CUJ-2: Typo-Aware "So Close!" & Speed-Bonus Correct Guess
- **Given** the secret word is `"penguin"` and a guesser submits `"pengun"` (Levenshtein edit distance `1`),
- **When** the Host executes `applySkribblAction(state, { type: 'SUBMIT_GUESS', text: 'pengun' }, guesserId)`,
- **Then** the feed posts `"pengun — So close!"` (`kind: 'close'`) without leaking the answer; when the guesser submits `"penguin"`, they earn speed-scaled points (`150 + ratio * 350 - rankPenalty`, floor `120`), the drawer earns `+100` bonus points, and the player's `hasGuessed` flag locks further guesses.

### CUJ-3: Progressive Letter Hints & Early Round Finish
- **Given** the drawing countdown crosses `42s` and `20s` remaining,
- **When** the Host ticks `TICK`,
- **Then** up to `40%` of non-space/non-hyphen letters are progressively revealed in `revealedIndices`; as soon as all non-drawer players have guessed (or timer hits `0s`), the turn transitions cleanly to `'round_over'` (`4s`), reveals the secret word, clears canvases on the next `turnCounter`, and rotates to the next drawer.

### CUJ-4: Pass-and-Play Single-Device Privacy Mode
- **Given** a room is running in `local` Pass-and-Play mode,
- **When** players pass the phone between the drawer and guessers using the seat switcher bar,
- **Then** the drawer can toggle `"Hide Secret"` before handing the phone over so guessers see masked blanks and can submit guesses without seeing the secret word.

## Technical Plan (Architecture)

### Dual-Channel P2P Sync Model

```text
Drawer Device                         Host (Authority + Relay)              Guesser Devices
-------------                         ------------------------              ---------------
PointerMove (60fps)
  --> sendGameStream('skribbl', STROKE_SEGMENT)
      [fast unreliable channel] ----> relayFastExcept(msg, sender) -------> drawSegmentOnCtx()
PointerUp
  --> sendGameStream('skribbl', STROKE_COMMIT)
      [fast channel] ---------------> relayFastExcept(msg, sender) -------> append StrokeRecord
                                                                            + redrawCanvas()

Guesser submits word
  --> sendGameAction('skribbl', SUBMIT_GUESS)
      [reliable channel] -----------> applySkribblAction(prev, action)
                                        (normalize, Levenshtein, score)
                                      broadcastGameState('skribbl', ++seq)
onGameState() <---------------------- [reliable channel to all] ----------> setState(next)

Host 1s setInterval
  --> applySkribblAction(prev, TICK)
      (42s/20s hints, phase transitions)
      broadcastGameState('skribbl', ++seq) -------------------------------> setState(next)
```

### Key Subsystems

1. **Normalized Vector Canvas (`SkribblGame.tsx` + `skribblStream.ts`):**
   - Internal canvas backing resolution is fixed at `960×600` (`16:10`), while wire coordinates are normalized `x, y ∈ [0, 1]` and brush widths scale proportionally (`(size / 500) * width`).
   - Sub-pixel pointer jitter (`distSq < 0.00001`) is filtered before transmission to conserve hotspot radio airtime.
   - `STROKE_COMMIT` deduplicates by `strokeId`, guarantees dropped `STROKE_SEGMENT` packets self-heal on pointer-up, and populates `strokesRef` for exact `CANVAS_UNDO` and `CANVAS_CLEAR`.
2. **Authoritative Rules Engine (`skribblEngine.ts`):**
   - Pure state machine across 4 phases: `choosing_word` (`18s`) → `drawing` (`75s`) → `round_over` (`4s`) → `game_over` (after `DEFAULT_TOTAL_ROUNDS = 2` full drawer cycles).
   - `editDistance(a, b)` uses a 1D dynamic-programming row with early-exit when `|len(a) - len(b)| > 2`, triggering `isCloseGuess` when `editDistance === 1` on words with length `≥ 4`.
   - `feed` retains a rolling window (`slice(-40)`) to bound serialized `GAME_STATE` payload sizes.
3. **Offline Word Bank (`wordBank.ts`):**
   - Deduplicated array of ~166 visual party words across 6 categories (*Animals*, *Food & Drinks*, *Everyday Objects*, *Nature & Weather*, *Adventure/Sci-Fi/Fantasy*, *Places/Vehicles/Fun*).
   - `pickWordChoices(3, usedWords)` performs unbiased Fisher-Yates shuffling over unused words, recycling the full pool only if exhausted.
4. **Chunk Isolation (`index.ts`):**
   - `skribblModule` dynamically imports `./SkribblGame`, bundling the canvas UI, engine, and word bank into a dedicated lazy Vite chunk (~26 KB) precached by Workbox.

## Alternatives Considered

### Alternative 1: Keep `GameStreamPayload` Inside `src/core/protocol/messages.ts`
- **Description:** Continue adding every game's fast-channel message union into a shared `GameStreamPayload` discriminated union in core protocol.
- **Rejection Rationale:** Violates the core-to-game unidirectional dependency invariant. Every new real-time game (e.g., cursor trails, physics ticks, buzzer presses) would require editing `src/core/protocol/messages.ts` and `PeerManager.ts`. Moving `SkribblStreamPayload` into `src/games/skribbl/skribblStream.ts` and typing `GameStreamMessage<TPayload = unknown>` keeps core permanently stable.

### Alternative 2: Stream Canvas via WebRTC `MediaStream` (`canvas.captureStream()`)
- **Description:** Capture the drawer's `<canvas>` as a WebRTC video track and stream VP8/H.264 video to guessers.
- **Rejection Rationale:** Requires SDP renegotiation (`addTrack` / offer-answer re-exchange via QR!) whenever the drawer rotates, consumes 10–50× more battery and CPU on mobile phones, degrades line sharpness with video compression artifacts, and fails completely over the E2EE MQTT relay fallback. Vector stroke packets use `< 100 bytes` per segment and work identically over WebRTC DataChannels and relay links.

### Alternative 3: Send Every `STROKE_SEGMENT` Over the `reliable` Channel
- **Description:** Route all live brush segments through `GAME_ACTION` on the ordered `reliable` DataChannel.
- **Rejection Rationale:** Under local Wi-Fi contention, a single dropped packet stalls subsequent segments AND delays guess submissions/timer ticks behind head-of-line retransmissions. Pairing unreliable `STROKE_SEGMENT` with `STROKE_COMMIT` delivers smooth real-time strokes while protecting `reliable` gameplay traffic.

## Non-Functional Requirements

- **Offline Operation:** 100% bundled word bank; zero external font, image, or dictionary network requests.
- **Frame Responsiveness:** Local canvas paints synchronously on `pointerdown` / `pointermove` before queuing network stream packets, ensuring `< 16ms` local ink latency even on slower links.
- **Bounded State Size:** Rolling 40-entry guess feed prevents `GAME_STATE` JSON payloads from growing unbounded over long multi-round sessions.

## Future Improvements

- Configurable round count (1–5 rounds) and custom turn timer (`45s` / `75s` / `100s`) in pre-game Host settings.
- Word category packs (Movies, Tech, Bollywood, Kids) selectable offline before match start.
- Optional canvas PNG export ("Save Masterpiece") at round end.

## Detailed Implementation Plan

1. Create `src/games/skribbl/skribblStream.ts` exporting `SkribblStrokePoint` and `SkribblStreamPayload`.
2. Remove deprecated `SkribblStrokePoint` and `GameStreamPayload` from `src/core/protocol/messages.ts`.
3. Create `src/games/skribbl/manifest.ts` (`SKRIBBL_MANIFEST`) and `src/games/skribbl/index.ts` (`skribblModule`).
4. Update `src/games/skribbl/SkribblGame.tsx` to implement `GameComponentProps`, use `SKRIBBL_MANIFEST.id` and `SkribblStreamPayload`, and export `default SkribblGame`.
5. Replace the temporary Skribbl adapter in `src/games/index.ts` with `skribblModule`.
6. Add `src/games/skribbl/README.md` and update `docs/designs/README.md`, `docs/designs/ecosystem-architecture.md`, `src/core/protocol/README.md`, `src/games/README.md`, and root `README.md`.

## Verification Plan

- **Engine Unit Tests (`npx vitest run src/games/skribbl/skribblEngine.test.ts`):**
  - Verifies Levenshtein `"So close!"` detection (`editDistance === 1`), exact-match speed-bonus scoring, drawer bonus awarding, early round finish when all guessers succeed, progressive hints at `42s`/`20s`, and drawer/round rotation.
- **Core Decoupling & Bundle Verification (`npm run lint && npm test && npm run build`):**
  - Confirm zero references to `Skribbl` remain anywhere under `src/core/`.
  - Confirm 0 `oxlint` warnings, all Vitest suites passing, and a standalone `SkribblGame-*.js` lazy chunk emitted by Vite.

---
*Drafted with EGM*
