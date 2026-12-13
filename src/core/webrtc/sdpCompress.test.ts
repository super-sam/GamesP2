import { describe, expect, it } from 'vitest';
import {
  ANSWER_PREFIX_V2,
  OFFER_PREFIX_V2,
  compressSDP,
  decompressSDP,
  detectSignalKind,
} from './sdpCompress';

const SAMPLE_OFFER_SDP = [
  'v=0',
  'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0 1',
  'a=extmap-allow-mixed',
  'a=msid-semantic: WMS',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'c=IN IP4 0.0.0.0',
  'a=rtpmap:111 opus/48000/2',
  'a=mid:1',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'c=IN IP4 0.0.0.0',
  'a=ice-ufrag:AbCd',
  'a=ice-pwd:superSecretIcePassword123456',
  'a=ice-options:trickle',
  'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
  'a=setup:actpass',
  'a=mid:0',
  'a=sctp-port:5000',
  'a=max-message-size:262144',
  'a=candidate:111111 1 udp 2122260223 192.168.1.42 54321 typ host generation 0',
  'a=candidate:222222 1 udp 1686052607 203.0.113.5 61234 typ srflx raddr 192.168.1.42 rport 54321 generation 0',
  'a=candidate:333333 1 tcp 1518280447 192.168.1.42 9 typ host tcptype active generation 0',
  'a=end-of-candidates',
].join('\r\n');

describe('sdpCompress', () => {
  it('strips audio/video sections, packs into QR Alphanumeric Base44, and round-trips compactly', () => {
    const encoded = compressSDP({ type: 'offer', sdp: SAMPLE_OFFER_SDP }, 'Sam');
    expect(encoded.startsWith(OFFER_PREFIX_V2)).toBe(true);
    expect(detectSignalKind(encoded)).toBe('offer');
    // Pure QR Alphanumeric mode charset with zero whitespace for ultra-low-density Version 5-6 QR
    expect(/^[0-9A-Z$%*+\-./:]+$/.test(encoded)).toBe(true);
    expect(encoded.length).toBeLessThan(190);

    const decoded = decompressSDP(encoded);
    expect(decoded.kind).toBe('offer');
    expect(decoded.name).toBe('Sam');
    expect(decoded.hasLanIpv4).toBe(true);
    expect(decoded.hasMdnsOnly).toBe(false);
    expect(decoded.candidateCount).toBe(2);
    expect(decoded.sdp.type).toBe('offer');
    expect(decoded.sdp.sdp).toContain('m=application 9 UDP/DTLS/SCTP webrtc-datachannel');
    expect(decoded.sdp.sdp).toContain('a=ice-ufrag:AbCd');
    expect(decoded.sdp.sdp).toContain('a=ice-pwd:superSecretIcePassword123456');
    expect(decoded.sdp.sdp).toContain(
      'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    );
    expect(decoded.sdp.sdp).toContain('192.168.1.42 54321 typ host');
    expect(decoded.sdp.sdp).toContain('203.0.113.5 61234 typ srflx raddr 0.0.0.0 rport 0');
    expect(decoded.sdp.sdp).not.toContain('m=audio');
    expect(decoded.sdp.sdp).not.toContain('a=end-of-candidates');
  });

  it('distinguishes Answer payloads cleanly', () => {
    const answerSdp = SAMPLE_OFFER_SDP.replace('a=setup:actpass', 'a=setup:active');
    const encoded = compressSDP({ type: 'answer', sdp: answerSdp }, 'Maya');
    expect(encoded.startsWith(ANSWER_PREFIX_V2)).toBe(true);
    expect(detectSignalKind(encoded)).toBe('answer');

    const decoded = decompressSDP(encoded);
    expect(decoded.kind).toBe('answer');
    expect(decoded.name).toBe('Maya');
    expect(decoded.sdp.sdp).toContain('a=setup:active');
  });

  it('preserves TURN relay fallback candidates alongside prioritized LAN host candidates', () => {
    const withRelay = `${SAMPLE_OFFER_SDP}\r\na=candidate:444444 1 udp 16777215 198.51.100.10 51234 typ relay raddr 203.0.113.5 rport 61234 generation 0`;
    const encoded = compressSDP({ type: 'offer', sdp: withRelay }, 'Super');
    expect(encoded.length).toBeLessThan(200);
    const decoded = decompressSDP(encoded);
    expect(decoded.hasLanIpv4).toBe(true);
    expect(decoded.hasRelay).toBe(true);
    expect(decoded.sdp.sdp).toContain('192.168.1.42 54321 typ host');
    expect(decoded.sdp.sdp).toContain('198.51.100.10 51234 typ relay raddr 0.0.0.0 rport 0');
  });

  it('prioritizes Wi-Fi LAN IPv4 ahead of cellular CGNAT and retains up to 4 IPv4 hosts', () => {
    const baseWithoutCands = SAMPLE_OFFER_SDP.split('\r\n')
      .filter((l) => !l.startsWith('a=candidate:'))
      .join('\r\n');
    const multiNicSdp = [
      baseWithoutCands,
      'a=candidate:1 1 udp 2122260223 100.79.5.7 50001 typ host generation 0',
      'a=candidate:2 1 udp 2122260222 10.238.65.163 50002 typ host generation 0',
      'a=candidate:3 1 udp 2122260221 172.20.10.4 50003 typ host generation 0',
      'a=candidate:4 1 udp 2122260220 192.168.43.18 50004 typ host generation 0',
    ].join('\r\n');

    const encoded = compressSDP({ type: 'offer', sdp: multiNicSdp }, 'Supratim');
    const decoded = decompressSDP(encoded);
    expect(decoded.hasLanIpv4).toBe(true);
    expect(decoded.candidateIps).toEqual([
      '192.168.43.18',
      '172.20.10.4',
      '10.238.65.163',
      '100.79.5.7',
    ]);
  });

  it('does not misclassify cellular CGNAT-only candidates as a Wi-Fi LAN IPv4', () => {
    const baseWithoutCands = SAMPLE_OFFER_SDP.split('\r\n')
      .filter((l) => !l.startsWith('a=candidate:'))
      .join('\r\n');
    const cgnatOnlySdp = [
      baseWithoutCands,
      'a=candidate:1 1 udp 2122260223 100.76.82.165 50001 typ host generation 0',
      'a=candidate:2 1 udp 2113937151 abcdef.local 50002 typ host generation 0',
    ].join('\r\n');

    const decoded = decompressSDP(compressSDP({ type: 'offer', sdp: cgnatOnlySdp }, 'Joey'));
    expect(decoded.hasLanIpv4).toBe(false);
    expect(decoded.candidateIps).toContain('100.76.82.165');
    expect(decoded.candidateIps).toContain('abcdef.local');
  });
});
