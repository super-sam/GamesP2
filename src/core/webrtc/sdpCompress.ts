import LZString from 'lz-string';

export const OFFER_PREFIX = 'GP2O:';
export const ANSWER_PREFIX = 'GP2A:';

export type SignalKind = 'offer' | 'answer';

interface CompactCandidate {
  /** Foundation */
  f: string;
  /** Priority */
  p: number;
  /** IP or mDNS host */
  i: string;
  /** Port */
  o: number;
  /** Type: h=host, s=srflx, r=relay, x=prflx */
  t: string;
  /** Protocol: u=udp, t=tcp */
  r: string;
}

interface CompactSignalPayload {
  /** Version */
  v: 1;
  /** Type: 'o' offer | 'a' answer */
  k: 'o' | 'a';
  /** Display name of sender */
  n: string;
  /** ICE ufrag */
  u: string;
  /** ICE pwd */
  p: string;
  /** SHA-256 fingerprint without colons */
  f: string;
  /** DTLS setup: 'x' actpass | 'a' active | 'p' passive */
  s: 'x' | 'a' | 'p';
  /** Media ID */
  m: string;
  /** SCTP port */
  sp: number;
  /** Max message size (optional) */
  ms?: number;
  /** Kept ICE candidates (local LAN host first, plus optional srflx backup) */
  c: CompactCandidate[];
}

export interface DecodedSignal {
  kind: SignalKind;
  name: string;
  mid: string;
  sdp: RTCSessionDescriptionInit;
  sdpWithoutCandidates: RTCSessionDescriptionInit;
  candidateLines: string[];
  candidateIps: string[];
  candidateCount: number;
  hasLanIpv4: boolean;
  hasMdnsOnly: boolean;
  hasRelay: boolean;
}

const SETUP_TO_CHAR: Record<string, 'x' | 'a' | 'p'> = {
  actpass: 'x',
  active: 'a',
  passive: 'p',
};

const CHAR_TO_SETUP: Record<'x' | 'a' | 'p', string> = {
  x: 'actpass',
  a: 'active',
  p: 'passive',
};

const CAND_TYPE_TO_CHAR: Record<string, string> = {
  host: 'h',
  srflx: 's',
  relay: 'r',
  prflx: 'x',
};

const CHAR_TO_CAND_TYPE: Record<string, string> = {
  h: 'host',
  s: 'srflx',
  r: 'relay',
  x: 'prflx',
};

function isPrivateIpv4(ip: string): boolean {
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

function isIpv4(ip: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(ip);
}

/**
 * Extract only the application (DataChannel) section lines from raw SDP,
 * discarding any audio/video sections and non-essential attributes.
 */
function extractApplicationSection(rawSdp: string): {
  sessionLines: string[];
  appLines: string[];
} {
  const lines = rawSdp
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const sessionLines: string[] = [];
  const appLines: string[] = [];
  let section: 'session' | 'application' | 'ignored' = 'session';

  for (const line of lines) {
    if (line.startsWith('m=')) {
      if (line.startsWith('m=application ')) {
        section = 'application';
        appLines.push(line);
      } else {
        section = 'ignored';
      }
      continue;
    }

    if (section === 'session') {
      sessionLines.push(line);
    } else if (section === 'application') {
      appLines.push(line);
    }
  }

  return { sessionLines, appLines };
}

function parseCandidateLine(line: string): CompactCandidate | null {
  const body = line.replace(/^a=candidate:/, '').trim();
  const parts = body.split(/\s+/);
  if (parts.length < 8) return null;

  const foundation = parts[0];
  const component = parts[1];
  const proto = parts[2].toLowerCase();
  const priority = Number(parts[3]);
  const ip = parts[4];
  const port = Number(parts[5]);
  const typIdx = parts.indexOf('typ');
  const typ = typIdx >= 0 && parts[typIdx + 1] ? parts[typIdx + 1].toLowerCase() : 'host';

  if (component !== '1' || Number.isNaN(priority) || Number.isNaN(port) || port <= 0) {
    return null;
  }

  return {
    f: foundation,
    p: priority,
    i: ip,
    o: port,
    t: CAND_TYPE_TO_CHAR[typ] ?? 'h',
    r: proto === 'tcp' ? 't' : 'u',
  };
}

function scoreCandidate(c: CompactCandidate): number {
  if (c.t === 'h' && c.r === 'u') {
    if (isPrivateIpv4(c.i)) return 100;
    if (isIpv4(c.i)) return 85;
    if (c.i.endsWith('.local')) return 55;
    // IPv6 host
    return 70;
  }
  if (c.t === 's' && c.r === 'u') return 45;
  if (c.t === 'h') return 35;
  return 10;
}

function filterCandidates(candidates: CompactCandidate[]): CompactCandidate[] {
  const seen = new Set<string>();
  const unique: CompactCandidate[] = [];
  for (const cand of candidates) {
    const key = `${cand.t}:${cand.r}:${cand.i}:${cand.o}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(cand);
    }
  }

  // 1. Always prioritize local UDP host candidates (100% offline LAN / open Wi-Fi)
  const udpHost = unique
    .filter((c) => c.t === 'h' && c.r === 'u')
    .sort((a, b) => scoreCandidate(b) - scoreCandidate(a))
    .slice(0, 3);

  // 2. Keep 1 srflx candidate for direct NAT traversal
  const udpSrflx = unique
    .filter((c) => c.t === 's' && c.r === 'u')
    .sort((a, b) => b.p - a.p)
    .slice(0, 1);

  // 3. Keep up to 2 TURN relay candidates (lowest priority — only used if LAN & NAT are blocked by AP isolation!)
  const relay = unique
    .filter((c) => c.t === 'r')
    .sort((a, b) => b.p - a.p)
    .slice(0, 2);

  if (udpHost.length > 0 || udpSrflx.length > 0 || relay.length > 0) {
    return [...udpHost, ...udpSrflx, ...relay];
  }

  const anyHost = unique.filter((c) => c.t === 'h').slice(0, 4);
  if (anyHost.length > 0) {
    return anyHost;
  }

  return unique.slice(0, 4);
}

function formatFingerprint(compactHex: string): string {
  const clean = compactHex.toUpperCase().replace(/[^0-9A-F]/g, '');
  const pairs: string[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    pairs.push(clean.slice(i, i + 2));
  }
  return pairs.join(':');
}

export interface CompressSDPResult {
  code: string;
  candidateCount: number;
  hasLanIpv4: boolean;
  hasMdnsOnly: boolean;
  hasRelay: boolean;
  candidateIps: string[];
}

/**
 * Strip unused audio/video SDP lines, retain prioritized local host ICE candidates
 * (plus optional srflx fallback), and compress with LZString for low-density QR codes.
 */
export function compressSDPWithStats(
  desc: RTCSessionDescriptionInit,
  senderName: string,
): CompressSDPResult {
  if (!desc.sdp || (desc.type !== 'offer' && desc.type !== 'answer')) {
    throw new Error('Only valid WebRTC offer or answer SDP descriptions can be compressed.');
  }

  const { sessionLines, appLines } = extractApplicationSection(desc.sdp);
  const allRelevant = [...sessionLines, ...appLines];

  let ufrag = '';
  let pwd = '';
  let fingerprint = '';
  let setup: 'x' | 'a' | 'p' = desc.type === 'offer' ? 'x' : 'a';
  let mid = '0';
  let sctpPort = 5000;
  let maxMessageSize: number | undefined;
  const parsedCandidates: CompactCandidate[] = [];

  for (const line of allRelevant) {
    if (line.startsWith('a=ice-ufrag:')) {
      ufrag = line.slice('a=ice-ufrag:'.length).trim();
    } else if (line.startsWith('a=ice-pwd:')) {
      pwd = line.slice('a=ice-pwd:'.length).trim();
    } else if (line.startsWith('a=fingerprint:sha-256 ')) {
      fingerprint = line.slice('a=fingerprint:sha-256 '.length).replace(/:/g, '').trim();
    } else if (line.startsWith('a=setup:')) {
      const val = line.slice('a=setup:'.length).trim();
      if (val in SETUP_TO_CHAR) {
        setup = SETUP_TO_CHAR[val];
      }
    } else if (line.startsWith('a=mid:')) {
      mid = line.slice('a=mid:'.length).trim();
    } else if (line.startsWith('a=sctp-port:')) {
      const parsed = Number(line.slice('a=sctp-port:'.length).trim());
      if (!Number.isNaN(parsed)) sctpPort = parsed;
    } else if (line.startsWith('a=max-message-size:')) {
      const parsed = Number(line.slice('a=max-message-size:'.length).trim());
      if (!Number.isNaN(parsed)) maxMessageSize = parsed;
    } else if (line.startsWith('a=candidate:')) {
      const cand = parseCandidateLine(line);
      if (cand) parsedCandidates.push(cand);
    }
  }

  if (!ufrag || !pwd || !fingerprint) {
    throw new Error('Incomplete WebRTC SDP: missing ICE credentials or DTLS fingerprint.');
  }

  const keptCandidates = filterCandidates(parsedCandidates);
  const hasLanIpv4 = keptCandidates.some((c) => c.t === 'h' && isIpv4(c.i));
  const hasMdnsOnly =
    keptCandidates.length > 0 && keptCandidates.every((c) => c.i.endsWith('.local'));
  const hasRelay = keptCandidates.some((c) => c.t === 'r');

  const payload: CompactSignalPayload = {
    v: 1,
    k: desc.type === 'offer' ? 'o' : 'a',
    n: senderName.trim().slice(0, 18) || (desc.type === 'offer' ? 'Host' : 'Player'),
    u: ufrag,
    p: pwd,
    f: fingerprint,
    s: setup,
    m: mid,
    sp: sctpPort,
    ...(maxMessageSize ? { ms: maxMessageSize } : {}),
    c: keptCandidates,
  };

  const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(payload));
  const prefix = desc.type === 'offer' ? OFFER_PREFIX : ANSWER_PREFIX;

  return {
    code: `${prefix}${compressed}`,
    candidateCount: keptCandidates.length,
    hasLanIpv4,
    hasMdnsOnly,
    hasRelay,
    candidateIps: keptCandidates.map((c) => (c.t === 'r' ? `${c.i}(relay)` : c.i)),
  };
}

export function compressSDP(
  desc: RTCSessionDescriptionInit,
  senderName: string,
): string {
  return compressSDPWithStats(desc, senderName).code;
}

/**
 * Decompress a GamesP2 QR code string back into an RFC-compliant WebRTC
 * RTCSessionDescriptionInit ready for RTCPeerConnection.setRemoteDescription().
 */
export function decompressSDP(encoded: string): DecodedSignal {
  const trimmed = encoded.trim();
  let prefix: string;
  if (trimmed.startsWith(OFFER_PREFIX)) {
    prefix = OFFER_PREFIX;
  } else if (trimmed.startsWith(ANSWER_PREFIX)) {
    prefix = ANSWER_PREFIX;
  } else {
    throw new Error('Unrecognized QR code. Please scan a GamesP2 Offer or Answer QR.');
  }

  const body = trimmed.slice(prefix.length);
  const rawJson = LZString.decompressFromEncodedURIComponent(body);
  if (!rawJson) {
    throw new Error('Corrupted or truncated QR payload. Please scan again.');
  }

  const parsed = JSON.parse(rawJson) as CompactSignalPayload;
  if (parsed.v !== 1 || !parsed.u || !parsed.p || !parsed.f) {
    throw new Error('Invalid GamesP2 signal payload.');
  }

  const kind: SignalKind = parsed.k === 'o' ? 'offer' : 'answer';
  const setupStr = CHAR_TO_SETUP[parsed.s] ?? (kind === 'offer' ? 'actpass' : 'active');
  const fingerprint = formatFingerprint(parsed.f);

  const sdpLines: string[] = [
    'v=0',
    `o=- ${Date.now()} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${parsed.m}`,
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${parsed.u}`,
    `a=ice-pwd:${parsed.p}`,
    'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${fingerprint}`,
    `a=setup:${setupStr}`,
    `a=mid:${parsed.m}`,
    `a=sctp-port:${parsed.sp}`,
  ];

  if (parsed.ms) {
    sdpLines.push(`a=max-message-size:${parsed.ms}`);
  }

  const baseLines = [...sdpLines];
  const candidateLines: string[] = [];

  for (const cand of parsed.c) {
    const proto = cand.r === 't' ? 'tcp' : 'udp';
    const typ = CHAR_TO_CAND_TYPE[cand.t] ?? 'host';
    const tcptype = proto === 'tcp' ? ' tcptype passive' : '';
    // RFC 5245 requires raddr/rport on non-host candidates (srflx/relay/prflx)
    const raddrPart = typ !== 'host' ? ' raddr 0.0.0.0 rport 0' : '';
    const line = `candidate:${cand.f} 1 ${proto} ${cand.p} ${cand.i} ${cand.o} typ ${typ}${raddrPart}${tcptype} generation 0`;
    candidateLines.push(line);
    sdpLines.push(`a=${line}`);
  }

  const hasLanIpv4 = parsed.c.some((c) => c.t === 'h' && isIpv4(c.i));
  const hasMdnsOnly = parsed.c.length > 0 && parsed.c.every((c) => c.i.endsWith('.local'));
  const hasRelay = parsed.c.some((c) => c.t === 'r');

  return {
    kind,
    name: parsed.n || (kind === 'offer' ? 'Host' : 'Guest'),
    mid: parsed.m,
    candidateCount: parsed.c.length,
    candidateIps: parsed.c.map((c) => (c.t === 'r' ? `${c.i}(relay)` : c.i)),
    candidateLines,
    hasLanIpv4,
    hasMdnsOnly,
    hasRelay,
    sdp: {
      type: kind,
      sdp: `${sdpLines.join('\r\n')}\r\n`,
    },
    sdpWithoutCandidates: {
      type: kind,
      sdp: `${baseLines.join('\r\n')}\r\n`,
    },
  };
}

export function detectSignalKind(text: string): SignalKind | null {
  const trimmed = text.trim();
  if (trimmed.startsWith(OFFER_PREFIX)) return 'offer';
  if (trimmed.startsWith(ANSWER_PREFIX)) return 'answer';
  return null;
}
