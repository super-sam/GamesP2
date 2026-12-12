# GamesP2 — Offline P2P Party Game Hub

**GamesP2** is a 100% offline-first Progressive Web App (PWA) for nearby multiplayer party games. Devices connect directly peer-to-peer over local Wi-Fi or mobile hotspot using **WebRTC DataChannels** and **compressed QR code handshakes** — with zero backend servers and zero internet required after initial load.

## Features

- **100% Offline-First PWA:** Precached via `vite-plugin-pwa` + Workbox so the entire app loads and plays offline.
- **QR Code WebRTC Handshake:** SDP payloads are stripped of unused media lines, filtered for local host ICE candidates, and compressed with `lz-string` (`GP2O:` / `GP2A:`) for fast, low-density QR scanning.
- **Star-Topology P2P Engine (`Host ↔ up to 3 Guests`):**
  - `reliable` ordered DataChannel for lobby roster, game launches, Ludo turns, and Skribbl guesses/scores.
  - `fast` unreliable DataChannel (`ordered: false, maxRetransmits: 0`) for smooth live canvas strokes.
- **Screen Wake Lock:** Keeps mobile screens awake automatically while in a room or game.
- **Solo / Pass-and-Play Test Mode:** Play 2–4 player games on a single device with zero camera pairing required.

## Included Party Games

1. **Ludo Party (`2–4 players`):** Roll 6 to exit base, 8 safe start & star tiles, captures, bonus rolls, triple-6 forfeit, and exact-roll home stretch on an animated SVG board.
2. **Skribbl Offline (`2–4 players`):** 160+ bundled offline drawable words, touch-friendly HTML5 canvas (10 colors, eraser, 3 brush sizes, undo/clear), live stroke streaming, progressive letter hints, typo-aware `"So close!"` matching, and speed-based scoring.

## Local Development

```bash
npm install
npm run dev
```

Run tests, lint, and production build:

```bash
npm run lint
npm test
npm run build
```

## GitHub Pages Deployment

Configured with `base: './'` in `vite.config.ts` and `.github/workflows/deploy.yml` to build and deploy `dist/` automatically to `https://super-sam.github.io/GamesP2/` on push to `main`.
