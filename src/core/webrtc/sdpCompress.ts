import LZString from 'lz-string';

export const OFFER_PREFIX = 'GP2O:';
export const ANSWER_PREFIX = 'GP2A:';
export const OFFER_PREFIX_V2 = 'GP2O2:';
export const ANSWER_PREFIX_V2 = 'GP2A2:';

export type SignalKind = 'offer' | 'answer';

// 44-character subset of ISO/IEC 18004 QR Alphanumeric mode (omits space so copy/paste/trim never breaks it).
// 44^2 = 1936 > 255 and 44^3 = 85184 > 65535, giving 3 chars per 2 bytes in QR Alphanumeric mode (5.5 bits/char).
const QR_ALPHA = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:';
const QR_ALPHA_BASE = QR_ALPHA.length; // 44
const QR_ALPHA_LOOKUP: Record<string, number> = Object.fromEntries(
  Array.from(QR_ALPHA).map((ch, idx) => [ch, idx]),
);

function encodeBase44(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      const x = (bytes[i] << 8) | bytes[i + 1];
      const c = x % QR_ALPHA_BASE;
      const rem = Math.floor(x / QR_ALPHA_BASE);
      const d = rem % QR_ALPHA_BASE;
      const e = Math.floor(rem / QR_ALPHA_BASE);
      out += QR_ALPHA[c] + QR_ALPHA[d] + QR_ALPHA[e];
    } else {
      const x = bytes[i];
      const c = x % QR_ALPHA_BASE;
      const d = Math.floor(x / QR_ALPHA_BASE);
      out += QR_ALPHA[c] + QR_ALPHA[d];
    }
  }
  return out;
}

function decodeBase44(str: string): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < str.length) {
    const remaining = str.length - i;
    if (remaining === 1) {
      throw new Error('Corrupted or truncated QR payload. Please scan again.');
    }
    const c = QR_ALPHA_LOOKUP[str[i]];
    const d = QR_ALPHA_LOOKUP[str[i + 1]];
    if (c === undefined || d === undefined) {
      throw new Error('Corrupted QR payload characters. Please scan again.');
    }
    if (remaining >= 3) {
      const e = QR_ALPHA_LOOKUP[str[i + 2]];
      if (e === undefined) {
        throw new Error('Corrupted QR payload characters. Please scan again.');
      }
      const x = c + d * QR_ALPHA_BASE + e * QR_ALPHA_BASE * QR_ALPHA_BASE;
      if (x > 0xffff) {
        throw new Error('Invalid QR payload value. Please scan again.');
      }
      out.push((x >> 8) & 0xff, x & 0xff);
      i += 3;
    } else {
      const x = c + d * QR_ALPHA_BASE;
      if (x > 0xff) {
        throw new Error('Invalid QR payload value. Please scan again.');
      }
      out.push(x);
      i += 2;
    }
  }
  return new Uint8Array(out);
}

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
  /** Kept ICE candidates (local LAN host first, plus optional srflx/relay backup) */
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

const SETUP_TO_CODE: Record<'x' | 'a' | 'p', number> = {
  x: 0,
  a: 1,
  p: 2,
};

const CODE_TO_SETUP: Record<number, 'x' | 'a' | 'p'> = {
  0: 'x',
  1: 'a',
  2: 'p',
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

const CAND_CHAR_TO_CODE: Record<string, number> = {
  h: 0,
  s: 1,
  r: 2,
  x: 3,
};

const CAND_CODE_TO_CHAR: Record<number, string> = {
  0: 'h',
  1: 's',
  2: 'r',
  3: 'x',
};

export function isPrivateIpv4(ip: string): boolean {
  return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

/** Carrier-Grade NAT range (100.64.0.0/10), typically cellular mobile data on Android/iOS. */
export function isCgnatIpv4(ip: string): boolean {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
}

function isIpv4(ip: string): boolean {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  return ip.split('.').every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function parseIpv4Bytes(ip: string): [number, number, number, number] {
  const parts = ip.split('.').map(Number);
  return [parts[0], parts[1], parts[2], parts[3]];
}

function defaultPriorityForCandidate(typChar: string, protoChar: string, idx: number): number {
  const base =
    typChar === 'h'
      ? 2122260223
      : typChar === 'x'
        ? 1853824767
        : typChar === 's'
          ? 1686052607
          : 41885439;
  const protoPenalty = protoChar === 't' ? 500000 : 0;
  return Math.max(1, base - protoPenalty - idx * 256);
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
    if (c.i.startsWith('192.168.')) return 115;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(c.i)) return 108;
    if (c.i.startsWith('10.')) return 102;
    if (isCgnatIpv4(c.i)) return 65;
    if (isIpv4(c.i)) return 85;
    if (c.i.endsWith('.local')) return 55;
    // IPv6 host
    return 60;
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

  // 1. Prioritize local UDP host candidates (100% offline LAN / open Wi-Fi / hotspot).
  // Keep up to 4 IPv4 hosts (only 7 bytes each!) so dual-SIM / VPN interfaces never crowd out wlan0.
  const allUdpHost = unique
    .filter((c) => c.t === 'h' && c.r === 'u')
    .sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
  const ipv4UdpHost = allUdpHost.filter((c) => isIpv4(c.i));
  const hasPrivateLan = ipv4UdpHost.some((c) => isPrivateIpv4(c.i));
  const mdnsBackup = !hasPrivateLan
    ? allUdpHost.filter((c) => c.i.endsWith('.local')).slice(0, 1)
    : [];
  const udpHost =
    ipv4UdpHost.length > 0
      ? [...ipv4UdpHost.slice(0, 4), ...mdnsBackup]
      : allUdpHost.slice(0, 2);

  // 2. Keep 1 srflx candidate (prefer IPv4) for direct NAT traversal
  const udpSrflx = unique
    .filter((c) => c.t === 's' && c.r === 'u')
    .sort((a, b) => (isIpv4(b.i) ? 1 : 0) - (isIpv4(a.i) ? 1 : 0) || b.p - a.p)
    .slice(0, 1);

  // 3. Keep up to 2 TURN relay candidates (prefer IPv4 so each relay adds only 7 bytes!)
  const relay = unique
    .filter((c) => c.t === 'r')
    .sort((a, b) => (isIpv4(b.i) ? 1 : 0) - (isIpv4(a.i) ? 1 : 0) || b.p - a.p)
    .slice(0, 2);

  if (udpHost.length > 0 || udpSrflx.length > 0 || relay.length > 0) {
    return [...udpHost, ...udpSrflx, ...relay];
  }

  const anyHost = unique.filter((c) => c.t === 'h').slice(0, 3);
  if (anyHost.length > 0) {
    return anyHost;
  }

  return unique.slice(0, 3);
}

function formatFingerprint(compactHex: string): string {
  const clean = compactHex.toUpperCase().replace(/[^0-9A-F]/g, '');
  const pairs: string[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    pairs.push(clean.slice(i, i + 2));
  }
  return pairs.join(':');
}

function packBinaryPayload(payload: CompactSignalPayload): Uint8Array {
  const enc = new TextEncoder();
  const bytes: number[] = [];

  const pushStr = (s: string) => {
    const b = enc.encode(s);
    bytes.push(Math.min(255, b.length));
    for (let i = 0; i < Math.min(255, b.length); i++) {
      bytes.push(b[i]);
    }
  };

  const cleanFp = payload.f.toUpperCase().replace(/[^0-9A-F]/g, '');
  const isSha256Raw = cleanFp.length === 64;
  const hasCustomPort = payload.sp !== 5000;
  const hasCustomMid = payload.m !== '0';
  const hasMs = typeof payload.ms === 'number' && payload.ms > 0;

  let flags = SETUP_TO_CODE[payload.s] & 0x03;
  if (hasCustomPort) flags |= 0x04;
  if (hasCustomMid) flags |= 0x08;
  if (hasMs) flags |= 0x10;
  if (isSha256Raw) flags |= 0x20;
  bytes.push(flags);

  pushStr(payload.n);
  pushStr(payload.u);
  pushStr(payload.p);

  if (isSha256Raw) {
    for (let i = 0; i < 64; i += 2) {
      bytes.push(parseInt(cleanFp.slice(i, i + 2), 16));
    }
  } else {
    pushStr(cleanFp);
  }

  if (hasCustomPort) {
    bytes.push((payload.sp >> 8) & 0xff, payload.sp & 0xff);
  }
  if (hasCustomMid) {
    pushStr(payload.m);
  }
  if (hasMs && payload.ms !== undefined) {
    bytes.push(
      (payload.ms >>> 24) & 0xff,
      (payload.ms >>> 16) & 0xff,
      (payload.ms >>> 8) & 0xff,
      payload.ms & 0xff,
    );
  }

  const cands = payload.c.slice(0, 15);
  bytes.push(cands.length);
  for (const cand of cands) {
    const tCode = (CAND_CHAR_TO_CODE[cand.t] ?? 0) & 0x03;
    const protoBit = cand.r === 't' ? 0x04 : 0x00;
    const ipv4 = isIpv4(cand.i);
    const addrBit = ipv4 ? 0x00 : 0x08;
    bytes.push(tCode | protoBit | addrBit);
    if (ipv4) {
      const [a, b, c, d] = parseIpv4Bytes(cand.i);
      bytes.push(a, b, c, d);
    } else {
      pushStr(cand.i);
    }
    bytes.push((cand.o >> 8) & 0xff, cand.o & 0xff);
  }

  return new Uint8Array(bytes);
}

function unpackBinaryPayload(bytes: Uint8Array, kind: SignalKind): CompactSignalPayload {
  const dec = new TextDecoder();
  let offset = 0;

  const readByte = (): number => {
    if (offset >= bytes.length) {
      throw new Error('Truncated GamesP2 QR payload. Please scan again.');
    }
    return bytes[offset++];
  };

  const readStr = (): string => {
    const len = readByte();
    if (offset + len > bytes.length) {
      throw new Error('Truncated GamesP2 QR payload. Please scan again.');
    }
    const s = dec.decode(bytes.subarray(offset, offset + len));
    offset += len;
    return s;
  };

  const flags = readByte();
  const setup = CODE_TO_SETUP[flags & 0x03] ?? (kind === 'offer' ? 'x' : 'a');
  const hasCustomPort = (flags & 0x04) !== 0;
  const hasCustomMid = (flags & 0x08) !== 0;
  const hasMs = (flags & 0x10) !== 0;
  const isSha256Raw = (flags & 0x20) !== 0;

  const n = readStr();
  const u = readStr();
  const p = readStr();

  let f = '';
  if (isSha256Raw) {
    if (offset + 32 > bytes.length) {
      throw new Error('Truncated fingerprint in QR payload.');
    }
    const hex: string[] = [];
    for (let i = 0; i < 32; i++) {
      hex.push(bytes[offset++].toString(16).toUpperCase().padStart(2, '0'));
    }
    f = hex.join('');
  } else {
    f = readStr();
  }

  const sp = hasCustomPort ? (readByte() << 8) | readByte() : 5000;
  const m = hasCustomMid ? readStr() : '0';
  let ms: number | undefined;
  if (hasMs) {
    ms =
      (((readByte() << 24) | (readByte() << 16) | (readByte() << 8) | readByte()) >>> 0) ||
      undefined;
  }

  const candCount = readByte();
  const c: CompactCandidate[] = [];
  for (let idx = 0; idx < candCount; idx++) {
    const meta = readByte();
    const tChar = CAND_CODE_TO_CHAR[meta & 0x03] ?? 'h';
    const rChar = (meta & 0x04) !== 0 ? 't' : 'u';
    const isStringAddr = (meta & 0x08) !== 0;

    let ip: string;
    if (!isStringAddr) {
      ip = `${readByte()}.${readByte()}.${readByte()}.${readByte()}`;
    } else {
      ip = readStr();
    }
    const port = (readByte() << 8) | readByte();
    c.push({
      f: String(idx + 1),
      p: defaultPriorityForCandidate(tChar, rChar, idx),
      i: ip,
      o: port,
      t: tChar,
      r: rChar,
    });
  }

  return {
    v: 1,
    k: kind === 'offer' ? 'o' : 'a',
    n,
    u,
    p,
    f,
    s: setup,
    m,
    sp,
    ...(ms ? { ms } : {}),
    c,
  };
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
 * (plus optional srflx/relay fallback), and binary-pack into QR Alphanumeric Base44
 * so QR codes stay ultra-low-density (Version 5-6) and scan fast on every phone camera.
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
  const hasLanIpv4 = keptCandidates.some((c) => c.t === 'h' && isPrivateIpv4(c.i));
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

  const packed = packBinaryPayload(payload);
  const encodedBody = encodeBase44(packed);
  const prefix = desc.type === 'offer' ? OFFER_PREFIX_V2 : ANSWER_PREFIX_V2;

  return {
    code: `${prefix}${encodedBody}`,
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

function buildDecodedSignal(parsed: CompactSignalPayload): DecodedSignal {
  if (!parsed.u || !parsed.p || !parsed.f) {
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

  const hasLanIpv4 = parsed.c.some((c) => c.t === 'h' && isPrivateIpv4(c.i));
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

/**
 * Decompress a GamesP2 QR code string (v2 compact Base44 or legacy v1 LZString)
 * back into an RFC-compliant WebRTC RTCSessionDescriptionInit.
 */
export function decompressSDP(encoded: string): DecodedSignal {
  const trimmed = encoded.trim();

  if (trimmed.startsWith(OFFER_PREFIX_V2) || trimmed.startsWith(ANSWER_PREFIX_V2)) {
    const isOffer = trimmed.startsWith(OFFER_PREFIX_V2);
    const body = trimmed.slice(isOffer ? OFFER_PREFIX_V2.length : ANSWER_PREFIX_V2.length);
    const bytes = decodeBase44(body);
    const parsed = unpackBinaryPayload(bytes, isOffer ? 'offer' : 'answer');
    return buildDecodedSignal(parsed);
  }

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
  if (parsed.v !== 1) {
    throw new Error('Invalid GamesP2 signal payload.');
  }

  return buildDecodedSignal(parsed);
}

export function detectSignalKind(text: string): SignalKind | null {
  const trimmed = text.trim();
  if (trimmed.startsWith(OFFER_PREFIX_V2) || trimmed.startsWith(OFFER_PREFIX)) return 'offer';
  if (trimmed.startsWith(ANSWER_PREFIX_V2) || trimmed.startsWith(ANSWER_PREFIX)) return 'answer';
  return null;
}
