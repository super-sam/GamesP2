/**
 * Zero-dependency, end-to-end encrypted (AES-256-GCM) MQTT 3.1.1 over Secure WebSocket (WSS)
 * fallback transport for GamesP2.
 *
 * Used ONLY when:
 *   1. `navigator.onLine` is true, AND
 *   2. Direct peer-to-peer WebRTC is blocked (e.g. router/hotspot AP isolation or symmetric CGNAT).
 *
 * When offline (`!navigator.onLine`) or when direct LAN WebRTC succeeds, this module is never used.
 * The room topic and AES-256-GCM encryption key are derived locally via SHA-256 from the WebRTC
 * Offer's random ICE credentials + DTLS fingerprint (already carried inside the physical QR code),
 * so public MQTT brokers only ever see opaque encrypted bytes on an unguessable topic.
 */

const PUBLIC_MQTT_WSS_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const CONNECT_TIMEOUT_MS = 4500;
const KEEPALIVE_INTERVAL_MS = 25000;

export interface RelayChannelCredentials {
  topicPrefix: string;
  aesKey: CryptoKey;
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Derives a deterministic, unguessable room topic and AES-256-GCM key from the
 * Offer SDP's random `ice-ufrag`, `ice-pwd`, and SHA-256 DTLS fingerprint.
 */
export async function deriveRelayCredentials(
  offerUfrag: string,
  offerPwd: string,
  offerFingerprint: string,
): Promise<RelayChannelCredentials | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return null;
  }
  const cleanFp = offerFingerprint.toUpperCase().replace(/[^0-9A-F]/g, '');
  if (!offerUfrag || !offerPwd || !cleanFp) {
    return null;
  }

  const enc = new TextEncoder();
  const seed = `${offerUfrag}:${offerPwd}:${cleanFp}`;
  const topicDigest = await crypto.subtle.digest('SHA-256', enc.encode(`gp2-topic-v1:${seed}`));
  const keyDigest = await crypto.subtle.digest('SHA-256', enc.encode(`gp2-aes-v1:${seed}`));

  const topicId = toHex(new Uint8Array(topicDigest)).slice(0, 24);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    keyDigest,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );

  return {
    topicPrefix: `gp2/v1/${topicId}`,
    aesKey,
  };
}

/**
 * Extracts `ice-ufrag`, `ice-pwd`, and `fingerprint` from any Offer SDP string.
 */
export function extractOfferSecrets(
  sdp: string,
): { ufrag: string; pwd: string; fingerprint: string } | null {
  let ufrag = '';
  let pwd = '';
  let fingerprint = '';
  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('a=ice-ufrag:')) {
      ufrag = line.slice('a=ice-ufrag:'.length).trim();
    } else if (line.startsWith('a=ice-pwd:')) {
      pwd = line.slice('a=ice-pwd:'.length).trim();
    } else if (line.startsWith('a=fingerprint:sha-256 ')) {
      fingerprint = line.slice('a=fingerprint:sha-256 '.length).replace(/:/g, '').trim();
    }
  }
  if (!ufrag || !pwd || !fingerprint) return null;
  return { ufrag, pwd, fingerprint };
}

export async function encryptRelayPayload(
  aesKey: CryptoKey,
  plaintext: string,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plaintext);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, data),
  );
  const combined = new Uint8Array(iv.length + ciphertext.length);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.length);
  return combined;
}

export async function decryptRelayPayload(
  aesKey: CryptoKey,
  payload: Uint8Array,
): Promise<string | null> {
  if (payload.length <= 12) return null;
  const iv = new Uint8Array(payload.subarray(0, 12));
  const ciphertext = new Uint8Array(payload.subarray(12));
  try {
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ciphertext);
    return new TextDecoder().decode(plainBuf);
  } catch {
    return null;
  }
}

// --- Minimal OASIS MQTT 3.1.1 Binary Framing Helpers ---

export function encodeRemainingLength(len: number): number[] {
  const bytes: number[] = [];
  let x = len;
  do {
    let digit = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) digit |= 0x80;
    bytes.push(digit);
  } while (x > 0);
  return bytes;
}

function encodeUtf8Field(str: string): Uint8Array<ArrayBuffer> {
  const b = new TextEncoder().encode(str);
  const out = new Uint8Array(2 + b.length);
  out[0] = (b.length >> 8) & 0xff;
  out[1] = b.length & 0xff;
  out.set(b, 2);
  return out;
}

export function buildMqttConnectPacket(
  clientId: string,
  keepAliveSec = 60,
): Uint8Array<ArrayBuffer> {
  const clientField = encodeUtf8Field(clientId);
  // Variable header: 0x00 0x04 'M' 'Q' 'T' 'T' 0x04 0x02 <keepAliveHi> <keepAliveLo>
  const varHeader = new Uint8Array([
    0x00,
    0x04,
    0x4d,
    0x51,
    0x54,
    0x54,
    0x04,
    0x02,
    (keepAliveSec >> 8) & 0xff,
    keepAliveSec & 0xff,
  ]);
  const remLen = encodeRemainingLength(varHeader.length + clientField.length);
  const packet = new Uint8Array(1 + remLen.length + varHeader.length + clientField.length);
  let o = 0;
  packet[o++] = 0x10;
  packet.set(remLen, o);
  o += remLen.length;
  packet.set(varHeader, o);
  o += varHeader.length;
  packet.set(clientField, o);
  return packet;
}

export function buildMqttSubscribePacket(
  packetId: number,
  topic: string,
): Uint8Array<ArrayBuffer> {
  const topicField = encodeUtf8Field(topic);
  const bodyLen = 2 + topicField.length + 1;
  const remLen = encodeRemainingLength(bodyLen);
  const packet = new Uint8Array(1 + remLen.length + bodyLen);
  let o = 0;
  packet[o++] = 0x82; // SUBSCRIBE with required QoS 1 flags
  packet.set(remLen, o);
  o += remLen.length;
  packet[o++] = (packetId >> 8) & 0xff;
  packet[o++] = packetId & 0xff;
  packet.set(topicField, o);
  o += topicField.length;
  packet[o++] = 0x00; // Requested QoS 0
  return packet;
}

export function buildMqttPublishPacket(
  topic: string,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const topicField = encodeUtf8Field(topic);
  const bodyLen = topicField.length + payload.length;
  const remLen = encodeRemainingLength(bodyLen);
  const packet = new Uint8Array(1 + remLen.length + bodyLen);
  let o = 0;
  packet[o++] = 0x30; // PUBLISH QoS 0, non-retained
  packet.set(remLen, o);
  o += remLen.length;
  packet.set(topicField, o);
  o += topicField.length;
  packet.set(payload, o);
  return packet;
}

const MQTT_PINGREQ_PACKET = new Uint8Array([0xc0, 0x00]);
const MQTT_DISCONNECT_PACKET = new Uint8Array([0xe0, 0x00]);

export interface ParsedMqttPacket {
  type: number;
  flags: number;
  body: Uint8Array;
}

/**
 * Parses zero or more complete MQTT packets from a byte buffer, returning
 * the parsed packets and any trailing incomplete bytes.
 */
export function parseMqttPackets(buffer: Uint8Array): {
  packets: ParsedMqttPacket[];
  remaining: Uint8Array;
} {
  const packets: ParsedMqttPacket[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const header = buffer[offset];
    let multiplier = 1;
    let remLen = 0;
    let idx = offset + 1;
    let lenDone = false;

    while (idx < buffer.length && idx <= offset + 4) {
      const encodedByte = buffer[idx++];
      remLen += (encodedByte & 0x7f) * multiplier;
      if ((encodedByte & 0x80) === 0) {
        lenDone = true;
        break;
      }
      multiplier *= 128;
    }

    if (!lenDone) {
      break; // Need more bytes for Remaining Length
    }

    const totalLen = idx - offset + remLen;
    if (offset + totalLen > buffer.length) {
      break; // Wait for rest of packet
    }

    packets.push({
      type: (header >> 4) & 0x0f,
      flags: header & 0x0f,
      body: buffer.subarray(idx, idx + remLen),
    });
    offset += totalLen;
  }

  return {
    packets,
    remaining: offset === 0 ? buffer : buffer.subarray(offset),
  };
}

export function extractPublishPayload(packet: ParsedMqttPacket): {
  topic: string;
  payload: Uint8Array;
} | null {
  if (packet.type !== 3 || packet.body.length < 2) return null;
  const topicLen = (packet.body[0] << 8) | packet.body[1];
  if (2 + topicLen > packet.body.length) return null;
  const topic = new TextDecoder().decode(packet.body.subarray(2, 2 + topicLen));
  const qos = (packet.flags >> 1) & 0x03;
  const payloadStart = 2 + topicLen + (qos > 0 ? 2 : 0);
  if (payloadStart > packet.body.length) return null;
  return {
    topic,
    payload: packet.body.subarray(payloadStart),
  };
}

export interface MqttRelayLinkCallbacks {
  onReady?: (brokerUrl: string) => void;
  onMessage: (plaintext: string) => void;
  onError?: (reason: string) => void;
  onClose?: () => void;
}

/**
 * Bidirectional end-to-end encrypted relay link over public MQTT-WSS brokers.
 * Automatically fails over across brokers if the first broker doesn't CONNACK.
 */
export class MqttRelayLink {
  private readonly creds: RelayChannelCredentials;
  private readonly subTopic: string;
  private readonly pubTopic: string;
  private readonly callbacks: MqttRelayLinkCallbacks;

  private ws: WebSocket | null = null;
  private rxBuf: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private ready = false;
  private brokerIdx = 0;
  private pendingSends: string[] = [];

  constructor(
    creds: RelayChannelCredentials,
    role: 'host' | 'guest',
    callbacks: MqttRelayLinkCallbacks,
  ) {
    this.creds = creds;
    this.subTopic = role === 'host' ? `${creds.topicPrefix}/h` : `${creds.topicPrefix}/g`;
    this.pubTopic = role === 'host' ? `${creds.topicPrefix}/g` : `${creds.topicPrefix}/h`;
    this.callbacks = callbacks;
  }

  get isReady(): boolean {
    return this.ready && !this.closed;
  }

  connect(): void {
    if (this.closed) return;
    if (typeof WebSocket === 'undefined') {
      this.callbacks.onError?.('WebSocket unavailable in this browser.');
      return;
    }
    this.tryBroker(0);
  }

  private tryBroker(idx: number): void {
    if (this.closed) return;
    if (idx >= PUBLIC_MQTT_WSS_BROKERS.length) {
      this.callbacks.onError?.('All online relay brokers unreachable.');
      return;
    }

    this.brokerIdx = idx;
    const url = PUBLIC_MQTT_WSS_BROKERS[idx];
    this.cleanupSocketOnly();

    let ws: WebSocket;
    try {
      ws = new WebSocket(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
    } catch {
      this.tryBroker(idx + 1);
      return;
    }

    this.ws = ws;
    this.rxBuf = new Uint8Array(0);

    this.connectTimer = setTimeout(() => {
      if (!this.ready && !this.closed && this.ws === ws) {
        this.tryBroker(this.brokerIdx + 1);
      }
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
      const clientId = `gp2_${Math.random().toString(36).slice(2, 12)}`;
      try {
        ws.send(buildMqttConnectPacket(clientId, 60));
      } catch {
        this.tryBroker(this.brokerIdx + 1);
      }
    };

    ws.onmessage = (evt) => {
      if (this.closed || this.ws !== ws) return;
      if (!(evt.data instanceof ArrayBuffer)) return;
      const chunk = new Uint8Array(evt.data);
      const merged = new Uint8Array(this.rxBuf.length + chunk.length);
      merged.set(this.rxBuf, 0);
      merged.set(chunk, this.rxBuf.length);

      const { packets, remaining } = parseMqttPackets(merged);
      this.rxBuf = remaining;

      for (const pkt of packets) {
        this.handlePacket(pkt, url, ws);
      }
    };

    ws.onerror = () => {
      if (this.closed || this.ws !== ws) return;
      if (!this.ready) {
        this.tryBroker(this.brokerIdx + 1);
      }
    };

    ws.onclose = () => {
      if (this.closed || this.ws !== ws) return;
      if (!this.ready) {
        this.tryBroker(this.brokerIdx + 1);
      } else {
        this.ready = false;
        this.clearKeepAlive();
        this.callbacks.onClose?.();
      }
    };
  }

  private handlePacket(pkt: ParsedMqttPacket, brokerUrl: string, ws: WebSocket): void {
    // CONNACK (type 2)
    if (pkt.type === 2) {
      const returnCode = pkt.body.length >= 2 ? pkt.body[1] : 1;
      if (returnCode !== 0) {
        this.tryBroker(this.brokerIdx + 1);
        return;
      }
      try {
        ws.send(buildMqttSubscribePacket(1, this.subTopic));
      } catch {
        this.tryBroker(this.brokerIdx + 1);
      }
      return;
    }

    // SUBACK (type 9)
    if (pkt.type === 9) {
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.ready = true;
      this.startKeepAlive(ws);
      this.flushPendingSends();
      this.callbacks.onReady?.(brokerUrl);
      return;
    }

    // PUBLISH (type 3)
    if (pkt.type === 3) {
      const extracted = extractPublishPayload(pkt);
      if (!extracted) return;
      void decryptRelayPayload(this.creds.aesKey, extracted.payload).then((plaintext) => {
        if (!this.closed && plaintext !== null) {
          this.callbacks.onMessage(plaintext);
        }
      });
    }
  }

  send(plaintext: string): boolean {
    if (this.closed) return false;
    if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.pendingSends.length < 32) {
        this.pendingSends.push(plaintext);
      }
      return false;
    }
    this.sendNow(plaintext);
    return true;
  }

  private sendNow(plaintext: string): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || this.closed) return;
    void encryptRelayPayload(this.creds.aesKey, plaintext).then((cipherBytes) => {
      if (this.closed || this.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(buildMqttPublishPacket(this.pubTopic, cipherBytes));
      } catch {
        // ignore transient send errors
      }
    });
  }

  private flushPendingSends(): void {
    if (this.pendingSends.length === 0) return;
    const queued = this.pendingSends;
    this.pendingSends = [];
    for (const msg of queued) {
      this.sendNow(msg);
    }
  }

  private startKeepAlive(ws: WebSocket): void {
    this.clearKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      if (this.closed || this.ws !== ws || ws.readyState !== WebSocket.OPEN) {
        this.clearKeepAlive();
        return;
      }
      try {
        ws.send(MQTT_PINGREQ_PACKET);
      } catch {
        // ignore
      }
    }, KEEPALIVE_INTERVAL_MS);
  }

  private clearKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  private cleanupSocketOnly(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.clearKeepAlive();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        if (old.readyState === WebSocket.OPEN) {
          old.send(MQTT_DISCONNECT_PACKET);
        }
      } catch {
        // ignore
      }
      try {
        old.close();
      } catch {
        // ignore
      }
    }
  }

  close(): void {
    this.closed = true;
    this.ready = false;
    this.pendingSends = [];
    this.cleanupSocketOnly();
  }
}
