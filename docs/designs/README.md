# GamesP2 Design Specifications

This directory holds the living EGM (Elephant-Goldfish Model) architecture specifications, per-game design specs, and the ecosystem feature roadmap for **GamesP2**.

Every feature or new game module added to GamesP2 must have a spec doc linked in this index before or alongside its implementation PR.

## Specification Index

| Specification | Status | Scope | Document |
| :--- | :--- | :--- | :--- |
| **App Ecosystem & Extensible Game Architecture** | Active | Parent Shell, P2P + Encrypted Relay transport, `GameModule` / `GameRegistry` SDK, lazy-split offline packs | [ecosystem-architecture.md](./ecosystem-architecture.md) |
| **Feature Roadmap & Ecosystem Wishlist** | Active | Prioritized backlog: Search Bar, Player-Count Filter, Psych!, 2-Player Duels, On-Demand App Downloads, Native Android Nearby Transport | [feature-roadmap.md](./feature-roadmap.md) |
| **Ludo Party Game Specification** | Implemented | Standalone `GameModule`, 15×15 geometry, rules engine, Host-authoritative sync | [games/ludo.md](./games/ludo.md) |
| **Skribbl Offline Game Specification** | Implemented | Standalone `GameModule`, dual-channel canvas streaming, word bank, Levenshtein scoring | [games/skribbl.md](./games/skribbl.md) |
| **Hub Search & Player-Count Filtering** | Implemented | Instant search bar and player-count filter pills in `GameHub` | [hub-discovery-filters.md](./hub-discovery-filters.md) |

## Declined Directions

- **Centralized Backend Matchmaking / Account Server:** Rejected to preserve the 100% offline-first, zero-signup, zero-server-cost design constraint of GamesP2. Room pairing stays QR-first over local LAN/hotspot WebRTC, with zero-knowledge encrypted relay fallback only when internet is present and LAN UDP is blocked by router AP isolation.
- **Full-Mesh N×N WebRTC Topology:** Rejected in favor of a Host-centered Star Topology (`Host ↔ Guests`). Full mesh multiplies QR handshakes from $O(N)$ to $O(N^2)$ and introduces distributed state divergence when authoritative turn/score timers are needed.
- **Iframe-Sandboxed Untrusted Game Plugins:** Rejected for bundled first-party games because `postMessage` serialization breaks 60fps pointer-capture canvas drawing and complicates Workbox precaching. First-party games load as code-split ES modules via `GameModule.load()`.

## Scope Limits

- **Core Protocol Stability:** Core wire envelopes (`src/core/protocol/messages.ts`) remain strictly game-agnostic (`GameId = string`, generic `GameStateMessage`, `GameActionMessage`, `GameStreamMessage`). Individual game payload schemas live exclusively inside `src/games/<gameId>/`.
- **Incremental Playability:** `main` must remain 100% playable, lint-clean, tested, and deployable to GitHub Pages after every merged PR.
- **Player Cap Coupling:** Current `PeerManager` star-topology supports up to `MAX_PLAYERS = 4` players; expanding to 5–8 player party games (such as *Psych!*) will require a dedicated transport/color-palette spec update before shipping.

---
*Maintained with EGM*
