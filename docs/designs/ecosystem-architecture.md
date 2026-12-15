# GamesP2 App Ecosystem & Extensible Game Architecture

- **Author:** GamesP2 Engineering
- **Status:** Accepted
- **Date:** 2026-12-15

## Overview

**GamesP2** is a 100% offline-first Progressive Web App (PWA) party-game hub deployed as a static bundle on GitHub Pages (`/GamesP2/`). Nearby devices form a multiplayer room with zero backend server by exchanging compressed WebRTC SDP payloads (`GP2O2:` / `GP2A2:`) via optical QR scanning, then launching mini-games from a shared Parent Shell.

This base specification defines the **App Ecosystem Architecture**: a decoupled Parent Shell, a dual-channel Star-Topology P2P + Encrypted Relay transport engine, and a declarative **`GameModule` / `GameManifest` / `GameRegistry`** plugin SDK that allows adding, discovering, filtering, and lazily code-splitting new games without modifying core shell or networking code.

## The Problem

In the initial prototype, games were tightly coupled to the Parent Shell and networking protocol:

1. **Closed Core Protocol:** `src/core/protocol/messages.ts` defined `GameId = 'ludo' | 'skribbl'` and embedded Skribbl-specific canvas stroke payloads (`SkribblStrokePoint`, `GameStreamPayload`) directly in core networking code.
2. **Hardcoded Shell Routing:** `src/App.tsx` statically imported both `LudoGame` and `SkribblGame` and branched on string literals (`if (snapshot.activeGame === 'ludo')`), pulling every game's bundle and word bank into the initial boot chunk.
3. **Static Hub Catalog:** `src/core/components/GameHub.tsx` hardcoded a static `GAMES` array, making it impossible to filter games by player count, search by tags, or dynamically manage installed/downloaded game packs.
4. **No Formal Spec / Module Contract Boundary:** Contributors lacked a repeatable template (`egm-bootstrap` contracts and per-game EGM spec docs) to ship one game per PR without regressions.

## Goals

- **Zero-Touch Core Extensibility:** Adding a new game requires only creating `src/games/<id>/` (manifest, engine, UI, `index.ts`, `README.md`), writing `docs/designs/games/<id>.md`, and registering the module in `src/games/index.ts`. Zero edits to `App.tsx`, `GameHub.tsx`, `PeerManager.ts`, or `messages.ts`.
- **Game-Agnostic Wire Protocol:** Open `GameId = string` and generic `GameStateMessage<TState>`, `GameActionMessage<TAction>`, and `GameStreamMessage<TPayload>`.
- **Code-Splitting Seam for On-Demand Offline Packs:** Every `GameModule` exposes `load: () => Promise<{ default: ComponentType<GameComponentProps> }>`, allowing Vite to emit an isolated chunk per game while keeping Workbox precaching intact today and enabling selective per-game downloads tomorrow.
- **Declarative Discovery Metadata:** `GameManifest` carries `minPlayers`, `maxPlayers`, `category`, `tags`, `highlights`, `durationLabel`, `offlineReady`, `supportsPassAndPlay`, and `specPath` so `GameHub` can enforce player eligibility and power search/filtering cleanly.
- **Living EGM Documentation:** Maintain bottom-up contract `README.md` files across `src/` alongside living spec docs in `docs/designs/`.

## Non-Goals

- **Third-Party Untrusted Plugin Marketplace / Remote Code Execution:** All game modules are TypeScript modules reviewed in-repo and built by Vite; arbitrary runtime script injection from untrusted URLs is out of scope.
- **Replacing WebRTC/QR Transport in This Spec:** Native Android Nearby Connections transport (Capacitor) is captured in [feature-roadmap.md](./feature-roadmap.md) and will have its own transport spec doc.
- **Migrating Individual Games in PR 1:** PR 1 establishes the ecosystem base with temporary thin adapters in `src/games/index.ts` so `main` stays 100% playable; Ludo (PR 2) and Skribbl (PR 3) migrate one game per PR.

## Open Questions

- **Q1 (5–8 Player Party Games):** Expanding `MAX_PLAYERS` beyond 4 (e.g., for *Psych!*) requires extending `PLAYER_COLORS` and `PLAYER_COLOR_META` beyond 4 colors and testing Star-Topology fan-out on mobile CPUs. Deferred to the *Psych!* spec doc.
- **Q2 (Selective Offline Cache Eviction):** When "Download Specific Apps" ships, how should Workbox exclude optional game chunks from the default precache manifest while still guaranteeing core Shell + Lobby boot offline? Planned as a follow-up spec in [feature-roadmap.md](./feature-roadmap.md).

## Critical User Journeys (CUJs)

### CUJ-1: Offline QR Room Formation & Game Launch
- **Given** a Host device and 1–3 Guest devices that have previously loaded the GamesP2 PWA on the same Wi-Fi/hotspot (with internet turned off),
- **When** the Host creates a room, displays the compressed Offer QR (`GP2O2:`), the Guest scans it to generate an Answer QR (`GP2A2:`), and the Host scans the Answer QR,
- **Then** `PeerManager` opens both `reliable` and `fast` DataChannels, transitions both devices into `GameHub` with the live player roster, and allows the Host to launch any eligible registered `GameModule`.

### CUJ-2: Lazy-Loaded Game Session & Clean Return to Hub
- **Given** a connected room in `GameHub` (or a single-device Pass-and-Play session),
- **When** the Host taps a game card whose `minPlayers <= connectedPlayers <= maxPlayers`,
- **Then** `PeerManager.launchGame(gameId)` broadcasts `SHELL_LAUNCH_GAME` with a fresh `matchId`, `App.tsx` resolves `gameRegistry.get(gameId)` and mounts the cached `React.lazy` module inside `<Suspense>`, and returning to Hub broadcasts `SHELL_RETURN_HUB` without dropping any peer connections.

### CUJ-3: Unknown / Uninstalled Game Graceful Fallback
- **Given** a Guest device receives `SHELL_LAUNCH_GAME` for a `gameId` that is not registered in its local `gameRegistry` (e.g., mismatched app version or an optional game pack not yet downloaded),
- **When** `App.tsx` attempts to resolve `gameRegistry.get(snapshot.activeGame)`,
- **Then** the shell renders a clear "Game Not Installed" recovery screen with a `Return to Game Hub` action instead of crashing.

### CUJ-4: Adding a New First-Party Game Module
- **Given** a developer wants to add a new game (e.g., *Psych!* or a 2-player *Connect Four*),
- **When** they create `src/games/<id>/manifest.ts`, engine, React component implementing `GameComponentProps`, `index.ts`, `README.md`, `docs/designs/games/<id>.md`, and append the module in `src/games/index.ts`,
- **Then** the game automatically appears in `GameHub` with player-count validation, icon, highlights, search/filter metadata, and lazy-loaded bundle splitting with zero changes to `src/core/` or `src/App.tsx`.

## Technical Plan (Architecture)

```text
+-------------------------------------------------------------------------+
|                           src/main.tsx                                  |
|         Calls registerBuiltinGames() -> mounts <App />                  |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
|                      Parent Shell (src/App.tsx)                         |
|  - Owns PeerManager lifecycle & Screen Wake Lock (useWakeLock)          |
|  - Routes: QRLobby <--> GameHub <--> Active GameModule (React.lazy)     |
+------------------+----------------------------------+-------------------+
                   |                                  |
                   v                                  v
+----------------------------------+  +-----------------------------------+
|  Game Registry (src/core/registry)|  | Transport Engine (src/core/webrtc)|
|  - GameModule / GameManifest     |  |  - PeerManager (Star Topology)    |
|  - GameRegistry.register/list/   |  |    Host <-> up to 3 Guests        |
|    get/filter                    |  |  - sdpCompress (GP2O2/GP2A2 QR)   |
|  - Zero static game imports      |  |  - mqttRelay (E2EE AES-GCM backup)|
+------------------+---------------+  +-----------------+-----------------+
                   |                                    |
                   | Dynamic import() via load()        | WireMessage envelopes
                   v                                    v
+-------------------------------------------------------------------------+
|                 Pluggable Game Modules (src/games/*)                    |
|  +-----------------------------+    +--------------------------------+  |
|  | src/games/ludo/             |    | src/games/skribbl/             |  |
|  |  manifest.ts + index.ts     |    |  manifest.ts + index.ts        |  |
|  |  ludoEngine.ts + LudoGame   |    |  skribblEngine + skribblStream |  |
|  |  (Standalone GameModule)    |    |  (Standalone GameModule)       |  |
|  +-----------------------------+    +--------------------------------+  |
|  +-----------------------------+    +--------------------------------+  |
|  | Future: src/games/psych/    |    | Future: src/games/duels/*      |  |
|  +-----------------------------+    +--------------------------------+  |
+-------------------------------------------------------------------------+
```

### Core Boundaries & Contracts

1. **Core Protocol (`src/core/protocol/messages.ts`):**
   - Shell control messages (`SHELL_HELLO`, `SHELL_ROSTER`, `SHELL_LAUNCH_GAME`, `SHELL_RETURN_HUB`, `SHELL_KICK`) travel exclusively over the `reliable` ordered channel.
   - Game synchronization envelopes:
     - `GAME_STATE<TState>` (`reliable`, Host → Guests): authoritative state snapshots with monotonic `seq`.
     - `GAME_ACTION<TAction>` (`reliable`, Guest/Host → Host): player intent actions validated by the Host's pure reducer engine.
     - `GAME_STREAM<TPayload>` (`fast` unreliable channel, Peer → Host → Other Peers): high-frequency ephemeral frames (e.g., 60fps drawing segments, cursors) where latency matters more than retransmission.
2. **Game Module SDK (`src/core/registry/gameModule.ts` & `gameRegistry.ts`):**
   - `GameManifest` declares static discovery, eligibility (`minPlayers`, `maxPlayers`), visual styling (`accentHex`, `buttonTextHex`, `icon`), search `tags`, offline capability flags, and `specPath`.
   - `GameModule` pairs `manifest` with `load: () => Promise<{ default: ComponentType<GameComponentProps> }>`.
   - `GameRegistry` validates non-empty IDs, valid player ranges (`1 <= minPlayers <= maxPlayers`), and unique registration, preserving deterministic insertion order for `list()` and supporting multi-criteria `filter(criteria)`.
3. **Lazy Component Caching (`src/App.tsx`):**
   - `React.lazy(mod.load)` wrappers are memoized in a module-level `Map<GameId, ComponentType<GameComponentProps>>` (`lazyGameCache`) so re-renders of `App` never re-create a lazy component identity or cause state loss / remount flicker.
4. **Transport Reliability & Dual-Path Connectivity (`src/core/webrtc/`):**
   - **Primary Path (100% Offline LAN):** Direct WebRTC DataChannels (`reliable` + `fast`) bootstrapped via compressed SDP QR codes (`sdpCompress.ts`). Scores private RFC-1918 LAN IPs above CGNAT (`100.64.0.0/10`) and diagnoses Chrome Local Network Access (`local-network`) permissions.
   - **Automatic Fallback Path (Online AP-Isolated Wi-Fi):** If direct LAN UDP packets are dropped by router AP isolation and internet access is available, `PeerManager` automatically falls back to `MqttRelayLink` (`mqttRelay.ts`) with AES-256-GCM end-to-end encryption derived from the QR-exchanged ICE credentials.

## Alternatives Considered

### Alternative 1: Static Switch Registry (Map of Eagerly Imported Components)
- **Description:** Keep static `import { LudoGame } from ...` in `src/games/index.ts` and store `component: ComponentType<GameComponentProps>` directly on `GameModule`.
- **Rejection Rationale:** Eagerly importing every game pulls every game's SVG assets, canvas logic, and offline dictionaries (e.g., Skribbl's 160+ words, future Psych! trivia packs) into the initial boot bundle. This hurts cold-start latency on low-end mobile phones and blocks the planned **Download Specific Apps / On-Demand Game Packs** roadmap feature, which requires Vite chunk isolation per `GameId`.

### Alternative 2: Dynamic Plugin Discovery via `import.meta.glob('./*/index.ts')`
- **Description:** Auto-discover every subdirectory under `src/games/` at build time without an explicit registration list in `src/games/index.ts`.
- **Rejection Rationale:** Implicit filesystem globbing makes catalog ordering non-deterministic, complicates incremental PRs (where a work-in-progress folder or test fixture could accidentally register), and obscures the single explicit composition root (`registerBuiltinGames()`). Explicit registration in `src/games/index.ts` is 1 line per game, preserves deterministic Hub ordering, and stays trivially testable with isolated `new GameRegistry()` instances.

### Alternative 3: Iframe / Web Worker Sandboxed Micro-Frontends
- **Description:** Host each game inside an isolated `<iframe>` communicating with the Parent Shell via `window.postMessage`.
- **Rejection Rationale:** Introduces asynchronous serialization overhead on high-frequency touch drawing (`SkribblGame` pointer events), breaks seamless Tailwind design-system sharing, complicates mobile viewport/keyboard resizing, and requires duplicate Service Worker cache management for zero security benefit (all GamesP2 games are first-party audited modules).

### Alternative 4: Move Game State Into `PeerManager`
- **Description:** Store active game state inside `PeerManager` and expose game-specific reducer hooks on the connection manager.
- **Rejection Rationale:** Re-couples transport and gameplay logic. Keeping `PeerManager` strictly a message router (`broadcastGameState`, `sendGameAction`, `sendGameStream`) lets each game own a pure, deterministic, unit-testable engine (`ludoEngine.ts`, `skribblEngine.ts`) completely independent of WebRTC.

## Non-Functional Requirements

- **Offline Resilience:** Initial PWA load precaches the shell and built-in lazy game chunks via Workbox (`globPatterns: ['**/*.{js,css,html,ico,png,svg,json,woff2}']`), guaranteeing 100% offline launch after first visit.
- **Cold-Start Performance:** Core shell JS remains separated from individual game chunks; lazy module loading from Workbox cache resolves in `< 100ms` on mid-range mobile devices.
- **Zero Core Regression:** Strict TypeScript (`tsc -b`), zero `oxlint` warnings/errors, and 100% passing Vitest unit suite (`npm run lint && npm test && npm run build`) enforced on every PR.
- **Deterministic State Sync:** Every game must implement a pure reducer function `(state, action, actorId) => nextState` so Host validation is deterministic and unit-testable without DOM or WebRTC mocks.

## Future Improvements

- **Per-Game Standalone Migrations (Complete):** Both [Ludo Party](./games/ludo.md) and [Skribbl Offline](./games/skribbl.md) now run as standalone lazy-loaded `GameModule` packages with zero game-specific types in `src/core/`.
- **Hub Discovery & Player-Count Filtering (Complete):** [Hub Search & Player-Count Filtering](./hub-discovery-filters.md) wires `gameRegistry.filter(...)` to an instant Search Bar and Player-Count filter pills in `GameHub`.
- **Selective On-Demand Game Downloads:** Allow users to opt-in to caching heavy content packs (e.g., *Psych!* trivia decks) per `gameId` via Cache Storage API — tracked in [feature-roadmap.md](./feature-roadmap.md).

## Detailed Implementation Plan

1. **PR 1 (`refactor/egm-ecosystem-base` — Done):**
   - Open `GameId = string` and genericize `GameStreamMessage<TPayload>` in `src/core/protocol/messages.ts`.
   - Genericize `PeerManager.sendGameStream<TPayload>` in `src/core/webrtc/PeerManager.ts`.
   - Create `src/core/registry/gameModule.ts`, `src/core/registry/gameRegistry.ts`, and `src/core/registry/gameRegistry.test.ts`.
   - Create `src/games/index.ts` (`registerBuiltinGames`) and call it from `src/main.tsx`.
   - Refactor `src/App.tsx` (cached `React.lazy` + `<Suspense>` + unknown-game fallback) and `src/core/components/GameHub.tsx` (registry-driven cards and manifest-based player-count checks).
   - Bootstrap EGM contract `README.md` hierarchy across root and `src/` + create `docs/designs/README.md`, `ecosystem-architecture.md`, and `feature-roadmap.md`.
2. **PR 2 (`feat/game-ludo-module-spec` — Done):** Migrated Ludo to `src/games/ludo/{manifest.ts,index.ts,README.md}` and added [docs/designs/games/ludo.md](./games/ludo.md).
3. **PR 3 (`feat/game-skribbl-module-spec` — Done):** Migrated Skribbl to `src/games/skribbl/{manifest.ts,index.ts,skribblStream.ts,README.md}`, removed deprecated Skribbl types from `messages.ts`, and added [docs/designs/games/skribbl.md](./games/skribbl.md).
4. **PR 4 (`feat/hub-search-player-filter` — Done):** Added Search Bar + Player-Count Filter UI to `GameHub.tsx`, added [docs/designs/hub-discovery-filters.md](./hub-discovery-filters.md), and expanded registry filter tests.

## Verification Plan

- **Unit Tests (`npm test`):**
  - `src/core/registry/gameRegistry.test.ts` verifies valid registration, duplicate ID rejection, invalid player-range rejection, insertion ordering, unregister/clear, and search + player-count filter predicates.
  - Existing suites (`sdpCompress.test.ts`, `mqttRelay.test.ts`, `ludoEngine.test.ts`, `skribblEngine.test.ts`) continue passing with zero modifications to game rules.
- **Static & Bundle Verification (`npm run lint && npm run build`):**
  - `oxlint` passes with 0 warnings and 0 errors.
  - `tsc -b` compiles cleanly across strict TypeScript configs.
  - `vite build` confirms separate chunk emission for `LudoGame` and `SkribblGame` and valid Workbox precache generation (`dist/sw.js`).
- **Contract Verification:** Confirm every file/symbol reference and relative link in root and `src/**` EGM `README.md` files resolves to existing paths.

---
*Drafted with EGM*
