# Core UI Components (`src/core/components`)

## Overview
Implements the Parent Shell's two primary navigation views: the QR code WebRTC pairing lobby (`QRLobby`) and the registry-driven party game launcher (`GameHub`).

## Interface
- `[QRLobby.tsx:QRLobby]` — Multi-step Host/Guest QR pairing flow (`html5-qrcode` camera scanner with rear-camera selector + `qrcode.react` renderer + manual paste fallback + LAN/LNA diagnostics) and single-device Pass-and-Play room launcher.
- `[GameHub.tsx:GameHub]` — Room roster manager (connected player badges, Host guest removal, QR add-friend shortcut, offline & Wake Lock badges) and dynamic game launcher grid backed by `gameRegistry.list()`.

## Invariants
- `GameHub` MUST read its game catalog exclusively from `gameRegistry` (`src/core/registry/gameRegistry.ts`) and MUST NOT import individual games from `src/games/*`.
- Launch buttons in `GameHub` are enabled only when the local device is Host or Local Pass-and-Play AND `manifest.minPlayers <= connectedPlayers.length <= manifest.maxPlayers`.
- `QRLobby` releases camera tracks via `Html5Qrcode.stop()` on unmount or step transitions to avoid lingering camera locks on mobile browsers.

## Side Effects
- `QRLobby` accesses device cameras via `navigator.mediaDevices` / `html5-qrcode` and writes clipboard payloads via `navigator.clipboard.writeText` on manual copy.
- Both components delegate all networking mutations to callbacks (`PeerManager` methods passed via props).

## Verification
```bash
npm run lint && npm run build
```
