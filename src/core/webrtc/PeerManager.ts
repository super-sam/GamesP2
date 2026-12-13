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
import { compressSDPWithStats, decompressSDP } from './sdpCompress';

export const MAX_PLAYERS = 4;
const MAX_GUESTS = MAX_PLAYERS - 1;

export interface HandshakeDiagnostics {
  localIps: string[];
  remoteIps: string[];
  iceState: string;
  connState: string;
  dtlsState: string;
  candidatesAdded: number;
  pairsTried: number;
  requestsSent: number;
  responsesReceived: number;
  requestsReceived: number;
  stateLog: string[];
}

export interface PeerSnapshot {
  mode: SessionMode;
  roomName: string;
  localPlayerId: string;
  players: PlayerInfo[];
  activeGame: GameId | null;
  matchId: string;
  pendingPeerId: string | null;
  connectionStatus: string;
  handshakeFailed: boolean;
  handshakeHint: string | null;
  diagnostics: HandshakeDiagnostics | null;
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
  localIps: string[];
  remoteIps: string[];
  candidatesAdded: number;
  stateLog: string[];
  pollTimer: ReturnType<typeof setInterval> | null;
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${rand}`;
}

async function collectDiagnostics(
  pc: RTCPeerConnection,
  localIps: string[],
  remoteIps: string[],
  candidatesAdded: number,
  stateLog: string[],
  prev: HandshakeDiagnostics | null,
): Promise<HandshakeDiagnostics> {
  let pairsTried = 0;
  let requestsSent = 0;
  let responsesReceived = 0;
  let requestsReceived = 0;

  try {
    const stats = await pc.getStats();
    stats.forEach((report) => {
      if (report.type === 'candidate-pair') {
        const pair = report as {
          requestsSent?: number;
          responsesReceived?: number;
          requestsReceived?: number;
        };
        pairsTried += 1;
        requestsSent += pair.requestsSent ?? 0;
        responsesReceived += pair.responsesReceived ?? 0;
        requestsReceived += pair.requestsReceived ?? 0;
      }
    });
  } catch {
    // ignore stats errors on closed connections
  }

  const dtlsState = pc.sctp?.transport?.state ?? 'none';

  return {
    localIps,
    remoteIps,
    iceState: pc.iceConnectionState,
    connState: pc.connectionState,
    dtlsState,
    candidatesAdded,
    // Keep peak counters so Chrome pruning failed pairs never hides packets that were sent!
    pairsTried: Math.max(pairsTried, prev?.pairsTried ?? 0),
    requestsSent: Math.max(requestsSent, prev?.requestsSent ?? 0),
    responsesReceived: Math.max(responsesReceived, prev?.responsesReceived ?? 0),
    requestsReceived: Math.max(requestsReceived, prev?.requestsReceived ?? 0),
    stateLog: stateLog.slice(-8),
  };
}

/**
 * Briefly requests and immediately releases camera access so Chrome/Safari unlock
 * real local IPv4 LAN addresses (192.168.x.x / 10.x.x.x) instead of obfuscated
 * `.local` mDNS hostnames that often fail across Android <-> iOS on Wi-Fi routers.
 * Never leaks the camera stream even if permission resolves after timeout.
 */
async function warmUpLocalIpPermission(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return;
  }
  try {
    const mediaPromise = navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then((stream) => {
        stream.getTracks().forEach((track) => track.stop());
      })
      .catch(() => {
        // Camera unavailable or denied
      });

    await Promise.race([
      mediaPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 6000)),
    ]);
  } catch {
    // ignore
  }
}

const ICE_GATHER_HARD_TIMEOUT_MS = 3800;
const ICE_GATHER_SETTLE_ONLINE_MS = 2200;
const ICE_GATHER_SETTLE_OFFLINE_MS = 850;
const ICE_GATHER_SETTLE_AFTER_RELAY_MS = 350;

// Metered Open Relay public static-auth TURN (https://www.metered.ca/tools/openrelay/)
// Used ONLY as a lowest-priority fallback when online AND direct LAN is blocked by AP isolation.
const OPEN_RELAY_HOST = 'staticauth.openrelay.metered.ca';
const OPEN_RELAY_SECRET = 'openrelayprojectsecret';

async function buildOpenRelayTurnServers(): Promise<RTCIceServer[]> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return [];
  }
  try {
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const username = `${expiry}:gamesp2`;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(OPEN_RELAY_SECRET),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(username));
    const bytes = new Uint8Array(sig);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const credential = btoa(binary);

    return [
      {
        urls: [
          `turn:${OPEN_RELAY_HOST}:80`,
          `turn:${OPEN_RELAY_HOST}:443`,
          `turn:${OPEN_RELAY_HOST}:443?transport=tcp`,
          `turns:${OPEN_RELAY_HOST}:443?transport=tcp`,
        ],
        username,
        credential,
      },
    ];
  } catch {
    return [];
  }
}

/**
 * Builds RTCConfiguration that is 100% offline-safe AND AP-isolation resilient:
 * - When offline (`!navigator.onLine`), uses `iceServers: []` (zero external traffic).
 * - When online, adds STUN + Open Relay TURN (ports 80/443 UDP & TCP/TLS) ONLY as
 *   lowest-priority backup candidates behind direct LAN `host` candidates.
 */
async function createRtcConfig(): Promise<RTCConfiguration> {
  const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
  if (!isOnline) {
    return { iceServers: [], iceCandidatePoolSize: 0 };
  }
  const turnServers = await buildOpenRelayTurnServers();
  return {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.relay.metered.ca:80' },
      ...turnServers,
    ],
    iceCandidatePoolSize: 0,
  };
}

/**
 * Waits for ICE gathering on an RTCPeerConnection.
 * - Offline: settles ~850ms after local host candidate arrives.
 * - Online: allows up to ~2.2s after host candidate (or finishes 350ms after a TURN
 *   relay candidate arrives), capped at 3.8s so offline hotspots never stall.
 */
function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
  const hostSettleMs = isOnline ? ICE_GATHER_SETTLE_ONLINE_MS : ICE_GATHER_SETTLE_OFFLINE_MS;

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
      const line = ev.candidate.candidate;
      if (line.includes('typ relay')) {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(finish, ICE_GATHER_SETTLE_AFTER_RELAY_MS);
      } else if (line.includes('typ host') && !settleTimer) {
        settleTimer = setTimeout(finish, hostSettleMs);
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
  private handshakeFailed = false;
  private handshakeHint: string | null = null;
  private diagnostics: HandshakeDiagnostics | null = null;

  // Host state
  private guestConnections = new Map<string, GuestConnection>();
  private pendingOffer: GuestConnection | null = null;
  private connectingPeerId: string | null = null;

  // Guest state
  private hostPc: RTCPeerConnection | null = null;
  private hostReliable: RTCDataChannel | null = null;
  private hostFast: RTCDataChannel | null = null;
  private guestDeferredHostCandidates: string[] = [];
  private guestLocalIps: string[] = [];
  private guestRemoteIps: string[] = [];
  private guestCandidatesAdded = 0;
  private guestStateLog: string[] = [];
  private guestPollTimer: ReturnType<typeof setInterval> | null = null;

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
      handshakeFailed: this.handshakeFailed,
      handshakeHint: this.handshakeHint,
      diagnostics: this.diagnostics,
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

  private stopGuestPoll() {
    if (this.guestPollTimer) {
      clearInterval(this.guestPollTimer);
      this.guestPollTimer = null;
    }
  }

  private stopConnPoll(conn: GuestConnection) {
    if (conn.pollTimer) {
      clearInterval(conn.pollTimer);
      conn.pollTimer = null;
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
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;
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
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;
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
  public async createOfferForGuest(): Promise<{
    pendingPeerId: string;
    offerCode: string;
    hasLanIpv4: boolean;
    hasMdnsOnly: boolean;
    hasRelay: boolean;
    candidateCount: number;
    candidateIps: string[];
  }> {
    if (this.mode !== 'host') {
      throw new Error('Start hosting before generating a guest QR offer.');
    }
    const connectedGuests = this.players.filter((p) => !p.isHost && p.connected).length;
    if (connectedGuests >= MAX_GUESTS) {
      throw new Error(`Room is full (max ${MAX_PLAYERS} players).`);
    }

    this.cancelPendingOffer();
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;

    // Warm up camera permission so mobile browsers expose real 192.168.x.x LAN IPs
    await warmUpLocalIpPermission();

    const peerId = makeId('guest');
    const pc = new RTCPeerConnection(await createRtcConfig());
    const reliable = pc.createDataChannel('reliable', { ordered: true });
    const fast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });

    const conn: GuestConnection = {
      peerId,
      pc,
      reliable,
      fast,
      connected: false,
      name: `Player ${this.players.length + 1}`,
      localIps: [],
      remoteIps: [],
      candidatesAdded: 0,
      stateLog: ['offer'],
      pollTimer: null,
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
    const compressed = compressSDPWithStats(pc.localDescription, hostName);
    conn.localIps = compressed.candidateIps;
    this.connectionStatus = compressed.hasRelay
      ? 'Offer QR ready (LAN + Relay fallback)'
      : compressed.hasLanIpv4
        ? `Offer QR ready (${compressed.candidateIps[0]})`
        : compressed.candidateCount === 0
          ? 'No local IP found (0 candidates)'
          : 'Offer QR ready — let guest scan it';
    this.emitSnapshot();

    return {
      pendingPeerId: peerId,
      offerCode: compressed.code,
      hasLanIpv4: compressed.hasLanIpv4,
      hasMdnsOnly: compressed.hasMdnsOnly,
      hasRelay: compressed.hasRelay,
      candidateCount: compressed.candidateCount,
      candidateIps: compressed.candidateIps,
    };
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
    conn.remoteIps = decoded.candidateIps;
    conn.stateLog.push('setRemote');
    this.guestConnections.set(conn.peerId, conn);
    this.pendingOffer = null;
    this.connectingPeerId = conn.peerId;
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;

    // Apply candidate-free Answer SDP first, then add each candidate explicitly via
    // addIceCandidate so any single browser-rejected candidate cannot spoil the rest.
    await conn.pc.setRemoteDescription(decoded.sdpWithoutCandidates);
    for (const candLine of decoded.candidateLines) {
      try {
        await conn.pc.addIceCandidate({
          candidate: candLine,
          sdpMid: decoded.mid,
          sdpMLineIndex: 0,
        });
        conn.candidatesAdded += 1;
      } catch {
        conn.stateLog.push('candErr');
      }
    }

    // Poll getStats every 500ms while connecting so peak Sent/Recv and DTLS states are captured
    this.stopConnPoll(conn);
    conn.pollTimer = setInterval(() => {
      if (conn.connected || conn.pc.connectionState === 'closed') {
        this.stopConnPoll(conn);
        return;
      }
      void collectDiagnostics(
        conn.pc,
        conn.localIps,
        conn.remoteIps,
        conn.candidatesAdded,
        conn.stateLog,
        this.diagnostics,
      ).then((diag) => {
        if (this.connectingPeerId === conn.peerId) {
          this.diagnostics = diag;
          this.emitSnapshot();
        }
      });
    }, 500);

    this.diagnostics = await collectDiagnostics(
      conn.pc,
      conn.localIps,
      conn.remoteIps,
      conn.candidatesAdded,
      conn.stateLog,
      null,
    );
    this.connectionStatus = `Connecting to ${conn.name} (ICE: ${conn.pc.iceConnectionState})...`;
    this.emitSnapshot();

    return { guestName: conn.name, peerId: conn.peerId };
  }

  public cancelPendingOffer() {
    if (this.pendingOffer) {
      this.stopConnPoll(this.pendingOffer);
      try {
        this.pendingOffer.reliable.close();
        this.pendingOffer.fast.close();
        this.pendingOffer.pc.close();
      } catch {
        // ignore close errors
      }
      this.pendingOffer = null;
    }
    if (this.connectingPeerId) {
      const stalled = this.guestConnections.get(this.connectingPeerId);
      if (stalled && !stalled.connected) {
        this.stopConnPoll(stalled);
        try {
          stalled.reliable.close();
          stalled.fast.close();
          stalled.pc.close();
        } catch {
          // ignore
        }
        this.guestConnections.delete(this.connectingPeerId);
      }
      this.connectingPeerId = null;
    }
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;
    this.emitSnapshot();
  }

  /**
   * Guest adds/re-adds Host candidates to initiate outbound UDP hole-punching
   * (especially helpful on iOS Safari and strict NAT/Wi-Fi firewalls).
   */
  public async pingHostCandidates(): Promise<void> {
    if (this.mode !== 'guest' || !this.hostPc) return;
    const pc = this.hostPc;
    this.guestStateLog.push('pingHost');
    this.connectionStatus = 'Pinging Host candidates...';
    this.emitSnapshot();

    let added = 0;
    for (const candLine of this.guestDeferredHostCandidates) {
      try {
        await pc.addIceCandidate({
          candidate: candLine,
          sdpMid: '0',
          sdpMLineIndex: 0,
        });
        added += 1;
      } catch {
        this.guestStateLog.push('candErr');
      }
    }
    this.guestCandidatesAdded = Math.max(this.guestCandidatesAdded, added);
    this.diagnostics = await collectDiagnostics(
      pc,
      this.guestLocalIps,
      this.guestRemoteIps,
      this.guestCandidatesAdded,
      this.guestStateLog,
      this.diagnostics,
    );
    this.emitSnapshot();
  }

  /**
   * Guest scans the Host's Offer QR and generates a compressed Answer QR for the Host to scan back.
   */
  public async acceptHostOffer(
    offerCode: string,
    guestName: string,
  ): Promise<{
    answerCode: string;
    hostName: string;
    hasLanIpv4: boolean;
    candidateIps: string[];
  }> {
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
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;
    this.guestDeferredHostCandidates = decoded.candidateLines;
    this.guestRemoteIps = decoded.candidateIps;
    this.guestLocalIps = [];
    this.guestCandidatesAdded = 0;
    this.guestStateLog = ['offerIn'];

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

    const pc = new RTCPeerConnection(await createRtcConfig());
    this.hostPc = pc;

    const markReliableOpen = () => {
      this.stopGuestPoll();
      this.handshakeFailed = false;
      this.handshakeHint = null;
      this.guestStateLog.push('dcOpen');
      this.connectionStatus = 'Connected to Host!';
      this.players = this.players.map((p) => (p.isHost ? { ...p, connected: true } : p));
      this.sendReliable({
        kind: 'SHELL_HELLO',
        playerId: this.localPlayerId,
        name: cleanName,
      });
      this.emitSnapshot();
    };

    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      if (ch.label === 'reliable') {
        this.hostReliable = ch;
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
        if (ch.readyState === 'open') {
          markReliableOpen();
        } else {
          ch.onopen = markReliableOpen;
        }
      } else if (ch.label === 'fast') {
        this.hostFast = ch;
        ch.onmessage = (msgEv) => {
          if (typeof msgEv.data === 'string') {
            this.handleIncomingMessage(msgEv.data, 'host');
          }
        };
      }
    };

    const refreshGuestDiag = async () => {
      this.diagnostics = await collectDiagnostics(
        pc,
        this.guestLocalIps,
        this.guestRemoteIps,
        this.guestCandidatesAdded,
        this.guestStateLog,
        this.diagnostics,
      );
      this.emitSnapshot();
    };

    pc.oniceconnectionstatechange = () => {
      const ice = pc.iceConnectionState;
      this.guestStateLog.push(`ice:${ice}`);
      if (ice === 'connected' || ice === 'completed') {
        this.connectionStatus = 'P2P Connected — opening game channel...';
        void refreshGuestDiag();
      } else if (ice === 'failed') {
        this.stopGuestPoll();
        this.handshakeFailed = true;
        this.handshakeHint =
          'Could not reach Host over this network. Check the Diagnostics below to see DTLS/ICE state and packet counts.';
        this.connectionStatus = 'Connection failed — tap Scan New Host QR';
        void refreshGuestDiag();
      } else {
        void refreshGuestDiag();
      }
    };

    pc.onconnectionstatechange = () => {
      const conn = pc.connectionState;
      this.guestStateLog.push(`c:${conn}`);
      if (conn === 'connected') {
        this.connectionStatus = 'P2P Connected (Direct)';
        void refreshGuestDiag();
      } else if (conn === 'failed') {
        this.stopGuestPoll();
        this.handshakeFailed = true;
        this.handshakeHint =
          'Direct P2P handshake failed. Check Diagnostics below for DTLS/ICE state and packet counts.';
        this.connectionStatus = 'Connection failed — tap Scan New Host QR';
        void refreshGuestDiag();
      } else if (conn === 'disconnected') {
        this.connectionStatus = 'Connection interrupted — waiting to recover...';
        void refreshGuestDiag();
      }
    };

    // Set candidate-free Offer first, generate Answer + gather Guest candidates, then
    // add Host candidates explicitly so iOS Safari opens outbound UDP pinholes too!
    await pc.setRemoteDescription(decoded.sdpWithoutCandidates);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Failed to generate WebRTC Answer.');
    }

    const compressed = compressSDPWithStats(pc.localDescription, cleanName);
    this.guestLocalIps = compressed.candidateIps;

    // Add Host's candidates explicitly now that Guest's Answer is ready.
    // Because we keep `a=ice-options:trickle` and omit `a=end-of-candidates`,
    // Guest initiates outbound UDP hole-punching (critical for iOS Safari) while
    // staying open longer for Host's return scan.
    for (const candLine of this.guestDeferredHostCandidates) {
      try {
        await pc.addIceCandidate({
          candidate: candLine,
          sdpMid: decoded.mid,
          sdpMLineIndex: 0,
        });
        this.guestCandidatesAdded += 1;
      } catch {
        this.guestStateLog.push('candErr');
      }
    }

    this.stopGuestPoll();
    this.guestPollTimer = setInterval(() => {
      if (pc.connectionState === 'connected' || pc.connectionState === 'closed') {
        this.stopGuestPoll();
        return;
      }
      void refreshGuestDiag();
    }, 500);

    this.diagnostics = await collectDiagnostics(
      pc,
      this.guestLocalIps,
      this.guestRemoteIps,
      this.guestCandidatesAdded,
      this.guestStateLog,
      null,
    );
    this.connectionStatus = 'Show this Answer QR to the Host';
    this.emitSnapshot();

    return {
      answerCode: compressed.code,
      hostName: decoded.name || 'Host',
      hasLanIpv4: compressed.hasLanIpv4,
      candidateIps: compressed.candidateIps,
    };
  }

  private wireHostSidePeer(conn: GuestConnection) {
    const onReliableOpen = () => {
      if (conn.connected) return;
      this.stopConnPoll(conn);
      conn.connected = true;
      conn.stateLog.push('dcOpen');
      if (this.connectingPeerId === conn.peerId) {
        this.connectingPeerId = null;
      }
      this.handshakeFailed = false;
      this.handshakeHint = null;
      this.registerOrUpdateGuest(conn.peerId, conn.name, true);
      this.connectionStatus = `${conn.name} joined!`;
      this.broadcastRoster();
      this.emitSnapshot();
      const player = this.players.find((p) => p.id === conn.peerId);
      if (player) {
        this.events.onPeerConnected?.(player);
      }
    };

    if (conn.reliable.readyState === 'open') {
      onReliableOpen();
    } else {
      conn.reliable.onopen = onReliableOpen;
    }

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

    const refreshHostDiag = async () => {
      this.diagnostics = await collectDiagnostics(
        conn.pc,
        conn.localIps,
        conn.remoteIps,
        conn.candidatesAdded,
        conn.stateLog,
        this.diagnostics,
      );
      this.emitSnapshot();
    };

    const handleTerminalFailure = () => {
      this.stopConnPoll(conn);
      if (!conn.connected) {
        if (this.connectingPeerId === conn.peerId) {
          this.handshakeFailed = true;
          this.handshakeHint =
            'Direct P2P connection failed. Check Diagnostics below — if Sent > 0 and Recv = 0/0 on the same 192.168.1.x subnet, your Wi-Fi router has AP/Client Isolation enabled.';
          this.connectionStatus = `Could not connect to ${conn.name}`;
          void refreshHostDiag();
        }
        return;
      }
      conn.connected = false;
      this.players = this.players.map((p) =>
        p.id === conn.peerId ? { ...p, connected: false } : p,
      );
      this.connectionStatus = `${conn.name} disconnected`;
      this.broadcastRoster();
      this.emitSnapshot();
    };

    conn.reliable.onclose = handleTerminalFailure;
    conn.pc.oniceconnectionstatechange = () => {
      const ice = conn.pc.iceConnectionState;
      conn.stateLog.push(`ice:${ice}`);
      if (!conn.connected && this.connectingPeerId === conn.peerId) {
        if (ice === 'checking') {
          this.connectionStatus = `Connecting to ${conn.name} (ICE checking...)`;
          void refreshHostDiag();
        } else if (ice === 'connected' || ice === 'completed') {
          this.connectionStatus = `ICE connected — opening game channels with ${conn.name}...`;
          void refreshHostDiag();
        } else if (ice === 'failed') {
          handleTerminalFailure();
        } else {
          void refreshHostDiag();
        }
      } else if (conn.connected && ice === 'failed') {
        handleTerminalFailure();
      }
    };
    conn.pc.onconnectionstatechange = () => {
      const cState = conn.pc.connectionState;
      conn.stateLog.push(`c:${cState}`);
      // Only treat terminal 'failed' as fatal during handshake; 'disconnected' can be transient!
      if (cState === 'failed') {
        handleTerminalFailure();
      } else if (conn.connected && cState === 'disconnected') {
        handleTerminalFailure();
      } else if (!conn.connected && this.connectingPeerId === conn.peerId) {
        void refreshHostDiag();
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
    this.stopGuestPoll();
    this.cancelPendingOffer();
    for (const conn of this.guestConnections.values()) {
      this.stopConnPoll(conn);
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
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.diagnostics = null;
    this.guestDeferredHostCandidates = [];
    this.guestLocalIps = [];
    this.guestRemoteIps = [];
    this.guestCandidatesAdded = 0;
    this.guestStateLog = [];
    this.connectionStatus = 'Ready to pair';
    this.emitSnapshot();
  }
}
