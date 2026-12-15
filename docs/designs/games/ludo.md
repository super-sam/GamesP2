# Ludo Party Game Specification

- **Author:** GamesP2 Engineering
- **Status:** Implemented
- **Date:** 2026-12-15

## Overview

**Ludo Party** (`gameId: 'ludo'`) is a 2–4 player turn-based board game module for the **GamesP2** offline P2P ecosystem. Each player races 4 tokens from their corner base yard around a 52-tile shared outer track, up their private 5-tile colored home stretch, and into the center finish triangle. All rules execute in a pure Host-authoritative reducer (`src/games/ludo/ludoEngine.ts`) rendered on a crisp, touch-friendly 15×15 SVG board (`src/games/ludo/LudoGame.tsx`).

## The Problem

1. **Board Game Sync Fragility Offline:** Traditional online Ludo apps require a cloud turn server to prevent cheating, resolve simultaneous taps, and keep dice rolls consistent across devices. Over zero-backend P2P links, players need authoritative roll resolution and idempotent state snapshots so no two phones ever disagree on token positions.
2. **Tight Shell Coupling (Pre-Migration):** Before this PR, Ludo metadata lived inside a temporary inline adapter in `src/games/index.ts`, `LudoGame.tsx` defined a custom `LudoGameProps` instead of `GameComponentProps`, and Ludo lacked its own EGM spec doc and module contract.

## Goals

- Package Ludo Party as a self-contained, lazy-loaded `GameModule` (`src/games/ludo/manifest.ts` + `src/games/ludo/index.ts`) implementing `GameComponentProps`.
- Document and verify complete classic Ludo rules: roll 6 to exit base, 8 symmetric safe/star tiles, rival captures returning tokens to base, bonus turns (on 6, capture, or reaching home), triple-6 turn forfeit, and exact-roll home entry.
- Render all 16 tokens cleanly on mobile viewports, including visual fan-out when multiple tokens share a single tile.
- Support both multi-device P2P (`host` / `guest`) and single-device Pass-and-Play (`local`) seamlessly.

## Non-Goals

- **Blockades / Double-Token Walls:** Classic casual party Ludo allows stacking friendly tokens without creating impassable walls (stacked tokens fan out visually in a 2×2 sub-grid inside the tile).
- **AI Bot Players:** Out of scope for this spec; Pass-and-Play covers solo/couch testing.
- **5+ Player Hexagonal Ludo Boards:** Standard 4-corner 15×15 geometry enforces `minPlayers: 2, maxPlayers: 4`.

## Open Questions

- **Q1 (Auto-Move Single Choice):** Should rolling a value where only 1 token is movable automatically animate/move that token after 400ms, or always require an explicit tap? Currently requires explicit tap (or bottom quick-move button) so players clearly see which token moved.

## Critical User Journeys (CUJs)

### CUJ-1: Exiting Base & Bonus Turn on Rolling 6
- **Given** all 4 of Coral Red's tokens are in base (`step: -1`) and it is Coral Red's turn (`phase: 'awaiting_roll'`),
- **When** Coral Red taps `Roll Dice` and the Host rolls a `6`,
- **Then** all 4 base tokens pulse as movable (`movableTokenIds: [0, 1, 2, 3]`), tapping a token moves it to Coral Red's start tile (`step: 0`, global index `0`), and Coral Red immediately receives a bonus roll (`currentTurnIndex` unchanged, `phase: 'awaiting_roll'`).

### CUJ-2: Capturing a Rival on an Unprotected Tile vs. Safe Star Tile
- **Given** a rival token sits on an outer-track tile (`step: 0..50`),
- **When** the active player lands a token on the same global outer-track index,
- **Then** if the index is NOT in `SAFE_TRACK_INDICES` (`0, 8, 13, 21, 26, 34, 39, 47`), the rival token resets to base (`step: -1`) and the mover earns a bonus roll; if the index IS in `SAFE_TRACK_INDICES`, both tokens coexist safely fanned out in the same square.

### CUJ-3: Triple-6 Turn Forfeit
- **Given** a player has already rolled two consecutive `6`s during the same turn (`consecutiveSixes: 2`),
- **When** they roll a third `6`,
- **Then** the turn is immediately forfeited (`consecutiveSixes: 0`, `movableTokenIds: []`) and play advances to the next active player.

### CUJ-4: Exact-Roll Home Entry & Match Victory
- **Given** a player has 3 tokens at `LUDO_HOME_STEP (56)` and their 4th token at `step: 54`,
- **When** they roll a `3` (overshoot `57 > 56`), no move is legal and the turn passes; when they roll an exact `2` (`54 + 2 === 56`) and move that token,
- **Then** `phase` transitions to `'finished'`, `winnerId` is set, the victory trophy banner renders on every device, and Host/Local can tap `Play Again` (`RESTART`) or `Hub`.

## Technical Plan (Architecture)

### 15×15 Coordinate & Step-Space Model

```text
Token Progress Space (per player color):
  step = -1        --> Corner Base Yard (BASE_SLOT_COORDS[color][tokenId])
  step = 0..50     --> Shared 52-Tile Outer Track:
                       globalIdx = (START_TRACK_INDEX[color] + step) % 52
                       Start tiles: Red=0, Green=13, Yellow=26, Blue=39
                       Star tiles:  8, 21, 34, 47  (all 8 = SAFE_TRACK_INDICES)
  step = 51..55    --> Private 5-Tile Colored Home Stretch (capture-immune)
  step = 56        --> Center Finish Triangle (LUDO_HOME_STEP)
```

### Host-Authoritative Reliable Sync Flow

```text
Guest Device                               Host Device (Authority)
------------                               -----------------------
Tap Roll / Tap Token
  --> peerManager.sendGameAction('ludo', action)
        [reliable DataChannel] ----------> onGameAction(msg)
                                             next = applyLudoAction(prev, action, msg.playerId)
                                             if (next !== prev):
                                               peerManager.broadcastGameState('ludo', ++seq, next)
onGameState(msg) <------------------------ [reliable DataChannel to all Guests]
  setState(msg.state)
```

- **Turn Security:** `applyLudoAction` checks `currentPlayer.playerId === actingPlayerId`, silently ignoring out-of-turn or duplicate taps.
- **Dice Authority:** `rollDie()` executes exclusively inside the Host's `applyLudoAction` (or `forcedRoll` in deterministic unit tests), guaranteeing every device observes the exact same dice value and board state.
- **Stacked Token Fan-Out:** `LudoGame.tsx` groups tokens sharing identical `[row, col]` coordinates in `useMemo` and offsets overlapping pieces (`[-7,-7], [7,-7], [-7,7], [7,7]`) with scaled radii so every token remains individually tappable on mobile touchscreens.
- **Chunk Isolation:** `src/games/ludo/index.ts` exports `ludoModule` with `load: () => import('./LudoGame')`, emitting a dedicated Vite chunk (~15 KB) precached by Workbox.

## Alternatives Considered

### Alternative 1: Optimistic Guest-Side Dice Rolling & State Mutation
- **Description:** Let the Guest roll its own RNG dice and broadcast the resulting `LudoState` to the Host and other Guests.
- **Rejection Rationale:** Enables split-brain states if two messages interleave on flaky mobile Wi-Fi, requires conflict resolution logic, and breaks the ecosystem-wide Host-authoritative invariant documented in [ecosystem-architecture.md](../ecosystem-architecture.md). Since Ludo turns occur once every few seconds, a single RTT (~5–30ms on local LAN) to the Host is imperceptible.

### Alternative 2: HTML5 Canvas Rendering Instead of Declarative SVG
- **Description:** Draw the 15×15 Ludo board and circular tokens onto an `<canvas>` with manual hit-testing math.
- **Rejection Rationale:** Declarative SVG (`viewBox="0 0 600 600"`) scales with infinite retina sharpness across any phone DPI, supports native per-token click/tap handlers (`onClick`) and CSS transitions/pulse animations (`animate-pulse`), and keeps accessibility and hit targets trivial with zero manual hit-box math.

### Alternative 3: Separate `fast` Channel Dice Animation Events
- **Description:** Stream intermediate dice tumble frames over the unreliable `fast` DataChannel.
- **Rejection Rationale:** Unnecessary network chatter; CSS keyframe tumble animations triggered locally on `state.rollCount` updates achieve identical visual polish with zero extra packets.

## Non-Functional Requirements

- **Offline Operation:** Zero external images, fonts, or audio assets; 100% vector SVG + Lucide icons + Tailwind CSS.
- **Determinism:** `ludoEngine.ts` exposes `forcedRoll` on `ROLL_DICE` so every rule edge case (base exit, captures, safe tiles, triple-6 forfeit, exact home win) is 100% deterministic in unit tests.
- **Touch Usability:** Board maintains a `1:1` aspect ratio capped cleanly for portrait phones (`max-w-[520px]`), paired with fallback explicit `Token #N` action buttons below the dice panel for crowded squares.

## Future Improvements

- Optional "Quick Ludo" mode (start with 1 token already on start tile, or 2 tokens per player) for 5-minute matches.
- Optional sound effects synthesized offline via Web Audio API (dice clack, token hop, capture fanfare) behind a mute toggle.
- Multi-podium rankings (continue playing for 2nd & 3rd place in 3–4 player games).

## Detailed Implementation Plan

1. Create `src/games/ludo/manifest.ts` exporting `LUDO_MANIFEST: GameManifest` with `specPath: 'docs/designs/games/ludo.md'`.
2. Create `src/games/ludo/index.ts` exporting `ludoModule: GameModule` with dynamic `() => import('./LudoGame')`.
3. Update `src/games/ludo/LudoGame.tsx` to implement `GameComponentProps`, reference `LUDO_MANIFEST.id`, and export `default LudoGame`.
4. Replace the temporary Ludo adapter in `src/games/index.ts` with `ludoModule`.
5. Add `src/games/ludo/README.md` (EGM contract) and update `docs/designs/README.md`, `docs/designs/ecosystem-architecture.md`, and `src/games/README.md`.

## Verification Plan

- **Engine Unit Tests (`npx vitest run src/games/ludo/ludoEngine.test.ts`):**
  - Verifies rolling non-6 in base yields no moves and passes turn; rolling 6 exits base and grants bonus roll.
  - Verifies captures return rival tokens to base on normal tiles and grant bonus roll.
  - Verifies safe start/star tiles prevent captures.
  - Verifies 3 consecutive 6s forfeit the turn.
  - Verifies exact-roll home entry and 4-token victory transition (`phase: 'finished'`).
- **Build & Chunk Verification (`npm run lint && npm test && npm run build`):**
  - Confirm 0 `oxlint` warnings, all Vitest suites passing, and a standalone `LudoGame-*.js` lazy chunk emitted by Vite.

---
*Drafted with EGM*
