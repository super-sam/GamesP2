# Hub Search & Player-Count Filtering Specification

- **Author:** GamesP2 Engineering
- **Status:** Implemented
- **Date:** 2026-12-15

## Overview

As **GamesP2** grows from its initial two games (*Ludo Party* and *Skribbl Offline*) toward a broader catalog (*Psych!*, 2-player duels, trivia packs, and card games), players need an effortless, zero-latency way inside `GameHub` to locate a game that fits both their mood and the exact number of friends currently paired in the room.

This specification defines **instant keyword search** and **player-count filter pills** (`All`, `Fits Room (N)`, `2 Players`, `3–4 Players`) inside `src/core/components/GameHub.tsx`, powered by the pure `GameRegistry.filter(criteria)` query engine in `src/core/registry/gameRegistry.ts`.

## The Problem

1. **Unfiltered Static Catalog:** Once 5–15 games are registered in `GameRegistry`, scrolling vertically through full launcher cards on mobile screens makes it slow to find a specific game (e.g., `"skribbl"`, `"dice"`, `"duel"`, `"bluff"`).
2. **Player-Count Mismatch Friction:** A 2-player room shouldn't have to scan past 3–8 player party games (like *Psych!*), and a 4-player room shouldn't have to scan past strict 2-player duels (like *Connect Four* or *Battleship*).

## Goals

- Add an accessible, mobile-friendly **Search Bar** in `GameHub` that filters registered games instantaneously across `id`, `title`, `tagline`, `category`, `tags`, and `highlights`.
- Add one-tap **Player-Count Filter Pills**:
  - `All` — show every registered game.
  - `Fits Room (N)` — show only games whose `[minPlayers, maxPlayers]` range includes the current number of connected players (`N`).
  - `2 Players` — show games supporting 2-player play (`minPlayers <= 2 && maxPlayers >= 2`).
  - `3–4 Players` — show games supporting 3–4 players (`maxPlayers >= 3 && minPlayers <= 4`).
- Combine search query + player-count filter via logical AND using `gameRegistry.filter(...)`, display a live result counter, and render a helpful empty-state card with a one-tap `Clear filters` recovery CTA.
- Cover all filter edge cases (case-insensitivity, whitespace trimming, combined criteria, zero matches, room size `1`) with deterministic unit tests in `src/core/registry/gameRegistry.test.ts`.

## Non-Goals

- **Fuzzy Phonetic / Typo-Tolerant Search (e.g., Fuse.js):** Substring matching across rich manifest `tags` + `highlights` + `tagline` is fast, predictable, and adds zero extra bundle kilobytes for a <100 game catalog.
- **Persisting Filter State Across Reloads / URL Query Params:** Hub filters are transient per-session controls that reset cleanly to `All` whenever a fresh room opens.
- **Category & Duration Chips / Download-Pack Filter:** Tracked as P2/P3 follow-ups in [feature-roadmap.md](./feature-roadmap.md) (supported already by `GameFilterCriteria.category`).

## Open Questions

- **Q1 (5+ Player Filter Pill):** When `PeerManager` `MAX_PLAYERS` expands from 4 to 8 (for *Psych!*), should we add a `5+ Players` pill alongside `3–4 Players`? Yes — `PlayerCountFilter` is an explicit union in `src/core/registry/gameRegistry.ts` and can add `'5+p'` in the same PR that raises `MAX_PLAYERS`.

## Critical User Journeys (CUJs)

### CUJ-1: Instant Keyword & Tag Search
- **Given** a room is open in `GameHub`,
- **When** the Host (or Guest browsing the catalog) types `"draw"` or `"dice"` into `#input-hub-search`,
- **Then** the game grid filters immediately on every keystroke (`Showing 1 of 2 games`), shows an inline clear `X` button (`#btn-hub-search-clear`), and restores all games on clear.

### CUJ-2: Filtering by Connected Room Size (`Fits Room`)
- **Given** a Host is alone in a newly created room (`1` connected player) or paired with 2 friends (`3` connected players),
- **When** they tap the `Fits Room (N)` pill (`#filter-players-fits-room`),
- **Then** with `3` players, only games supporting `3` players remain visible (hiding strict 2-player duels); with `1` player, no 2+ player games match and the empty state prompts the Host to pair a friend or clear filters.

### CUJ-3: Combined Search + Player-Count Filter & Empty State Recovery
- **Given** a user selects `2 Players` and types `"chess"` when no chess game is installed yet,
- **When** `gameRegistry.filter(...)` returns `[]`,
- **Then** `GameHub` renders a clean empty-state panel displaying the active criteria and a `Clear filters` button (`#btn-hub-reset-filters`) that resets both `searchQuery` and `playerFilter` in one tap.

## Technical Plan (Architecture)

```text
GameHub.tsx (UI State)
  - searchQuery: string
  - playerFilter: PlayerCountFilter ('all' | 'fits-room' | '2p' | '3-4p')
  - roomPlayerCount = snapshot.players.filter(p => p.connected).length
        |
        v
gameRegistry.filter({ query: searchQuery, playerFilter, roomPlayerCount })
  (src/core/registry/gameRegistry.ts — pure, zero-DOM filtering)
        |
        v
Filtered GameModule[] --> Rendered cards (or Empty State with Clear Filters CTA)
```

### Design Details

- **Zero Core Coupling:** `GameHub.tsx` continues to read only from `gameRegistry` (`list()` for total count, `filter(...)` for active results). No game IDs or game metadata are hardcoded in `GameHub`.
- **Guest Browsing Allowed:** Guests can also search and filter the catalog to browse game rules/highlights while waiting for the Host to launch, while launch buttons remain disabled for non-Host devices (`Host Starts Game`).
- **Accessibility:** Search input carries `aria-label="Search party games"` and `type="search"`; each filter pill uses `aria-pressed={active}` so screen readers announce active filter state clearly.

## Alternatives Considered

### Alternative 1: Filter Games Inside `GameHub.tsx` Inline Without `GameRegistry.filter`
- **Description:** Keep `.filter(...)` predicate logic directly inside `GameHub.tsx`.
- **Rejection Rationale:** Mixes catalog query rules with React JSX, preventing fast Node-only unit tests (the repo runs Vitest in Node without `jsdom`/`@testing-library/react`). Keeping filtering inside `GameRegistry.filter` makes every player-count and search edge case trivially unit-testable in milliseconds and reusable by future components (e.g., an Offline Pack Manager).

### Alternative 2: Client-Side Fuzzy Search Library (Fuse.js / MiniSearch)
- **Description:** Add an external search dependency to score fuzzy edit distances across game cards.
- **Rejection Rationale:** Adds 15–30 KB to the core boot bundle and introduces surprising false-positive matches on a small curated party-game catalog where every `GameManifest` already carries explicit `tags` and `highlights`. Exact case-insensitive substring matching is instant, deterministic, and zero-dependency.

### Alternative 3: Default Filter Set to `Fits Room (N)` Instead of `All`
- **Description:** Automatically hide ineligible games as soon as the Host opens `GameHub` with 1 player.
- **Rejection Rationale:** When a Host first creates a room (`1` connected player) before pairing friends, defaulting to `Fits Room (1)` would show an empty screen instead of showcasing the available party games! Defaulting to `All` shows the full catalog immediately (with `"Pair a Friend First"` on launch buttons) while offering `Fits Room (N)` as a single tap once friends are paired.

## Non-Functional Requirements

- **Latency:** Filtering runs synchronously in `< 1ms` in memory with zero debounce lag.
- **Zero Bundle Bloat:** Uses existing `lucide-react` icons (`Search`, `SlidersHorizontal`, `X`) and zero new npm packages.
- **Responsive Mobile Layout:** Filter pills wrap cleanly (`flex-wrap`) with generous touch targets (`py-1.5 px-3`) and clear active-pill visual contrast (`bg-amber-400 text-slate-950`).

## Future Improvements

- Category filter pills (`Board`, `Drawing`, `Party`, `Duel`) once 4+ games span multiple categories.
- Offline pack filter pill (`Downloaded` / `Available`) once On-Demand Offline Game Packs ship (tracked in [feature-roadmap.md](./feature-roadmap.md)).

## Detailed Implementation Plan

1. Add `docs/designs/hub-discovery-filters.md` (this spec doc).
2. Update `src/core/components/GameHub.tsx` with Search Bar (`#input-hub-search`), Player-Count Filter Pills (`All`, `Fits Room (N)`, `2 Players`, `3–4 Players`), live match count, and empty-state reset CTA.
3. Expand `src/core/registry/gameRegistry.test.ts` with case-insensitive, whitespace, combined-filter, zero-match, single-player `fits-room`, and `unregister`/`clear` unit tests.
4. Update `src/core/components/README.md`, `docs/designs/README.md`, `docs/designs/ecosystem-architecture.md`, and `docs/designs/feature-roadmap.md`.

## Verification Plan

- **Unit Tests (`npx vitest run src/core/registry/gameRegistry.test.ts`):**
  - Verifies case-insensitive & trimmed search across title, tagline, tags, highlights, and category.
  - Verifies `all`, `fits-room` (1, 2, 3, 5 players), `2p`, and `3-4p` predicates individually and combined with `query`.
  - Verifies zero-match behavior and `unregister` / `clear`.
- **Full Pipeline (`npm run lint && npm test && npm run build`):**
  - Confirm 0 `oxlint` warnings, all Vitest suites passing, clean TypeScript build, and valid Workbox PWA output.

---
*Drafted with EGM*
