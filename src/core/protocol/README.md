# Core Protocol (`src/core/protocol`)

## Overview
Defines the game-agnostic JSON wire protocol (`WireMessage`) exchanged over GamesP2 WebRTC DataChannels and encrypted relay links, along with shared player identity and color metadata.

## Interface
- `[messages.ts:GameId]` — Open string identifier (`string`) routing messages to registered game modules.
- `[messages.ts:PlayerColor]`, `[messages.ts:PLAYER_COLORS]`, `[messages.ts:PLAYER_COLOR_META]` — Shared 4-player color tokens and Tailwind/hex theme metadata.
- `[messages.ts:PlayerInfo]`, `[messages.ts:SessionMode]` — Room roster entries and session roles (`'idle' | 'host' | 'guest' | 'local'`).
- `[messages.ts:ShellHelloMessage]`, `[messages.ts:ShellRosterMessage]`, `[messages.ts:ShellLaunchGameMessage]`, `[messages.ts:ShellReturnHubMessage]`, `[messages.ts:ShellKickMessage]` — Reliable Parent Shell control envelopes.
- `[messages.ts:GameStateMessage]`, `[messages.ts:GameActionMessage]`, `[messages.ts:GameStreamMessage]` — Generic game synchronization envelopes (`TState`, `TAction`, `TPayload`).
- `[messages.ts:WireMessage]` — Discriminated union of all shell and game envelopes.
- `[messages.ts:encodeMessage]`, `[messages.ts:decodeMessage]` — JSON serialization and runtime shape validation (`kind` string check, returning `null` on malformed input).
- *Temporary deprecated aliases:* `[messages.ts:SkribblStrokePoint]` and `[messages.ts:GameStreamPayload]` remain until the Skribbl standalone module PR moves them into `src/games/skribbl/`.

## Invariants
- Core protocol files MUST NOT import from `src/games/*` or `src/core/components/*`.
- `decodeMessage` MUST never throw on malformed or truncated JSON payloads; invalid strings return `null`.
- Every `WireMessage` variant carries a unique string discriminant in `kind`.

## Side Effects
None. Pure TypeScript types, constants, and JSON codec functions.

## Verification
```bash
npm run lint && npm run build
```
