# Core Engine (`src/core`)

## Overview
Houses the game-agnostic Parent Shell runtime: wire protocol codecs, Star-Topology WebRTC + encrypted relay networking, pluggable game module registry, and lobby/hub UI components.

## Subdirectories & Boundaries
- [`protocol/`](./protocol/README.md) — Shared wire envelope types (`WireMessage`, `GameId`) and JSON codecs. Leaf dependency with zero internal imports.
- [`webrtc/`](./webrtc/README.md) — `PeerManager`, SDP QR compression, encrypted MQTT relay fallback, and Screen Wake Lock hook. Depends only on `protocol/`.
- [`registry/`](./registry/README.md) — `GameModule` / `GameManifest` SDK contracts and `GameRegistry` singleton. Depends only on `protocol/` and type-only references to `webrtc/`.
- [`components/`](./components/README.md) — `QRLobby` and `GameHub` React views. Depends on `protocol/`, `registry/`, and `webrtc/`.

**Boundary Rule:** Nothing inside `src/core/` may import from `src/games/`.
