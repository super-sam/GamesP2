# GamesP2 Feature Roadmap & Ecosystem Wishlist

- **Author:** GamesP2 Engineering
- **Status:** Living Backlog
- **Date:** 2026-12-15

## Overview

This document captures the prioritized feature roadmap for the **GamesP2** offline party-game ecosystem. Every item listed here is designed to plug cleanly into the architecture defined in [ecosystem-architecture.md](./ecosystem-architecture.md) and will receive its own dedicated EGM spec doc and incremental PR when implemented.

## The Problem

With the core WebRTC QR pairing engine and initial two party games (*Ludo Party* and *Skribbl Offline*) working, growing GamesP2 into a rich multi-game party hub requires:

1. **Fast Game Discovery:** As the catalog expands beyond 2 games, players need instant search and player-count filters to find a game that matches who is currently in the room.
2. **Diverse Game Catalog:** Players want social bluffing party games (*Psych!*), tight head-to-head **2-Player Duel** games, and quick filler games alongside classic board/drawing titles.
3. **Storage & Bandwidth Control:** Shipping large trivia decks, word packs, or audio/art assets for every game inside one monolithic precache bloats install size for players who only want specific games.
4. **Zero-Friction Offline Android Networking:** Android mobile hotspots sometimes enable AP client isolation, blocking LAN WebRTC UDP unless players change OS permissions or use a native nearby transport.

## Goals

- Maintain a clear, prioritized backlog of high-value ecosystem features with crisp scope, player ranges, and architectural dependencies.
- Sequence delivery so foundational discovery features (Search Bar & Player-Count Filters) land immediately in PR 4, unblocking rapid 1-game-per-PR catalog growth.
- Ensure every upcoming game and platform feature specifies its required changes to `GameManifest`, `PeerManager`, or PWA caching up front.

## Non-Goals

- Implementing all roadmap games in a single monolithic PR (each game ships in its own PR with its own `docs/designs/games/<id>.md` spec doc).
- Committing to fixed calendar release dates or monetization/store distribution timelines.

## Open Questions

- **Q1 (Psych! Player Cap):** Should *Psych!* launch first for 3–4 players (zero `PeerManager` color/slot changes) and later expand to 3–8 players, or wait until `MAX_PLAYERS` is upgraded to 8?
- **Q2 (Custom Prompt Packs):** Should *Psych!* support importing/sharing custom JSON prompt packs between Host and Guests over the `reliable` DataChannel?

## Roadmap Priority Matrix

| Priority | Feature | Category | Player Range | Target Milestone | Spec Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P0** | **Search Bar for Apps** | Hub Discovery | All | **PR 4** (`feat/hub-search-player-filter`) | Implemented ([hub-discovery-filters.md](./hub-discovery-filters.md)) |
| **P0** | **Filter Apps by Number of Players** (`All`, `Fits Room`, `2 Players`, `3–4 Players`) | Hub Discovery | All | **PR 4** (`feat/hub-search-player-filter`) | Implemented ([hub-discovery-filters.md](./hub-discovery-filters.md)) |
| **P1** | **Psych! Party Bluffing Game** | Party / Trivia | 3–8 Players (3–4 MVP) | Next Game PR | Proposed (below) |
| **P1** | **2-Player Apps / Duels Collection** (*Connect Four*, *Ultimate Tic-Tac-Toe*, *Dots & Boxes*, *Battleship*) | Duel / Strategy | 2 Players (`min: 2, max: 2`) | Incremental Game PRs | Proposed (below) |
| **P2** | **Download Specific Apps (On-Demand Offline Packs)** | PWA / Storage | All | Platform PR | Proposed (below) |
| **P2** | **Native Android Transport (Capacitor + Google Nearby Connections)** | Networking / Native | 2–8 Players | Native Wrapper PR | Proposed (below) |
| **P3** | **Hub Category & Duration Filters + Room UX Polish** | Hub UX | All | Enhancement PR | Proposed (below) |

---

## Feature Specifications (Wishlist Backlog)

### 1. Search Bar for Apps *(P0 — Implemented in PR 4; see [hub-discovery-filters.md](./hub-discovery-filters.md))*
- **Summary:** Instant client-side search input in `GameHub` filtering registered `GameModule` cards across `title`, `tagline`, `category`, `tags`, and `highlights` via `gameRegistry.filter({ query })`.
- **Key UX Details:** Debounce-free instant filtering (catalog is in-memory), one-tap clear button, accessible label, and empty-state reset CTA.

### 2. Filter Apps by Number of Players *(P0 — Implemented in PR 4; see [hub-discovery-filters.md](./hub-discovery-filters.md))*
- **Summary:** Tactile filter pills directly beneath the Search Bar in `GameHub`:
  - `All` — show every registered game.
  - `Fits Room (N)` — show only games where `minPlayers <= connectedPlayers.length <= maxPlayers`.
  - `2 Players` — show games supporting 2-player head-to-head play (`minPlayers <= 2 && maxPlayers >= 2`).
  - `3–4 Players` — show party games supporting 3–4 players (`maxPlayers >= 3 && minPlayers <= 4`).
- **Integration:** Combines cleanly with the search query through `gameRegistry.filter(...)` and visually highlights games eligible for the current room roster.

### 3. Psych! — Offline Party Bluffing Game *(P1)*
- **Summary:** A crowd-favorite trivia-bluffing party game inspired by *Psych!* / *Balderdash*, designed for 100% offline play on personal phones (each player's screen stays private!).
- **Core Loop:**
  1. **Prompt Reveal:** Host picks a category deck (e.g., *Weird Words*, *Is That a Fact?*, *Movie Bluff*, *Bizarre Laws*) and broadcasts a bundled trivia question to all devices.
  2. **Secret Bluff Submission:** Every player privately writes a plausible fake answer on their own phone (`GAME_ACTION: SUBMIT_BLUFF`) before the countdown ends.
  3. **Anonymous Ballot:** Host shuffles all player bluffs together with the **1 real answer** (deduplicating exact matches and auto-crediting players who guessed the truth) and broadcasts the anonymous ballot.
  4. **Voting:** Each player taps the answer they believe is real (cannot vote for their own bluff).
  5. **Dramatic Reveal & Scoring:** Reveal who wrote each bluff and who fell for it!
     - `+2 pts` for picking the true answer.
     - `+1 pt` for every rival fooled by your fake answer.
     - Optional `"Psych!"` bonus badge for the player who fooled the most rivals in a round.
- **Technical Requirements:**
  - Bundled offline prompt bank (200+ categorized prompts with verified true answers) shipped inside `src/games/psych/promptBank.ts`.
  - Strict private-screen enforcement (ideal showcase for multi-device P2P; Pass-and-Play requires a "Pass phone to [Player]" privacy curtain).
  - *Follow-up enhancement:* Expand `PeerManager` `MAX_PLAYERS` from 4 to 8 for large living-room groups.

### 4. 2-Player Apps / Duels Category *(P1)*
- **Summary:** Dedicated quick head-to-head games tagged `category: 'duel'` with `minPlayers: 2, maxPlayers: 2` so two friends waiting in transit or sitting on a flight have instant zero-setup games discoverable via the `2 Players` filter.
- **Candidate Modules (1 PR + 1 Spec Doc Each):**
  1. **Connect Four Blitz:** Classic 7×6 drop-disc board with animated gravity drop, win-line highlight, and rematch counter.
  2. **Ultimate Tic-Tac-Toe:** 9 nested 3×3 meta-boards where your cell choice dictates your opponent's next sub-board — deep strategy in 5 minutes.
  3. **Dots & Boxes:** Touch grid where completing a square grants a bonus turn and claims territory in your player color.
  4. **Fleet Battle (Battleship):** Classic secret-grid ship placement (leveraging separate P2P phone screens!) + turn-based salvo radar.
- **Hub Behavior:** When 3–4 players are connected in a room, `GameHub` automatically disables launch on `maxPlayers: 2` games with a clear `"Max 2 Players"` label (and hides them when `Fits Room` filter is active).

### 5. Download Specific Apps / On-Demand Offline Game Packs *(P2)*
- **Summary:** Let users keep the base GamesP2 shell tiny (~250 KB) and selectively **Download** or **Remove** individual games/content packs for offline use directly from `GameHub`.
- **Proposed Architecture:**
  - Split Workbox caching into **Core Precache** (Shell, QRLobby, GameHub, WebRTC engine) and **Per-Game Pack Caches** (`gamesp2-pack-<gameId>-v<hash>` via Cache Storage API).
  - Build-time Vite plugin emits a `game-packs.json` manifest listing each game's lazy JS/CSS/asset chunk URLs and exact byte size (e.g., `Ludo Party · 42 KB`, `Psych! Deluxe · 310 KB`).
  - `GameHub` displays an offline pack state badge (`Downloaded Offline`, `Download (42 KB)`, or `Remove`) and gracefully prompts Guests if the Host launches a game whose pack is not cached locally.
  - **Host-to-Guest P2P Pack Transfer (Stretch Goal):** Allow a Host who has a game pack cached offline to stream a JSON content pack (e.g., trivia prompts or word lists) directly to Guests over the `reliable` DataChannel when everyone is offline!

### 6. Native Android Transport Plugin (Capacitor + Google Nearby Connections) *(P2)*
- **Summary:** Wrap the existing Vite PWA in Capacitor (~2–3 days for MVP) and add a native `NearbyTransport` plugin backed by **Google Play Services Nearby Connections API (`P2P_STAR`)**.
- **Why It Matters:** Bypasses Android hotspot AP client isolation and Chrome `local-network` permission quirks by letting Android automatically negotiate Wi-Fi Direct / Wi-Fi Aware / Bluetooth discovery completely offline with zero router configuration.
- **Architecture Fit:** Implement a `TransportAdapter` interface beneath `PeerManager` so the exact same `WireMessage` protocol and all `GameModule` components work identically on both Web PWA and Android APK.

### 7. Room & Hub UX Enhancements *(P3)*
- **Category & Playtime Filter Chips:** Filter by `Board`, `Drawing`, `Party`, `Duel`, or quick `< 5 min` rounds.
- **Rematch Vote & Session Scoreboard:** Track cumulative wins across multiple games played in the same room session.
- **Spectator Mode:** Allow extra devices in a room to spectate a `2-Player Duel` live while waiting for their turn ("Winner Stays On").

## Critical User Journeys (CUJs)

### CUJ-1: Finding a 2-Player Game Quickly
- **Given** two friends are paired in `GameHub` with 6+ games registered,
- **When** the Host taps the `2 Players` (or `Fits Room (2)`) filter pill or types `"duel"` in the search bar,
- **Then** the catalog instantly narrows to eligible 2-player games with launch buttons enabled.

### CUJ-2: Playing Psych! Offline on a Road Trip
- **Given** 4 friends are connected over a local hotspot with no mobile data,
- **When** the Host launches *Psych!*, each player writes a fake answer privately on their own screen, votes on the shuffled ballot, and sees who got fooled,
- **Then** the entire multi-round game completes with zero internet traffic and persistent scores.

### CUJ-3: Managing Offline Storage per Game
- **Given** a user is on Wi-Fi preparing for a flight,
- **When** they open `GameHub` and tap `Download` on *Ludo Party* and *Psych!* while skipping larger packs,
- **Then** only the selected game chunks are pinned in Cache Storage and show `Downloaded Offline` badges once Airplane Mode is enabled.

## Technical Plan (Architecture)

All roadmap features extend three clean seams established in PR 1:

```text
GameManifest (metadata)     ---> Drives Search, Player-Count Filters, Pack Size Badges
GameModule.load() (chunks)  ---> Drives Code-Splitting & Selective Cache Storage Downloads
PeerManager (wire router)   ---> Drives Psych!, 2P Duels, and future Native Nearby Transport
```

## Alternatives Considered

### Alternative 1: Ship Separate Standalone PWAs per Game
- **Rejection Rationale:** Forces friends to scan QR codes and re-pair devices every time they switch from Ludo to Skribbl or Psych!. A unified Parent Shell preserves the connected P2P room across unlimited game switches.

### Alternative 2: Always Precache All Future Games Unconditionally
- **Rejection Rationale:** Works well for 2 lightweight games (current state), but scales poorly once 8–10 games and large trivia/art packs are added. Establishing the lazy `GameModule.load()` seam now lets us transition smoothly to selective caching when total bundle size exceeds ~1–2 MB.

## Non-Functional Requirements

- Every P1/P2 game module must remain playable 100% offline with bundled static assets/dictionaries.
- Every new feature or game requires its own EGM spec doc under `docs/designs/` and unit tests for its pure engine logic.

## Future Improvements

- Update the **Roadmap Priority Matrix** status column in each feature's implementation PR (starting with PR 4 marking Search Bar & Player-Count Filter as **Implemented**).

## Detailed Implementation Plan

1. **PR 4:** Implement P0 Search Bar + Player-Count Filter and add `docs/designs/hub-discovery-filters.md`.
2. **PR 5+:** Implement P1 *Psych!* (with `docs/designs/games/psych.md`) and P1 2-Player Duels one game per PR.
3. **Platform PRs:** Draft dedicated EGM spec docs for On-Demand Offline Game Packs and Capacitor + Nearby Connections before implementation.

## Verification Plan

- Each roadmap item transitions from `Proposed` → `Draft Spec` → `Implemented` only after its dedicated PR passes `npm run lint && npm test && npm run build` and updates [docs/designs/README.md](./README.md).

---
*Drafted with EGM*
