# GamesP2 Blueprint

## System Overview
**GamesP2** is a 100% offline-first Progressive Web App (PWA) party-game hub deployed as a static site on GitHub Pages (`https://super-sam.github.io/GamesP2/`). Devices connect peer-to-peer over local Wi-Fi or mobile hotspot using compressed WebRTC SDP QR handshakes (`GP2O2:` / `GP2A2:`) with automatic E2EE relay fallback on AP-isolated routers — requiring zero backend servers and zero internet after first load.

GamesP2 separates a reusable **Parent Shell** (QR pairing lobby, room roster, Star-Topology P2P router, Screen Wake Lock, and `GameRegistry`) from **pluggable, lazy-loaded Game Modules** (currently *Ludo Party* and *Skribbl Offline*, extensible to *Psych!*, 2-player duels, and on-demand offline packs).

## Quickstart & Deployment
```bash
npm install
npm run dev
```

Configured with `base: './'` in `vite.config.ts` (Workbox precaching via `vite-plugin-pwa`) and `.github/workflows/deploy.yml` for automated GitHub Pages deployment on push to `main`.

## Subdirectories & System Boundaries
- [`docs/designs/`](./docs/designs/README.md) — Living EGM architecture specifications (`ecosystem-architecture.md`, `feature-roadmap.md`) and per-game specs ([`games/ludo.md`](./docs/designs/games/ludo.md), [`games/skribbl.md`](./docs/designs/games/skribbl.md)).
- [`src/`](./src/README.md) — Application source tree:
  - [`src/core/`](./src/core/README.md) — Game-agnostic protocol, WebRTC/relay transport, `GameRegistry` SDK, and Shell UI (`QRLobby`, `GameHub`).
  - [`src/games/`](./src/games/README.md) — Standalone lazy-loaded game modules ([`ludo/`](./src/games/ludo/README.md), [`skribbl/`](./src/games/skribbl/README.md)) and central `registerBuiltinGames` entrypoint.

## Global Invariants
1. **Unidirectional Dependency Graph:** `src/core/` MUST NEVER import from `src/games/`. Only `src/main.tsx` invokes `registerBuiltinGames()`, and `src/App.tsx` + `src/core/components/GameHub.tsx` read games exclusively through `gameRegistry`.
2. **Host-Authoritative Determinism:** Every game owns a pure reducer engine (`(state, action, actorId) => nextState`) executed authoritatively by the Host (or local Pass-and-Play device) and broadcast via `GAME_STATE`.
3. **Offline-First PWA Integrity:** Every bundled game must work with zero network requests after initial load, and all emitted lazy chunks must remain covered by Workbox precaching (`vite.config.ts`).
4. **Incremental Playability & Spec-First Growth:** Every new game or major feature ships in its own incremental PR with a dedicated EGM spec doc under `docs/designs/`, updated `README.md` contracts, and a green lint/test/build gate.

## Global Side Effects
- Browser Camera (`html5-qrcode`) during QR scanning in `QRLobby`.
- Local LAN WebRTC UDP/ICE sockets, optional E2EE WebSocket MQTT relay fallback when internet is available and direct UDP is blocked, and Screen Wake Lock (`navigator.wakeLock`).
- Service Worker registration and Workbox Cache Storage precaching (`vite-plugin-pwa`).

## System Verification
Run the full lint, unit test, and production bundle verification pipeline:
```bash
npm run lint && npm test && npm run build
```
