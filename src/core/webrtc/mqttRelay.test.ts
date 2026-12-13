import { describe, expect, it } from 'vitest';
import {
  buildMqttConnectPacket,
  buildMqttPublishPacket,
  buildMqttSubscribePacket,
  decryptRelayPayload,
  deriveRelayCredentials,
  encodeRemainingLength,
  encryptRelayPayload,
  extractOfferSecrets,
  extractPublishPayload,
  parseMqttPackets,
} from './mqttRelay';

describe('mqttRelay', () => {
  it('derives identical topic and AES-256-GCM key from Offer SDP secrets and encrypts/decrypts', async () => {
    const sampleSdp = [
      'v=0',
      'a=ice-ufrag:XyZ1',
      'a=ice-pwd:superRandomPasswordValue9876',
      'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    ].join('\r\n');

    const secrets = extractOfferSecrets(sampleSdp);
    expect(secrets).not.toBeNull();

    const hostCreds = await deriveRelayCredentials(
      secrets!.ufrag,
      secrets!.pwd,
      secrets!.fingerprint,
    );
    const guestCreds = await deriveRelayCredentials(
      secrets!.ufrag,
      secrets!.pwd,
      secrets!.fingerprint,
    );

    expect(hostCreds).not.toBeNull();
    expect(guestCreds).not.toBeNull();
    expect(hostCreds!.topicPrefix).toBe(guestCreds!.topicPrefix);
    expect(hostCreds!.topicPrefix.startsWith('gp2/v1/')).toBe(true);

    const payload = JSON.stringify({ type: 'GAME_ACTION', game: 'ludo', roll: 6 });
    const encrypted = await encryptRelayPayload(hostCreds!.aesKey, payload);
    const decrypted = await decryptRelayPayload(guestCreds!.aesKey, encrypted);
    expect(decrypted).toBe(payload);

    // Tampering with ciphertext must fail GCM authentication
    const tampered = new Uint8Array(encrypted);
    tampered[tampered.length - 1] ^= 0xff;
    expect(await decryptRelayPayload(guestCreds!.aesKey, tampered)).toBeNull();
  });

  it('frames and parses MQTT 3.1.1 CONNECT, SUBSCRIBE, and multi-byte PUBLISH packets cleanly', () => {
    expect(encodeRemainingLength(0)).toEqual([0]);
    expect(encodeRemainingLength(127)).toEqual([127]);
    expect(encodeRemainingLength(128)).toEqual([0x80, 0x01]);
    expect(encodeRemainingLength(16384)).toEqual([0x80, 0x80, 0x01]);

    const connectPkt = buildMqttConnectPacket('gp2_test123', 60);
    expect(connectPkt[0]).toBe(0x10);

    const subPkt = buildMqttSubscribePacket(1, 'gp2/v1/abc/h');
    expect(subPkt[0]).toBe(0x82);

    const largePayload = new Uint8Array(300);
    for (let i = 0; i < largePayload.length; i++) largePayload[i] = i & 0xff;
    const pub1 = buildMqttPublishPacket('gp2/v1/abc/g', largePayload);
    const pub2 = buildMqttPublishPacket('gp2/v1/abc/g', new Uint8Array([1, 2, 3, 4]));

    // Concatenate two PUBLISH packets + a truncated trailing byte to test streaming parser
    const stream = new Uint8Array(pub1.length + pub2.length + 2);
    stream.set(pub1, 0);
    stream.set(pub2, pub1.length);
    stream.set([0x30, 0x10], pub1.length + pub2.length);

    const { packets, remaining } = parseMqttPackets(stream);
    expect(packets).toHaveLength(2);
    expect(remaining).toHaveLength(2);

    const extracted1 = extractPublishPayload(packets[0]);
    expect(extracted1?.topic).toBe('gp2/v1/abc/g');
    expect(extracted1?.payload).toEqual(largePayload);

    const extracted2 = extractPublishPayload(packets[1]);
    expect(extracted2?.payload).toEqual(new Uint8Array([1, 2, 3, 4]));
  });
});
