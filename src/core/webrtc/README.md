# Core WebRTC & Transport (`src/core/webrtc`)

## Overview
Implements the zero-backend Star-Topology P2P networking engine (`Host ↔ up to 3 Guests`), compressed SDP QR signaling (`GP2O2:` / `GP2A2:`), zero-knowledge AES-256-GCM MQTT WebSocket relay fallback for AP-isolated routers, and mobile Screen Wake Lock management.

## Interface
- `[PeerManager.ts:PeerManager]` — Star-topology session controller exposing:
  - State subscriptions: `subscribeSnapshot`, `subscribeGameEvents`, `getSnapshot`.
  - Room lifecycle: `startHost`, `startLocalPassAndPlay`, `createOfferForGuest`, `acceptGuestAnswer`, `cancelPendingOffer`, `pingHostCandidates`, `acceptHostOffer`, `removeGuest`, `disconnectAll`.
  - Game routing: `broadcastRoster`, `launchGame`, `returnToHub`, `broadcastGameState`, `sendGameAction`, `sendGameStream`, `sendReliable`, `sendFast`.
- `[PeerManager.ts:MAX_PLAYERS]`, `[PeerManager.ts:PeerSnapshot]`, `[PeerManager.ts:PeerEvents]`, `[PeerManager.ts:GameEventListener]`, `[PeerManager.ts:HandshakeDiagnostics]`, `[PeerManager.ts:LocalNetworkPermState]` — Transport state snapshots, diagnostic counters, and listener contracts.
- `[sdpCompress.ts:compressSDP]`, `[sdpCompress.ts:compressSDPWithStats]`, `[sdpCompress.ts:decompressSDP]`, `[sdpCompress.ts:detectSignalKind]` — Lossless SDP stripping, candidate scoring (`isPrivateIpv4`, `isCgnatIpv4`), and `lz-string` QR payload encoding/decoding (`OFFER_PREFIX`, `ANSWER_PREFIX`, `OFFER_PREFIX_V2`, `ANSWER_PREFIX_V2`).
- `[mqttRelay.ts:MqttRelayLink]`, `[mqttRelay.ts:deriveRelayCredentials]`, `[mqttRelay.ts:extractOfferSecrets]`, `[mqttRelay.ts:encryptRelayPayload]`, `[mqttRelay.ts:decryptRelayPayload]` — WebSocket MQTT 3.1.1 framing (`encodeRemainingLength`, `buildMqttConnectPacket`, `buildMqttSubscribePacket`, `buildMqttPublishPacket`, `parseMqttPackets`, `extractPublishPayload`) and AES-256-GCM payload encryption derived from QR ICE credentials.
- `[useWakeLock.ts:useWakeLock]` — React hook wrapping `navigator.wakeLock` to prevent mobile screens from dimming during active rooms/matches.

## Invariants
- `PeerManager` enforces `MAX_PLAYERS = 4` (1 Host + up to 3 Guests).
- Direct LAN WebRTC is always attempted first with RFC-1918 private IPv4 candidates prioritized over CGNAT (`100.64.0.0/10`); `MqttRelayLink` activates only after the direct handshake timeout when internet connectivity exists.
- `sendGameAction` routes locally via `emitGameAction` in `'host'` and `'local'` modes and over the `reliable` channel in `'guest'` mode.
- `sendGameStream` prefers the unreliable `fast` channel (`ordered: false, maxRetransmits: 0`) and relays Guest streams through the Host (`relayFastExcept`) without echoing back to the sender.
- `PeerManager` MUST remain game-agnostic (no imports from `src/games/*`).

## Side Effects
- Opens `RTCPeerConnection` and `RTCDataChannel` sockets, queries Chrome `local-network` permission state, and opens WebSocket fallback connections (`MqttRelayLink`) when direct LAN UDP fails.
- Acquires and releases browser Screen Wake Lock handles via `navigator.wakeLock.request('screen')`.
- Manages internal `setInterval` / `setTimeout` timers for ICE polling and relay fallback, all cleared in `disconnectAll()` and `removeGuest()`.

## Verification
```bash
npx vitest run src/core/webrtc/sdpCompress.test.ts src/core/webrtc/mqttRelay.test.ts
```
