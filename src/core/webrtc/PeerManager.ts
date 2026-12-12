import {
  PLAYER_COLORS,
  decodeMessage,
  encodeMessage,
  type GameActionMessage,
  type GameId,
  type GameStateMessage,
  type GameStreamMessage,
  type GameStreamPayload,
  type PlayerInfo,
  type SessionMode,
  type WireMessage,
} from '../protocol/messages';
import { compressSDP, decompressSDP } from './sdpCompress';

export const MAX_PLAYERS = 4;
const MAX_GUESTS = MAX_PLAYERS - 1;
const ICE_GATHER_HARD_TIMEOUT_MS = 3200;
const ICE_GATHER_SETTLE_AFTER_HOST_MS = 700;

export interface PeerSnapshot {
  mode: SessionMode;
  roomName: string;
  localPlayerId: string;
  players: PlayerInfo[];
  activeGame: GameId | null;
  matchId: string;
  pendingPeerId: string | null;
  connectionStatus: string;
}

export interface PeerEvents {
  onSnapshot?: (snapshot: PeerSnapshot) => void;
  onGameState?: (msg: GameStateMessage) => void;
  onGameAction?: (msg: GameActionMessage) => void;
  onGameStream?: (msg: GameStreamMessage) => void;
  onPeerConnected?: (player: PlayerInfo) => void;
}

export interface GameEventListener {
  onGameState?: (msg: GameStateMessage) => void;
  onGameAction?: (msg: GameActionMessage) => void;
  onGameStream?: (msg: GameStreamMessage) => void;
}

interface GuestConnection {
  peerId: string;
  pc: RTCPeerConnection;
  reliable: RTCDataChannel;
  fast: RTCDataChannel;
  connected: boolean;
  name: string;
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${rand}`;
}

/**
 * Waits for ICE gathering on an offline RTCPeerConnection.
 * Resolves immediately on `complete`, shortly after local host candidates arrive,
 * or at the hard timeout so mobile browsers never stall waiting on unreachable STUN.
 */
function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const hardTimer = setTimeout(finish, ICE_GATHER_HARD_TIMEOUT_MS);

    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (settleTimer) clearTimeout(settleTimer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    }

    function onStateChange() {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    }

    function onCandidate(ev: RTCPeerConnectionIceEvent) {
      if (!ev.candidate) {
        finish();
        return;
      }
      if (ev.candidate.candidate.includes('typ host') && !settleTimer) {
        settleTimer = setTimeout(finish, ICE_GATHER_SETTLE_AFTER_HOST_MS);
      }
    }

    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

/**
 * Star-topology WebRTC DataChannel manager (Host <-> up to 3 Guests)
 * with a reliable ordered channel for state/turns and a fast unreliable channel
 * for low-latency canvas strokes. Also powers offline Solo / Pass-and-Play mode
 * through the exact same interface so game modules remain transport-agnostic.
 */
export class PeerManager {
  private mode: SessionMode = 'idle';
  private roomName = 'GamesP2 Party';
  private localPlayerId = makeId('p');
  private players: PlayerInfo[] = [];
  private activeGame: GameId | null = null;
  private matchId = makeId('m');
  private connectionStatus = 'Ready to pair';

  // Host state
  private guestConnections = new Map<string, GuestConnection>();
  private pendingOffer: GuestConnection | null = null;

  // Guest state
  private hostPc: RTCPeerConnection | null = null;
  private hostReliable: RTCDataChannel | null = null;
  private hostFast: RTCDataChannel | null = null;

  private events: PeerEvents;
  private snapshotListeners = new Set<(snapshot: PeerSnapshot) => void>();
  private gameListeners = new Set<GameEventListener>();

  constructor(events: PeerEvents = {}) {
    this.events = events;
  }

  public subscribeSnapshot(listener: (snapshot: PeerSnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  public subscribeGameEvents(listener: GameEventListener): () => void {
    this.gameListeners.add(listener);
    return () => {
      this.gameListeners.delete(listener);
    };
  }

  public getSnapshot(): PeerSnapshot {
    return {
      mode: this.mode,
      roomName: this.roomName,
      localPlayerId: this.localPlayerId,
      players: this.players.map((p) => ({ ...p })),
      activeGame: this.activeGame,
      matchId: this.matchId,
      pendingPeerId: this.pendingOffer?.peerId ?? null,
      connectionStatus: this.connectionStatus,
    };
  }

  private emitSnapshot() {
    const snap = this.getSnapshot();
    this.events.onSnapshot?.(snap);
    for (const listener of this.snapshotListeners) {
      listener(snap);
    }
  }

  private emitGameState(msg: GameStateMessage) {
    this.events.onGameState?.(msg);
    for (const listener of this.gameListeners) {
      listener.onGameState?.(msg);
    }
  }

  private emitGameAction(msg: GameActionMessage) {
    this.events.onGameAction?.(msg);
    for (const listener of this.gameListeners) {
      listener.onGameAction?.(msg);
    }
  }

  private emitGameStream(msg: GameStreamMessage) {
    this.events.onGameStream?.(msg);
    for (const listener of this.gameListeners) {
      listener.onGameStream?.(msg);
    }
  }

  /**
   * Starts a Host party room. Up to 3 nearby guests can be paired via QR handshake.
   */
  public startHost(hostName: string, roomName?: string) {
    this.disconnectAll();
    const cleanName = hostName.trim() || 'Host';
    this.mode = 'host';
    this.localPlayerId = makeId('host');
    this.roomName = roomName?.trim() || `${cleanName}'s Room`;
    this.activeGame = null;
    this.players = [
      {
        id: this.localPlayerId,
        name: cleanName,
        color: PLAYER_COLORS[0],
        isHost: true,
        connected: true,
      },
    ];
    this.connectionStatus = 'Hosting room — pair friends via QR';
    this.emitSnapshot();
  }

  /**
   * Starts Solo / Pass-and-Play Test Mode on a single device (2–4 players)
   * with zero WebRTC handshake required.
   */
  public startLocalPassAndPlay(playerNames: string[]) {
    this.disconnectAll();
    const clamped = playerNames
      .map((n, idx) => n.trim() || `Player ${idx + 1}`)
      .slice(0, MAX_PLAYERS);
    const finalNames = clamped.length >= 2 ? clamped : ['Player 1', 'Player 2'];

    this.mode = 'local';
    this.localPlayerId = 'local-0';
    this.roomName = 'Pass & Play Table';
    this.activeGame = null;
    this.players = finalNames.map((name, idx) => ({
      id: `local-${idx}`,
      name,
      color: PLAYER_COLORS[idx % PLAYER_COLORS.length],
      isHost: idx === 0,
      connected: true,
    }));
    this.connectionStatus = 'Pass-and-Play offline mode active';
    this.emitSnapshot();
  }

  /**
   * Host generates a compressed QR offer string for the next Guest slot.
   */
  public async createOfferForGuest(): Promise<{ pendingPeerId: string; offerCode: string }> {
    if (this.mode !== 'host') {
      throw new Error('Start hosting before generating a guest QR offer.');
    }
    const connectedGuests = this.players.filter((p) => !p.isHost && p.connected).length;
    if (connectedGuests >= MAX_GUESTS) {
      throw new Error(`Room is full (max ${MAX_PLAYERS} players).`);
    }

    this.cancelPendingOffer();

    const peerId = makeId('guest');
    // 100% offline: empty iceServers array forces purely local LAN / hotspot candidates
    const pc = new RTCPeerConnection({ iceServers: [] });
    const reliable = pc.createDataChannel('reliable', { ordered: true });
    const fast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });

    const conn: GuestConnection = {
      peerId,
      pc,
      reliable,
      fast,
      connected: false,
      name: `Player ${this.players.length + 1}`,
    };

    this.pendingOffer = conn;
    this.wireHostSidePeer(conn);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Failed to create local WebRTC offer.');
    }

    const hostName = this.players[0]?.name || 'Host';
    const offerCode = compressSDP(pc.localDescription, hostName);
    this.connectionStatus = 'Offer QR ready — let guest scan it';
    this.emitSnapshot();

    return { pendingPeerId: peerId, offerCode };
  }

  /**
   * Host scans the Guest's Answer QR to complete the WebRTC P2P handshake.
   */
  public async acceptGuestAnswer(answerCode: string): Promise<{ guestName: string; peerId: string }> {
    if (this.mode !== 'host' || !this.pendingOffer) {
      throw new Error('No pending guest invitation found. Generate an Offer QR first.');
    }

    const decoded = decompressSDP(answerCode);
    if (decoded.kind !== 'answer') {
      throw new Error('Expected a Guest Answer QR, but scanned a Host Offer QR.');
    }

    const conn = this.pendingOffer;
    conn.name = decoded.name || conn.name;
    this.guestConnections.set(conn.peerId, conn);
    this.pendingOffer = null;

    await conn.pc.setRemoteDescription(decoded.sdp);
    this.connectionStatus = `Connecting to ${conn.name}...`;
    this.emitSnapshot();

    return { guestName: conn.name, peerId: conn.peerId };
  }

  public cancelPendingOffer() {
    if (this.pendingOffer) {
      try {
        this.pendingOffer.reliable.close();
        this.pendingOffer.fast.close();
        this.pendingOffer.pc.close();
      } catch {
        // ignore close errors
      }
      this.pendingOffer = null;
      this.emitSnapshot();
    }
  }

  /**
   * Guest scans the Host's Offer QR and generates a compressed Answer QR for the Host to scan back.
   */
  public async acceptHostOffer(
    offerCode: string,
    guestName: string,
  ): Promise<{ answerCode: string; hostName: string }> {
    const decoded = decompressSDP(offerCode);
    if (decoded.kind !== 'offer') {
      throw new Error('Expected a Host Offer QR, but scanned an Answer QR.');
    }

    this.disconnectAll();

    const cleanName = guestName.trim() || 'Guest';
    this.mode = 'guest';
    this.localPlayerId = makeId('guest');
    this.roomName = `${decoded.name}'s Room`;
    this.activeGame = null;
    this.players = [
      {
        id: 'host-pending',
        name: decoded.name || 'Host',
        color: PLAYER_COLORS[0],
        isHost: true,
        connected: false,
      },
      {
        id: this.localPlayerId,
        name: cleanName,
        color: PLAYER_COLORS[1],
        isHost: false,
        connected: true,
      },
    ];

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.hostPc = pc;

    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      if (ch.label === 'reliable') {
        this.hostReliable = ch;
        ch.onopen = () => {
          this.connectionStatus = 'Connected to Host!';
          this.sendReliable({
            kind: 'SHELL_HELLO',
            playerId: this.localPlayerId,
            name: cleanName,
          });
          this.emitSnapshot();
        };
        ch.onmessage = (msgEv) => {
          if (typeof msgEv.data === 'string') {
            this.handleIncomingMessage(msgEv.data, 'host');
          }
        };
        ch.onclose = () => {
          this.connectionStatus = 'Disconnected from Host';
          this.players = this.players.map((p) => (p.isHost ? { ...p, connected: false } : p));
          this.emitSnapshot();
        };
      } else if (ch.label === 'fast') {
        this.hostFast = ch;
        ch.onmessage = (msgEv) => {
          if (typeof msgEv.data === 'string') {
            this.handleIncomingMessage(msgEv.data, 'host');
          }
        };
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        this.connectionStatus = 'P2P Connected (Offline LAN)';
        this.emitSnapshot();
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        this.connectionStatus = 'Connection lost — return to lobby to re-pair';
        this.emitSnapshot();
      }
    };

    await pc.setRemoteDescription(decoded.sdp);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Failed to generate WebRTC Answer.');
    }

    const answerCode = compressSDP(pc.localDescription, cleanName);
    this.connectionStatus = 'Show this Answer QR to the Host';
    this.emitSnapshot();

    return { answerCode, hostName: decoded.name || 'Host' };
  }

  private wireHostSidePeer(conn: GuestConnection) {
    conn.reliable.onopen = () => {
      conn.connected = true;
      this.registerOrUpdateGuest(conn.peerId, conn.name, true);
      this.connectionStatus = `${conn.name} joined!`;
      this.broadcastRoster();
      this.emitSnapshot();
      const player = this.players.find((p) => p.id === conn.peerId);
      if (player) {
        this.events.onPeerConnected?.(player);
      }
    };

    conn.reliable.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        this.handleIncomingMessage(ev.data, conn.peerId);
      }
    };

    conn.fast.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        this.handleIncomingMessage(ev.data, conn.peerId);
      }
    };

    const handleDisconnect = () => {
      if (!conn.connected) return;
      conn.connected = false;
      this.players = this.players.map((p) =>
        p.id === conn.peerId ? { ...p, connected: false } : p,
      );
      this.connectionStatus = `${conn.name} disconnected`;
      this.broadcastRoster();
      this.emitSnapshot();
    };

    conn.reliable.onclose = handleDisconnect;
    conn.pc.onconnectionstatechange = () => {
      if (conn.pc.connectionState === 'failed' || conn.pc.connectionState === 'disconnected') {
        handleDisconnect();
      }
    };
  }

  private registerOrUpdateGuest(peerId: string, name: string, connected: boolean) {
    const existing = this.players.find((p) => p.id === peerId);
    if (existing) {
      this.players = this.players.map((p) =>
        p.id === peerId ? { ...p, name, connected } : p,
      );
      return;
    }

    const usedColors = new Set(this.players.map((p) => p.color));
    const nextColor =
      PLAYER_COLORS.find((c) => !usedColors.has(c)) ??
      PLAYER_COLORS[this.players.length % PLAYER_COLORS.length];

    this.players = [
      ...this.players,
      {
        id: peerId,
        name,
        color: nextColor,
        isHost: false,
        connected,
      },
    ];
  }

  private handleIncomingMessage(raw: string, fromPeerId: string) {
    const msg = decodeMessage(raw);
    if (!msg) return;

    switch (msg.kind) {
      case 'SHELL_HELLO': {
        if (this.mode !== 'host') return;
        const conn = this.guestConnections.get(fromPeerId);
        if (conn) {
          conn.name = msg.name.trim() || conn.name;
          // Keep the connection's canonical peerId or adopt guest's playerId cleanly
          const oldId = conn.peerId;
          if (msg.playerId && msg.playerId !== oldId) {
            this.guestConnections.delete(oldId);
            conn.peerId = msg.playerId;
            this.guestConnections.set(conn.peerId, conn);
            this.players = this.players.filter((p) => p.id !== oldId);
          }
          this.registerOrUpdateGuest(conn.peerId, conn.name, true);
          this.broadcastRoster();
          this.emitSnapshot();
        }
        break;
      }

      case 'SHELL_ROSTER': {
        if (this.mode !== 'guest') return;
        this.roomName = msg.roomName;
        this.players = msg.players;
        this.activeGame = msg.activeGame;
        this.connectionStatus = `Connected (${msg.players.filter((p) => p.connected).length} online)`;
        this.emitSnapshot();
        break;
      }

      case 'SHELL_LAUNCH_GAME': {
        if (this.mode !== 'guest') return;
        this.activeGame = msg.gameId;
        this.matchId = msg.matchId;
        this.emitSnapshot();
        break;
      }

      case 'SHELL_RETURN_HUB': {
        if (this.mode !== 'guest') return;
        this.activeGame = null;
        this.emitSnapshot();
        break;
      }

      case 'SHELL_KICK': {
        if (this.mode !== 'guest') return;
        this.disconnectAll();
        this.connectionStatus = msg.reason || 'Removed from room';
        this.emitSnapshot();
        break;
      }

      case 'GAME_STATE': {
        this.emitGameState(msg);
        break;
      }

      case 'GAME_ACTION': {
        if (this.mode === 'host') {
          this.emitGameAction(msg);
        }
        break;
      }

      case 'GAME_STREAM': {
        // Host relays drawing streams to all other guests for real-time collaborative visibility
        if (this.mode === 'host') {
          this.relayFastExcept(msg, fromPeerId);
        }
        this.emitGameStream(msg);
        break;
      }
    }
  }

  public broadcastRoster() {
    if (this.mode !== 'host') return;
    this.sendReliable({
      kind: 'SHELL_ROSTER',
      roomName: this.roomName,
      players: this.players,
      activeGame: this.activeGame,
    });
  }

  public launchGame(gameId: GameId) {
    if (this.mode !== 'host' && this.mode !== 'local') return;
    this.activeGame = gameId;
    this.matchId = makeId('m');
    if (this.mode === 'host') {
      this.sendReliable({
        kind: 'SHELL_LAUNCH_GAME',
        gameId,
        matchId: this.matchId,
      });
    }
    this.emitSnapshot();
  }

  public returnToHub() {
    if (this.mode !== 'host' && this.mode !== 'local') return;
    this.activeGame = null;
    if (this.mode === 'host') {
      this.sendReliable({ kind: 'SHELL_RETURN_HUB' });
    }
    this.emitSnapshot();
  }

  public removeGuest(peerId: string) {
    if (this.mode !== 'host') return;
    const conn = this.guestConnections.get(peerId);
    if (conn) {
      if (conn.reliable.readyState === 'open') {
        conn.reliable.send(
          encodeMessage({ kind: 'SHELL_KICK', reason: 'Removed by Host' }),
        );
      }
      conn.reliable.close();
      conn.fast.close();
      conn.pc.close();
      this.guestConnections.delete(peerId);
    }
    this.players = this.players.filter((p) => p.id !== peerId);
    this.broadcastRoster();
    this.emitSnapshot();
  }

  public broadcastGameState<TState>(gameId: GameId, seq: number, state: TState) {
    if (this.mode !== 'host') return;
    this.sendReliable({
      kind: 'GAME_STATE',
      gameId,
      seq,
      state,
    });
  }

  public sendGameAction<TAction>(gameId: GameId, action: TAction, overridePlayerId?: string) {
    const msg: GameActionMessage<TAction> = {
      kind: 'GAME_ACTION',
      gameId,
      playerId: overridePlayerId ?? this.localPlayerId,
      action,
    };

    if (this.mode === 'host' || this.mode === 'local') {
      this.emitGameAction(msg);
      return;
    }

    this.sendReliable(msg);
  }

  public sendGameStream(gameId: GameId, payload: GameStreamPayload, overrideSenderId?: string) {
    const msg: GameStreamMessage = {
      kind: 'GAME_STREAM',
      gameId,
      senderId: overrideSenderId ?? this.localPlayerId,
      payload,
    };

    if (this.mode === 'local') {
      return;
    }

    this.sendFast(msg);
  }

  public sendReliable(msg: WireMessage) {
    const raw = encodeMessage(msg);
    if (this.mode === 'host') {
      for (const conn of this.guestConnections.values()) {
        if (conn.reliable.readyState === 'open') {
          conn.reliable.send(raw);
        }
      }
    } else if (this.mode === 'guest') {
      if (this.hostReliable && this.hostReliable.readyState === 'open') {
        this.hostReliable.send(raw);
      }
    }
  }

  public sendFast(msg: WireMessage) {
    const raw = encodeMessage(msg);
    if (this.mode === 'host') {
      for (const conn of this.guestConnections.values()) {
        const ch = conn.fast.readyState === 'open' ? conn.fast : conn.reliable;
        if (ch.readyState === 'open') {
          ch.send(raw);
        }
      }
    } else if (this.mode === 'guest') {
      const ch =
        this.hostFast && this.hostFast.readyState === 'open'
          ? this.hostFast
          : this.hostReliable;
      if (ch && ch.readyState === 'open') {
        ch.send(raw);
      }
    }
  }

  private relayFastExcept(msg: GameStreamMessage, excludePeerId: string) {
    const raw = encodeMessage(msg);
    for (const [peerId, conn] of this.guestConnections.entries()) {
      if (peerId === excludePeerId) continue;
      const ch = conn.fast.readyState === 'open' ? conn.fast : conn.reliable;
      if (ch.readyState === 'open') {
        ch.send(raw);
      }
    }
  }

  public disconnectAll() {
    this.cancelPendingOffer();
    for (const conn of this.guestConnections.values()) {
      try {
        conn.reliable.close();
        conn.fast.close();
        conn.pc.close();
      } catch {
        // ignore
      }
    }
    this.guestConnections.clear();

    if (this.hostReliable) {
      try {
        this.hostReliable.close();
      } catch {
        // ignore
      }
      this.hostReliable = null;
    }
    if (this.hostFast) {
      try {
        this.hostFast.close();
      } catch {
        // ignore
      }
      this.hostFast = null;
    }
    if (this.hostPc) {
      try {
        this.hostPc.close();
      } catch {
        // ignore
      }
      this.hostPc = null;
    }

    this.mode = 'idle';
    this.players = [];
    this.activeGame = null;
    this.connectionStatus = 'Ready to pair';
    this.emitSnapshot();
  }
}
