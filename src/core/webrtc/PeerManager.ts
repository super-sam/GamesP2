import {
  PLAYER_COLORS,
  decodeMessage,
  encodeMessage,
  type GameActionMessage,
  type GameId,
  type GameStateMessage,
  type GameStreamMessage,
  type PlayerInfo,
  type SessionMode,
  type WireMessage,
} from '../protocol/messages';
import { compressSDPWithStats, decompressSDP, isCgnatIpv4, isPrivateIpv4 } from './sdpCompress';
import {
  MqttRelayLink,
  deriveRelayCredentials,
  extractOfferSecrets,
  type RelayChannelCredentials,
} from './mqttRelay';

export const MAX_PLAYERS = 4;
const MAX_GUESTS = MAX_PLAYERS - 1;
const RELAY_CONTROL_OPEN = '__GP2_RELAY_OPEN__';
const RELAY_CONTROL_ACK = '__GP2_RELAY_ACK__';
const HOST_RELAY_FALLBACK_DELAY_MS = 3500;
const GUEST_RELAY_STANDBY_DELAY_MS = 2000;
const HOST_RELAY_PROBE_INTERVAL_MS = 1200;

export type LocalNetworkPermState = 'granted' | 'prompt' | 'denied' | 'unsupported';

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
  localNetworkPerm?: LocalNetworkPermState;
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
  transport: 'webrtc' | 'relay';
  name: string;
  localIps: string[];
  remoteIps: string[];
  candidatesAdded: number;
  stateLog: string[];
  pollTimer: ReturnType<typeof setInterval> | null;
  relayCreds: RelayChannelCredentials | null;
  relay: MqttRelayLink | null;
  relayTimer: ReturnType<typeof setTimeout> | null;
  relayProbeTimer: ReturnType<typeof setInterval> | null;
  relayFailed: boolean;
}

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${rand}`;
}

/**
 * Safely queries Chrome 142+'s granular 'local-network' permission.
 * Never queries the deprecated 'local-network-access' alias, which can crash older renderers.
 */
async function queryLocalNetworkPermission(): Promise<LocalNetworkPermState> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unsupported';
  }
  try {
    const status = await navigator.permissions.query({
      name: 'local-network' as PermissionName,
    });
    return status.state;
  } catch {
    return 'unsupported';
  }
}

function subnetPrefix24(ip: string): string | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  return `${parts[0]}.${parts[1]}.${parts[2]}`;
}

function buildOfflineFailureHint(diag: HandshakeDiagnostics | null, relayFailed: boolean): string {
  if (!diag) {
    return 'Direct offline P2P failed. Put both playing phones in Airplane Mode + Wi-Fi ON on the same hotspot/router, or enable internet for automatic Encrypted Relay.';
  }

  if (diag.localNetworkPerm === 'denied') {
    return 'Chrome blocked Local Network access for this site. Tap the lock/tune icon in Chrome’s address bar → Permissions → Local network → Allow, then reload.';
  }

  const localLan = diag.localIps.filter(isPrivateIpv4);
  const remoteLan = diag.remoteIps.filter(isPrivateIpv4);
  const hasCgnat =
    diag.localIps.some(isCgnatIpv4) || diag.remoteIps.some(isCgnatIpv4);

  if (localLan.length === 0) {
    return hasCgnat
      ? 'This phone only exposed a cellular IP (100.x.x.x) and no Wi-Fi LAN IP. Turn ON Airplane Mode then turn Wi-Fi back ON so Android routes over the hotspot.'
      : 'No local Wi-Fi IP detected on this phone (0 LAN candidates). Connect to the hotspot/Wi-Fi (Android Chrome cannot host WebRTC on its own offline hotspot) and allow Camera permission.';
  }

  if (remoteLan.length === 0) {
    return 'The other phone did not include a Wi-Fi LAN IP in its QR code. Turn ON Airplane Mode + Wi-Fi ON on that phone and allow Camera permission, then retry.';
  }

  const localSubnets = new Set(localLan.map(subnetPrefix24).filter(Boolean));
  const sharedSubnet = remoteLan.map(subnetPrefix24).find((s) => s && localSubnets.has(s));

  if (!sharedSubnet) {
    return `Phones are on different subnets (${localLan[0]} vs ${remoteLan[0]}). Connect both playing phones to the exact same Wi-Fi/hotspot and turn OFF Mobile Data (Airplane Mode + Wi-Fi ON).`;
  }

  if (diag.requestsSent > 0 && diag.responsesReceived === 0 && diag.requestsReceived === 0) {
    if (hasCgnat) {
      return `Both phones are on ${sharedSubnet}.x but received 0 UDP replies while Mobile Data (100.x) is still active. Turn ON Airplane Mode, then turn Wi-Fi back ON on BOTH playing phones (and tap "Stay connected without internet" if prompted).`;
    }
    const relayNote = relayFailed ? ' (Offline — internet relay unreachable.)' : '';
    return `Both phones sent UDP packets on ${sharedSubnet}.x and received 0/0 replies.${relayNote} Fix checklist: (1) Enable Airplane Mode + Wi-Fi ON on BOTH playing phones so Android uses the offline hotspot, (2) Android Settings → Apps → Chrome → Permissions → Nearby devices → Allow, or (3) this hotspot phone enforces AP Client Isolation between connected devices — try a different phone/router as the hotspot.`;
  }

  return 'Direct P2P handshake timed out. Put both playing phones in Airplane Mode + Wi-Fi ON on the same hotspot, tap Retry with Fresh QR, and scan both codes promptly.';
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
  const localNetworkPerm = prev?.localNetworkPerm ?? (await queryLocalNetworkPermission());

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
    localNetworkPerm,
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

const ICE_GATHER_HARD_TIMEOUT_MS = 2200;
const ICE_GATHER_SETTLE_MS = 850;

/**
 * Builds RTCConfiguration that is 100% offline-safe:
 * - When offline (`!navigator.onLine`), uses `iceServers: []` (zero external traffic).
 * - When online, adds fast Google STUN so direct NAT traversal works alongside local LAN `host`
 *   candidates. If router/hotspot AP isolation blocks direct WebRTC UDP, PeerManager automatically
 *   falls back to an end-to-end encrypted MQTT-over-WSS relay channel.
 */
function createRtcConfig(): RTCConfiguration {
  const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
  if (!isOnline) {
    return { iceServers: [], iceCandidatePoolSize: 0 };
  }
  return {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    iceCandidatePoolSize: 0,
  };
}

/**
 * Waits for ICE gathering on an RTCPeerConnection.
 * Resolves ~850ms after local host candidate arrives (capped at 2.2s) for snappy QR creation.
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
        settleTimer = setTimeout(finish, ICE_GATHER_SETTLE_MS);
      }
    }

    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

/**
 * Star-topology WebRTC DataChannel manager (Host <-> up to 3 Guests)
 * with a reliable ordered channel for state/turns and a fast unreliable channel
 * for low-latency canvas strokes. Automatically falls back to an end-to-end
 * encrypted online relay when online and router/hotspot AP isolation blocks
 * direct LAN UDP, while staying 100% offline-first when offline.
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
  private hostTransport: 'webrtc' | 'relay' = 'webrtc';
  private hostRelayCreds: RelayChannelCredentials | null = null;
  private hostRelay: MqttRelayLink | null = null;
  private hostRelayTimer: ReturnType<typeof setTimeout> | null = null;
  private hostRelayFailed = false;
  private guestConnected = false;
  private guestCleanName = 'Guest';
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

  private stopGuestRelay() {
    if (this.hostRelayTimer) {
      clearTimeout(this.hostRelayTimer);
      this.hostRelayTimer = null;
    }
    if (this.hostRelay) {
      this.hostRelay.close();
      this.hostRelay = null;
    }
  }

  private stopConnPoll(conn: GuestConnection) {
    if (conn.pollTimer) {
      clearInterval(conn.pollTimer);
      conn.pollTimer = null;
    }
  }

  private stopConnRelayTimers(conn: GuestConnection) {
    if (conn.relayTimer) {
      clearTimeout(conn.relayTimer);
      conn.relayTimer = null;
    }
    if (conn.relayProbeTimer) {
      clearInterval(conn.relayProbeTimer);
      conn.relayProbeTimer = null;
    }
  }

  private stopConnRelay(conn: GuestConnection) {
    this.stopConnRelayTimers(conn);
    if (conn.relay) {
      conn.relay.close();
      conn.relay = null;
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
    const pc = new RTCPeerConnection(createRtcConfig());
    const reliable = pc.createDataChannel('reliable', { ordered: true });
    const fast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });

    const conn: GuestConnection = {
      peerId,
      pc,
      reliable,
      fast,
      connected: false,
      transport: 'webrtc',
      name: `Player ${this.players.length + 1}`,
      localIps: [],
      remoteIps: [],
      candidatesAdded: 0,
      stateLog: ['offer'],
      pollTimer: null,
      relayCreds: null,
      relay: null,
      relayTimer: null,
      relayProbeTimer: null,
      relayFailed: false,
    };

    this.pendingOffer = conn;
    this.wireHostSidePeer(conn);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);

    if (!pc.localDescription) {
      throw new Error('Failed to create local WebRTC offer.');
    }

    const offerSecrets = extractOfferSecrets(pc.localDescription.sdp);
    if (offerSecrets) {
      conn.relayCreds = await deriveRelayCredentials(
        offerSecrets.ufrag,
        offerSecrets.pwd,
        offerSecrets.fingerprint,
      );
    }

    const hostName = this.players[0]?.name || 'Host';
    const compressed = compressSDPWithStats(pc.localDescription, hostName);
    const onlineRelayAvailable =
      typeof navigator !== 'undefined' && navigator.onLine && conn.relayCreds !== null;
    conn.localIps = compressed.candidateIps;
    this.connectionStatus = onlineRelayAvailable
      ? 'Offer QR ready (Direct LAN + Encrypted Relay backup)'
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
      hasRelay: compressed.hasRelay || onlineRelayAvailable,
      candidateCount: compressed.candidateCount,
      candidateIps: compressed.candidateIps,
    };
  }

  /**
   * Host scans the Guest's Answer QR to complete the WebRTC P2P handshake.
   * If direct LAN UDP is blocked while online (e.g. router/hotspot AP isolation),
   * automatically activates the end-to-end encrypted relay fallback.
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

    // Schedule automatic encrypted online relay fallback if direct LAN P2P doesn't open quickly
    if (typeof navigator !== 'undefined' && navigator.onLine && conn.relayCreds) {
      this.stopConnRelayTimers(conn);
      conn.relayTimer = setTimeout(() => {
        if (!conn.connected && this.connectingPeerId === conn.peerId) {
          this.activateHostRelayFallback(conn);
        }
      }, HOST_RELAY_FALLBACK_DELAY_MS);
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
      this.stopConnRelay(this.pendingOffer);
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
        this.stopConnRelay(stalled);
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
    this.guestCleanName = cleanName;
    this.guestConnected = false;
    this.hostTransport = 'webrtc';
    this.hostRelayFailed = false;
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

    const offerSecrets = decoded.sdpWithoutCandidates.sdp
      ? extractOfferSecrets(decoded.sdpWithoutCandidates.sdp)
      : null;
    if (offerSecrets) {
      this.hostRelayCreds = await deriveRelayCredentials(
        offerSecrets.ufrag,
        offerSecrets.pwd,
        offerSecrets.fingerprint,
      );
    }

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

    const pc = new RTCPeerConnection(createRtcConfig());
    this.hostPc = pc;

    const markReliableOpen = () => {
      if (this.guestConnected && this.hostTransport === 'relay') return;
      this.stopGuestPoll();
      this.stopGuestRelay();
      this.hostTransport = 'webrtc';
      this.guestConnected = true;
      this.handshakeFailed = false;
      this.handshakeHint = null;
      this.guestStateLog.push('dcOpen');
      this.connectionStatus = 'Connected to Host (Direct P2P)!';
      this.players = this.players.map((p) => (p.isHost ? { ...p, connected: true } : p));
      this.sendReliable({
        kind: 'SHELL_HELLO',
        playerId: this.localPlayerId,
        name: cleanName,
      });
      this.emitSnapshot();
    };

    pc.ondatachannel = (ev) => {
      if (this.hostTransport === 'relay') return;
      const ch = ev.channel;
      if (ch.label === 'reliable') {
        this.hostReliable = ch;
        ch.onmessage = (msgEv) => {
          if (this.hostTransport === 'relay') return;
          if (typeof msgEv.data === 'string') {
            this.handleIncomingMessage(msgEv.data, 'host');
          }
        };
        ch.onclose = () => {
          if (this.hostTransport === 'relay') return;
          this.guestConnected = false;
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
          if (this.hostTransport === 'relay') return;
          if (typeof msgEv.data === 'string') {
            this.handleIncomingMessage(msgEv.data, 'host');
          }
        };
      }
    };

    const refreshGuestDiag = async () => {
      if (this.hostTransport === 'relay') return;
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

    const handleGuestWebRtcFailed = () => {
      if (this.hostTransport === 'relay' || this.guestConnected) return;
      this.stopGuestPoll();
      const canRelay =
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        this.hostRelayCreds !== null &&
        !this.hostRelayFailed;
      if (canRelay) {
        this.activateGuestRelayStandby();
        this.connectionStatus = 'Direct LAN timed out — checking Encrypted Relay...';
        void refreshGuestDiag();
        return;
      }
      void collectDiagnostics(
        pc,
        this.guestLocalIps,
        this.guestRemoteIps,
        this.guestCandidatesAdded,
        this.guestStateLog,
        this.diagnostics,
      ).then((diag) => {
        if (this.hostTransport === 'relay' || this.guestConnected) return;
        this.diagnostics = diag;
        this.handshakeFailed = true;
        this.handshakeHint = buildOfflineFailureHint(diag, this.hostRelayFailed);
        this.connectionStatus = 'Connection failed — tap Scan New Host QR';
        this.emitSnapshot();
      });
    };

    pc.oniceconnectionstatechange = () => {
      if (this.hostTransport === 'relay') return;
      const ice = pc.iceConnectionState;
      this.guestStateLog.push(`ice:${ice}`);
      if (ice === 'connected' || ice === 'completed') {
        this.connectionStatus = 'P2P Connected — opening game channel...';
        void refreshGuestDiag();
      } else if (ice === 'failed') {
        handleGuestWebRtcFailed();
      } else {
        void refreshGuestDiag();
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.hostTransport === 'relay') return;
      const conn = pc.connectionState;
      this.guestStateLog.push(`c:${conn}`);
      if (conn === 'connected') {
        this.connectionStatus = 'P2P Connected (Direct)';
        void refreshGuestDiag();
      } else if (conn === 'failed') {
        handleGuestWebRtcFailed();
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

    // While online, quietly arm the encrypted MQTT relay standby after 2s so if Host's
    // direct LAN UDP is blocked by AP isolation, Host can seamlessly promote to relay.
    if (typeof navigator !== 'undefined' && navigator.onLine && this.hostRelayCreds) {
      this.hostRelayTimer = setTimeout(() => {
        if (!this.guestConnected && this.mode === 'guest') {
          this.activateGuestRelayStandby();
        }
      }, GUEST_RELAY_STANDBY_DELAY_MS);
    }

    this.stopGuestPoll();
    this.guestPollTimer = setInterval(() => {
      if (this.guestConnected || pc.connectionState === 'connected' || pc.connectionState === 'closed') {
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

  private activateGuestRelayStandby() {
    if (this.guestConnected || this.hostRelay || !this.hostRelayCreds || this.mode !== 'guest') {
      return;
    }
    if (this.hostRelayTimer) {
      clearTimeout(this.hostRelayTimer);
      this.hostRelayTimer = null;
    }
    this.guestStateLog.push('relayStandby');

    const relay = new MqttRelayLink(this.hostRelayCreds, 'guest', {
      onReady: () => {
        if (this.hostRelay !== relay || this.mode !== 'guest') return;
        this.guestStateLog.push('relayReady');
        if (this.diagnostics) {
          this.diagnostics = { ...this.diagnostics, stateLog: this.guestStateLog.slice(-8) };
        }
        this.emitSnapshot();
      },
      onMessage: (raw) => {
        if (this.hostRelay !== relay || this.mode !== 'guest') return;
        if (raw === RELAY_CONTROL_OPEN) {
          relay.send(RELAY_CONTROL_ACK);
          if (!this.guestConnected) {
            this.promoteGuestToRelay();
          } else {
            this.sendReliable({
              kind: 'SHELL_HELLO',
              playerId: this.localPlayerId,
              name: this.guestCleanName,
            });
          }
          return;
        }
        if (raw === RELAY_CONTROL_ACK) return;
        if (!this.guestConnected) {
          this.promoteGuestToRelay();
        }
        this.handleIncomingMessage(raw, 'host');
      },
      onError: () => {
        if (this.hostRelay !== relay) return;
        this.hostRelayFailed = true;
        this.guestStateLog.push('relayErr');
        if (this.diagnostics) {
          this.diagnostics = { ...this.diagnostics, stateLog: this.guestStateLog.slice(-8) };
        }
        if (
          !this.guestConnected &&
          this.hostPc &&
          (this.hostPc.iceConnectionState === 'failed' || this.hostPc.connectionState === 'failed')
        ) {
          this.handshakeFailed = true;
          this.handshakeHint = buildOfflineFailureHint(this.diagnostics, true);
          this.connectionStatus = 'Connection failed — tap Scan New Host QR';
        }
        this.emitSnapshot();
      },
      onClose: () => {
        if (this.hostRelay !== relay) return;
        if (this.guestConnected && this.hostTransport === 'relay') {
          this.guestConnected = false;
          this.connectionStatus = 'Disconnected from Host';
          this.players = this.players.map((p) => (p.isHost ? { ...p, connected: false } : p));
          this.emitSnapshot();
        }
      },
    });

    this.hostRelay = relay;
    relay.connect();
  }

  private promoteGuestToRelay() {
    this.stopGuestPoll();
    this.hostTransport = 'relay';
    this.guestConnected = true;
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.guestStateLog.push('relayOpen');
    // Quietly retire the blocked WebRTC connection now that encrypted relay is active
    if (this.hostPc) {
      try {
        this.hostPc.close();
      } catch {
        // ignore
      }
      this.hostPc = null;
      this.hostReliable = null;
      this.hostFast = null;
    }
    this.connectionStatus = 'Connected to Host (Encrypted Relay)!';
    this.players = this.players.map((p) => (p.isHost ? { ...p, connected: true } : p));
    this.sendReliable({
      kind: 'SHELL_HELLO',
      playerId: this.localPlayerId,
      name: this.guestCleanName,
    });
    this.emitSnapshot();
  }

  private markHostPeerConnected(conn: GuestConnection, transport: 'webrtc' | 'relay') {
    if (conn.connected) return;
    this.stopConnPoll(conn);
    conn.transport = transport;
    conn.connected = true;

    if (transport === 'webrtc') {
      this.stopConnRelay(conn);
      conn.stateLog.push('dcOpen');
    } else {
      this.stopConnRelayTimers(conn);
      conn.stateLog.push('relayOpen');
      try {
        conn.pc.close();
      } catch {
        // ignore
      }
    }

    if (this.connectingPeerId === conn.peerId) {
      this.connectingPeerId = null;
    }
    this.handshakeFailed = false;
    this.handshakeHint = null;
    this.registerOrUpdateGuest(conn.peerId, conn.name, true);
    this.connectionStatus =
      transport === 'relay'
        ? `${conn.name} joined (Encrypted Relay)!`
        : `${conn.name} joined!`;
    this.broadcastRoster();
    this.emitSnapshot();
    const player = this.players.find((p) => p.id === conn.peerId);
    if (player) {
      this.events.onPeerConnected?.(player);
    }
  }

  private activateHostRelayFallback(conn: GuestConnection) {
    if (conn.connected || conn.relay || !conn.relayCreds || this.mode !== 'host') {
      return;
    }
    this.stopConnRelayTimers(conn);
    conn.stateLog.push('relayTry');
    if (this.diagnostics) {
      this.diagnostics = { ...this.diagnostics, stateLog: conn.stateLog.slice(-8) };
    }
    this.connectionStatus = `Direct LAN blocked — switching ${conn.name} to Encrypted Relay...`;
    this.emitSnapshot();

    const relay = new MqttRelayLink(conn.relayCreds, 'host', {
      onReady: () => {
        if (conn.relay !== relay || conn.connected) return;
        conn.stateLog.push('relaySub');
        if (this.diagnostics) {
          this.diagnostics = { ...this.diagnostics, stateLog: conn.stateLog.slice(-8) };
        }
        relay.send(RELAY_CONTROL_OPEN);
        let probes = 0;
        conn.relayProbeTimer = setInterval(() => {
          if (conn.connected || conn.relay !== relay || probes >= 12) {
            if (conn.relayProbeTimer) {
              clearInterval(conn.relayProbeTimer);
              conn.relayProbeTimer = null;
            }
            if (!conn.connected && conn.relay === relay && this.connectingPeerId === conn.peerId) {
              conn.relayFailed = true;
              this.handshakeFailed = true;
              this.handshakeHint =
                'Encrypted online relay timed out waiting for Guest. Ensure both phones are online and keep the Guest Answer QR open.';
              this.connectionStatus = `Could not reach ${conn.name}`;
              this.emitSnapshot();
            }
            return;
          }
          probes += 1;
          relay.send(RELAY_CONTROL_OPEN);
        }, HOST_RELAY_PROBE_INTERVAL_MS);
        this.emitSnapshot();
      },
      onMessage: (raw) => {
        if (conn.relay !== relay) return;
        if (raw === RELAY_CONTROL_OPEN) return;
        if (raw === RELAY_CONTROL_ACK) {
          this.markHostPeerConnected(conn, 'relay');
          return;
        }
        if (!conn.connected) {
          this.markHostPeerConnected(conn, 'relay');
        }
        this.handleIncomingMessage(raw, conn.peerId);
      },
      onError: () => {
        if (conn.relay !== relay) return;
        conn.relayFailed = true;
        conn.stateLog.push('relayErr');
        if (this.diagnostics) {
          this.diagnostics = { ...this.diagnostics, stateLog: conn.stateLog.slice(-8) };
        }
        this.stopConnRelayTimers(conn);
        if (!conn.connected && this.connectingPeerId === conn.peerId) {
          if (conn.pc.iceConnectionState === 'failed' || conn.pc.connectionState === 'failed') {
            this.handshakeFailed = true;
            this.handshakeHint = buildOfflineFailureHint(this.diagnostics, true);
            this.connectionStatus = `Could not connect to ${conn.name}`;
          } else {
            this.connectionStatus = `Offline — continuing direct LAN handshake with ${conn.name}...`;
          }
        }
        this.emitSnapshot();
      },
      onClose: () => {
        if (conn.relay !== relay) return;
        if (conn.connected && conn.transport === 'relay') {
          conn.connected = false;
          this.players = this.players.map((p) =>
            p.id === conn.peerId ? { ...p, connected: false } : p,
          );
          this.connectionStatus = `${conn.name} disconnected`;
          this.broadcastRoster();
          this.emitSnapshot();
        }
      },
    });

    conn.relay = relay;
    relay.connect();
  }

  private wireHostSidePeer(conn: GuestConnection) {
    const onReliableOpen = () => {
      if (conn.transport === 'relay') return;
      this.markHostPeerConnected(conn, 'webrtc');
    };

    if (conn.reliable.readyState === 'open') {
      onReliableOpen();
    } else {
      conn.reliable.onopen = onReliableOpen;
    }

    conn.reliable.onmessage = (ev) => {
      if (conn.transport === 'relay') return;
      if (typeof ev.data === 'string') {
        this.handleIncomingMessage(ev.data, conn.peerId);
      }
    };

    conn.fast.onmessage = (ev) => {
      if (conn.transport === 'relay') return;
      if (typeof ev.data === 'string') {
        this.handleIncomingMessage(ev.data, conn.peerId);
      }
    };

    const refreshHostDiag = async () => {
      if (conn.transport === 'relay') return;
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
      if (conn.transport === 'relay') return;
      this.stopConnPoll(conn);
      if (!conn.connected) {
        if (this.connectingPeerId === conn.peerId) {
          const canRelay =
            typeof navigator !== 'undefined' &&
            navigator.onLine &&
            conn.relayCreds !== null &&
            !conn.relayFailed;
          if (canRelay) {
            this.activateHostRelayFallback(conn);
            void refreshHostDiag();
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
            if (conn.connected || conn.transport === 'relay' || this.connectingPeerId !== conn.peerId) {
              return;
            }
            this.diagnostics = diag;
            this.handshakeFailed = true;
            this.handshakeHint = buildOfflineFailureHint(diag, conn.relayFailed);
            this.connectionStatus = `Could not connect to ${conn.name}`;
            this.emitSnapshot();
          });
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
      if (conn.transport === 'relay') return;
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
      if (conn.transport === 'relay') return;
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

  private sendRawToGuest(conn: GuestConnection, raw: string, preferFast: boolean) {
    if (conn.transport === 'relay') {
      conn.relay?.send(raw);
      return;
    }
    const ch = preferFast && conn.fast.readyState === 'open' ? conn.fast : conn.reliable;
    if (ch.readyState === 'open') {
      ch.send(raw);
    }
  }

  public removeGuest(peerId: string) {
    if (this.mode !== 'host') return;
    const conn = this.guestConnections.get(peerId);
    if (conn) {
      this.sendRawToGuest(
        conn,
        encodeMessage({ kind: 'SHELL_KICK', reason: 'Removed by Host' }),
        false,
      );
      this.stopConnPoll(conn);
      this.stopConnRelay(conn);
      try {
        conn.reliable.close();
        conn.fast.close();
        conn.pc.close();
      } catch {
        // ignore
      }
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

  public sendGameStream<TPayload = unknown>(
    gameId: GameId,
    payload: TPayload,
    overrideSenderId?: string,
  ) {
    const msg: GameStreamMessage<TPayload> = {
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
        this.sendRawToGuest(conn, raw, false);
      }
    } else if (this.mode === 'guest') {
      if (this.hostTransport === 'relay') {
        this.hostRelay?.send(raw);
      } else if (this.hostReliable && this.hostReliable.readyState === 'open') {
        this.hostReliable.send(raw);
      }
    }
  }

  public sendFast(msg: WireMessage) {
    const raw = encodeMessage(msg);
    if (this.mode === 'host') {
      for (const conn of this.guestConnections.values()) {
        this.sendRawToGuest(conn, raw, true);
      }
    } else if (this.mode === 'guest') {
      if (this.hostTransport === 'relay') {
        this.hostRelay?.send(raw);
        return;
      }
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
      this.sendRawToGuest(conn, raw, true);
    }
  }

  public disconnectAll() {
    this.stopGuestPoll();
    this.stopGuestRelay();
    this.cancelPendingOffer();
    for (const conn of this.guestConnections.values()) {
      this.stopConnPoll(conn);
      this.stopConnRelay(conn);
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
    this.hostTransport = 'webrtc';
    this.hostRelayCreds = null;
    this.hostRelayFailed = false;
    this.guestConnected = false;
    this.guestDeferredHostCandidates = [];
    this.guestLocalIps = [];
    this.guestRemoteIps = [];
    this.guestCandidatesAdded = 0;
    this.guestStateLog = [];
    this.connectionStatus = 'Ready to pair';
    this.emitSnapshot();
  }
}
