# Application Source (`src`)

## Overview
Root TypeScript/React source tree for the GamesP2 PWA, separating the game-agnostic Parent Shell (`App.tsx`, `core/`) from lazy-loaded pluggable mini-games (`games/`).

## Local Interface & Invariants
- `[main.tsx]` — Browser entrypoint that calls `registerBuiltinGames()` and mounts `<App />` into `#root`.
- `[App.tsx:App]` — Parent Shell coordinator managing `PeerManager`, `useWakeLock`, online/offline status, and routing between `QRLobby`, `GameHub`, and active lazy-loaded `GameModule` components (memoized in a module-level `lazyGameCache` map inside `<Suspense>`).
- **Composition Root Invariant:** Only `src/main.tsx` bridges `src/games/` (`registerBuiltinGames`) with `App`. `src/App.tsx` reads exclusively from `gameRegistry` and renders an explicit "Game Not Installed" fallback if an unknown `GameId` is launched.

## Subdirectories & Boundaries
- [`core/`](./core/README.md) — Game-agnostic protocol, WebRTC transport, `GameRegistry`, and Shell UI components (`QRLobby`, `GameHub`).
- [`games/`](./games/README.md) — Pluggable game modules and central `registerBuiltinGames` registrar.
