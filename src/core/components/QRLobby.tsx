import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ClipboardCopy,
  ClipboardPaste,
  Crown,
  Gamepad2,
  Loader2,
  QrCode,
  Radio,
  ScanLine,
  Sparkles,
  SwitchCamera,
  UserPlus,
  Users,
  WifiOff,
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { PLAYER_COLOR_META } from '../protocol/messages';
import { MAX_PLAYERS, type PeerManager, type PeerSnapshot } from '../webrtc/PeerManager';
import { detectSignalKind } from '../webrtc/sdpCompress';

interface QRLobbyProps {
  peerManager: PeerManager;
  snapshot: PeerSnapshot;
  onEnterHub: () => void;
  /** Optional mode when Host returns from GameHub specifically to pair another guest */
  initialStep?: 'landing' | 'host-pair';
}

type LobbyFlow = 'landing' | 'host' | 'guest' | 'local';
type HostPairStep = 'generating' | 'show-offer' | 'scan-answer' | 'connecting' | 'joined';
type GuestPairStep = 'scan-offer' | 'generating-answer' | 'show-answer';

interface QrScannerViewProps {
  expected: 'offer' | 'answer';
  onDetected: (code: string) => void;
  onCancel?: () => void;
}

interface RearCameraOption {
  id: string;
  label: string;
}

function scoreRearCamera(label: string): number {
  const lower = label.toLowerCase();
  let score = 50;
  if (/(back|rear|environment)/.test(lower)) score += 40;
  if (/(front|user|selfie)/.test(lower)) score -= 100;
  // Samsung/Android multi-lens devices often expose camera2 0 (main AF) alongside 2/3 (ultrawide/macro)
  if (/camera2\s*0\b|back\s*0\b|\bmain\b/.test(lower)) score += 25;
  if (/(wide|ultra|macro|tele|depth|bokeh|ir\b)/.test(lower)) score -= 35;
  return score;
}

async function listRearCameras(): Promise<RearCameraOption[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videos = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
    const nonFront = videos.filter((d) => !/(front|user|selfie)/i.test(d.label));
    const pool = nonFront.length > 0 ? nonFront : videos;
    return pool
      .map((d, idx) => ({
        id: d.deviceId,
        label: d.label || `Camera ${idx + 1}`,
      }))
      .sort((a, b) => scoreRearCamera(b.label) - scoreRearCamera(a.label));
  } catch {
    return [];
  }
}

function QrScannerView({ expected, onDetected, onCancel }: QrScannerViewProps) {
  const reactId = useId();
  const containerId = `qr-reader-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [wrongCodeHint, setWrongCodeHint] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualText, setManualText] = useState('');
  const [rearCameras, setRearCameras] = useState<RearCameraOption[]>([]);
  const [activeCameraId, setActiveCameraId] = useState<string | null>(null);
  const [overrideCameraId, setOverrideCameraId] = useState<string | null>(null);
  const detectedRef = useRef(false);
  const autoSwitchedLensRef = useRef(false);
  const previousStopRef = useRef<Promise<void>>(Promise.resolve());

  const handleCandidate = useCallback(
    (decodedText: string) => {
      if (detectedRef.current) return;
      const trimmed = decodedText.trim();
      const kind = detectSignalKind(trimmed);
      if (!kind) {
        setWrongCodeHint('Not a GamesP2 QR code. Keep scanning the game screen.');
        return;
      }
      if (kind !== expected) {
        setWrongCodeHint(
          expected === 'offer'
            ? 'That looks like a Guest Answer QR. Please scan the Host Offer QR.'
            : 'That looks like a Host Offer QR. Please scan the Guest Answer QR.',
        );
        return;
      }
      detectedRef.current = true;
      setWrongCodeHint(null);
      onDetected(trimmed);
    },
    [expected, onDetected],
  );

  useEffect(() => {
    let active = true;
    let started = false;
    const scanner = new Html5Qrcode(containerId, {
      verbose: false,
      formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
      useBarCodeDetectorIfSupported: true,
      experimentalFeatures: { useBarCodeDetectorIfSupported: true },
    });

    const startScanner = async () => {
      try {
        // Wait for any previous lens to finish releasing the Android camera hardware first
        await previousStopRef.current;
        if (!active) return;

        // If camera permission was already granted, pre-pick the primary main rear lens
        let targetDeviceId = overrideCameraId;
        if (!targetDeviceId) {
          const preListed = await listRearCameras();
          if (active && preListed.length > 0 && preListed.some((c) => !c.label.startsWith('Camera '))) {
            setRearCameras(preListed);
            targetDeviceId = preListed[0].id;
          }
        }

        const cameraArg: string | MediaTrackConstraints = targetDeviceId ?? {
          facingMode: 'environment',
        };
        const videoConstraints: MediaTrackConstraints = targetDeviceId
          ? {
              deviceId: { exact: targetDeviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        await scanner.start(
          cameraArg,
          {
            fps: 15,
            disableFlip: true,
            videoConstraints,
          },
          (text) => {
            if (active) handleCandidate(text);
          },
          () => {
            // Frame had no QR — expected during continuous scan
          },
        );
        started = true;
        if (!active) {
          try {
            await scanner.stop();
          } catch {
            // ignore
          }
          try {
            scanner.clear();
          } catch {
            // ignore
          }
          return;
        }

        // Request continuous autofocus where supported (helps Samsung/Android cameras lock onto screens)
        try {
          const caps = scanner.getRunningTrackCapabilities() as MediaTrackCapabilities & {
            focusMode?: string[];
          };
          if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous')) {
            await scanner.applyVideoConstraints({
              advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
            });
          }
        } catch {
          // Focus mode constraint optional
        }

        // Enumerate rear cameras now that permission is active so multi-lens phones can switch lenses
        const cams = await listRearCameras();
        if (active && cams.length > 0) {
          setRearCameras(cams);
          const runningId = scanner.getRunningTrackSettings()?.deviceId ?? targetDeviceId ?? cams[0].id;
          setActiveCameraId(runningId);
          // If Android picked a secondary lens (e.g. ultrawide/macro) on initial start, auto-switch once to main lens
          if (
            !overrideCameraId &&
            !autoSwitchedLensRef.current &&
            cams.length > 1 &&
            runningId !== cams[0].id &&
            scoreRearCamera(cams[0].label) >
              scoreRearCamera(cams.find((c) => c.id === runningId)?.label ?? '')
          ) {
            autoSwitchedLensRef.current = true;
            setOverrideCameraId(cams[0].id);
          }
        }
      } catch (err) {
        if (!active) return;
        const message =
          err instanceof Error ? err.message : 'Camera access unavailable on this device.';
        setCameraError(message);
        setManualOpen(true);
      }
    };

    void startScanner();

    return () => {
      active = false;
      if (!started) return;
      previousStopRef.current = (async () => {
        try {
          await scanner.stop();
        } catch {
          // ignore stop error
        }
        try {
          scanner.clear();
        } catch {
          // ignore DOM clear if unmounted
        }
      })();
    };
  }, [containerId, handleCandidate, overrideCameraId]);

  const handleCycleLens = () => {
    if (rearCameras.length < 2) return;
    const currentIdx = rearCameras.findIndex((c) => c.id === activeCameraId);
    const nextIdx = (currentIdx + 1) % rearCameras.length;
    setCameraError(null);
    setActiveCameraId(rearCameras[nextIdx].id);
    setOverrideCameraId(rearCameras[nextIdx].id);
  };

  const activeLensIdx = rearCameras.findIndex((c) => c.id === activeCameraId);

  const submitManual = () => {
    if (!manualText.trim()) return;
    handleCandidate(manualText);
  };

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-2xl bg-slate-950 border border-slate-700/60">
        {!cameraError ? (
          <div className="relative">
            <div
              id={containerId}
              className="w-full min-h-[260px] [&_video]:w-full [&_video]:max-h-[340px] [&_video]:object-cover"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-52 w-52 rounded-2xl border-2 border-amber-400/80 shadow-[0_0_0_9999px_rgba(13,17,23,0.35)]" />
            </div>
            {rearCameras.length > 1 && (
              <button
                type="button"
                onClick={handleCycleLens}
                className="tactile-btn absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 border border-slate-600/60 px-3 py-1.5 text-[11px] font-semibold text-amber-300 backdrop-blur hover:bg-slate-900"
              >
                <SwitchCamera className="h-3.5 w-3.5" />
                Switch Lens ({(activeLensIdx >= 0 ? activeLensIdx : 0) + 1}/{rearCameras.length})
              </button>
            )}
            <div className="absolute bottom-3 inset-x-3 flex items-center justify-center">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 px-3 py-1 text-xs font-medium text-slate-200 backdrop-blur">
                <ScanLine className="h-3.5 w-3.5 text-amber-400" />
                Point camera at {expected === 'offer' ? 'Host Offer QR' : 'Guest Answer QR'}
              </span>
            </div>
          </div>
        ) : (
          <div className="p-5 text-center space-y-2">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300">
              <Camera className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-slate-200">Camera unavailable</p>
            <p className="text-xs text-slate-400 leading-relaxed">
              {cameraError}. Paste the signal code below to pair without a camera.
            </p>
          </div>
        )}
      </div>

      {wrongCodeHint && (
        <p className="rounded-xl bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200">
          {wrongCodeHint}
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setManualOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors"
        >
          <ClipboardPaste className="h-3.5 w-3.5" />
          {manualOpen ? 'Hide manual code paste' : 'No camera? Paste signal code'}
        </button>

        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="text-xs font-medium text-slate-400 hover:text-white transition-colors"
          >
            Back
          </button>
        )}
      </div>

      {manualOpen && (
        <div className="space-y-2 rounded-xl bg-slate-900/90 p-3 border border-slate-700/60">
          <textarea
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            rows={2}
            placeholder={
              expected === 'offer' ? 'Paste GP2O:... offer code' : 'Paste GP2A:... answer code'
            }
            className="w-full rounded-lg bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 placeholder:text-slate-500 border border-slate-700/70 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={submitManual}
            className="tactile-btn w-full rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300"
          >
            Apply {expected === 'offer' ? 'Offer' : 'Answer'} Code
          </button>
        </div>
      )}
    </div>
  );
}

const DEFAULT_NAMES = ['Alex', 'Maya', 'Sam', 'Zoe'];

export function QRLobby({
  peerManager,
  snapshot,
  onEnterHub,
  initialStep = 'landing',
}: QRLobbyProps) {
  const [playerName, setPlayerName] = useState<string>(() => {
    try {
      return localStorage.getItem('gamesp2_name') || '';
    } catch {
      return '';
    }
  });
  const [flow, setFlow] = useState<LobbyFlow>(initialStep === 'host-pair' ? 'host' : 'landing');
  const [error, setError] = useState<string | null>(null);

  // Host pairing state
  const [hostStep, setHostStep] = useState<HostPairStep>('generating');
  const [offerCode, setOfferCode] = useState('');
  const [offerDiag, setOfferDiag] = useState<{
    candidateCount: number;
    hasLanIpv4: boolean;
    hasMdnsOnly: boolean;
    hasRelay: boolean;
    firstIp: string | null;
  } | null>(null);
  const [lastJoinedName, setLastJoinedName] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Guest pairing state
  const [guestStep, setGuestStep] = useState<GuestPairStep>('scan-offer');
  const [answerCode, setAnswerCode] = useState('');
  const [hostNameLabel, setHostNameLabel] = useState('Host');

  // Local Pass-and-Play config
  const [localCount, setLocalCount] = useState<number>(2);
  const [localNames, setLocalNames] = useState<string[]>(DEFAULT_NAMES);

  const prevConnectedCountRef = useRef<number>(
    snapshot.players.filter((p) => !p.isHost && p.connected).length,
  );

  // Persist nickname
  useEffect(() => {
    try {
      if (playerName.trim()) {
        localStorage.setItem('gamesp2_name', playerName.trim());
      }
    } catch {
      // ignore storage errors
    }
  }, [playerName]);

  // Auto-advance Host when a guest finishes connecting!
  useEffect(() => {
    if (flow !== 'host') return;
    const connectedGuests = snapshot.players.filter((p) => !p.isHost && p.connected);
    if (connectedGuests.length > prevConnectedCountRef.current) {
      const newest = connectedGuests[connectedGuests.length - 1];
      setLastJoinedName(newest?.name ?? 'Player');
      setHostStep('joined');
    }
    prevConnectedCountRef.current = connectedGuests.length;
  }, [flow, snapshot.players]);

  // Auto-advance Guest straight into Game Hub once WebRTC connection establishes!
  useEffect(() => {
    if (flow !== 'guest' || snapshot.mode !== 'guest') return;
    const hostConnected = snapshot.players.some((p) => p.isHost && p.connected);
    if (hostConnected) {
      onEnterHub();
    }
  }, [flow, snapshot.mode, snapshot.players, onEnterHub]);

  const generateNextOffer = useCallback(async () => {
    setError(null);
    setHostStep('generating');
    setCopiedCode(false);
    try {
      const res = await peerManager.createOfferForGuest();
      setOfferCode(res.offerCode);
      setOfferDiag({
        candidateCount: res.candidateCount,
        hasLanIpv4: res.hasLanIpv4,
        hasMdnsOnly: res.hasMdnsOnly,
        hasRelay: res.hasRelay,
        firstIp: res.candidateIps[0] ?? null,
      });
      setHostStep('show-offer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create WebRTC Offer.');
      setHostStep('joined');
    }
  }, [peerManager]);

  // If opened directly in host-pair mode from GameHub, immediately generate offer
  useEffect(() => {
    if (initialStep !== 'host-pair' || snapshot.mode !== 'host') return;
    let cancelled = false;
    void peerManager
      .createOfferForGuest()
      .then((res) => {
        if (cancelled) return;
        setOfferCode(res.offerCode);
        setOfferDiag({
          candidateCount: res.candidateCount,
          hasLanIpv4: res.hasLanIpv4,
          hasMdnsOnly: res.hasMdnsOnly,
          hasRelay: res.hasRelay,
          firstIp: res.candidateIps[0] ?? null,
        });
        setHostStep('show-offer');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to create WebRTC Offer.');
        setHostStep('joined');
      });
    return () => {
      cancelled = true;
    };
  }, [initialStep, snapshot.mode, peerManager]);

  const handleStartHost = async () => {
    setError(null);
    const name = playerName.trim() || 'Host';
    setPlayerName(name);
    if (snapshot.mode !== 'host') {
      peerManager.startHost(name);
    }
    setFlow('host');
    await generateNextOffer();
  };

  const handleHostScannedAnswer = async (code: string) => {
    setError(null);
    setHostStep('connecting');
    try {
      const { guestName } = await peerManager.acceptGuestAnswer(code);
      setLastJoinedName(guestName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept Guest Answer QR.');
      setHostStep('scan-answer');
    }
  };

  const handleStartGuest = () => {
    setError(null);
    setFlow('guest');
    setGuestStep('scan-offer');
    setAnswerCode('');
  };

  const handleGuestScannedOffer = async (code: string) => {
    setError(null);
    setGuestStep('generating-answer');
    try {
      const name = playerName.trim() || 'Player';
      setPlayerName(name);
      const res = await peerManager.acceptHostOffer(code, name);
      setAnswerCode(res.answerCode);
      setHostNameLabel(res.hostName);
      setGuestStep('show-answer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read Host Offer QR.');
      setGuestStep('scan-offer');
    }
  };

  const handleStartLocalMode = () => {
    const names = localNames.slice(0, localCount).map((n, i) => n.trim() || `Player ${i + 1}`);
    peerManager.startLocalPassAndPlay(names);
    onEnterHub();
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleBackToLanding = () => {
    setError(null);
    if (initialStep === 'host-pair' && snapshot.mode === 'host') {
      peerManager.cancelPendingOffer();
      onEnterHub();
      return;
    }
    peerManager.disconnectAll();
    setFlow('landing');
  };

  const connectedPlayers = snapshot.players.filter((p) => p.connected);
  const canAddMoreGuests = snapshot.players.length < MAX_PLAYERS;

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-between px-4 py-6 sm:py-8">
      <div className="space-y-6">
        {/* Brand Header */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#161d28] border border-slate-700/70 shadow-lg">
              <div className="grid grid-cols-2 gap-1 p-2">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#f95738]" />
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
                <span className="h-2.5 w-2.5 rounded-sm bg-cyan-400" />
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
              </div>
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">GamesP2</h1>
              <p className="text-xs text-slate-400">Nearby P2P Party Hub</p>
            </div>
          </div>

          <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-3 py-1.5 text-xs font-medium text-emerald-300 border border-emerald-500/20">
            <WifiOff className="h-3.5 w-3.5" />
            <span>100% Offline</span>
          </div>
        </header>

        {error && (
          <div
            role="alert"
            className="rounded-2xl bg-rose-500/15 px-4 py-3 text-sm text-rose-200 border border-rose-500/25"
          >
            {error}
          </div>
        )}

        {/* LANDING FLOW */}
        {flow === 'landing' && (
          <main className="space-y-5">
            <section className="surface-panel rounded-3xl p-5 space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-2xl font-bold text-white leading-tight">
                  Play together, no internet required.
                </h2>
                <p className="text-sm text-slate-400 leading-relaxed">
                  Connect up to 4 phones directly over local Wi-Fi or hotspot using instant QR handshakes.
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="player-nickname" className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Your Nickname
                </label>
                <input
                  id="player-nickname"
                  type="text"
                  maxLength={18}
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder="Enter your name (e.g. Sam)"
                  className="w-full rounded-2xl bg-slate-950/90 px-4 py-3 text-base font-medium text-white placeholder:text-slate-500 border border-slate-700/70 focus:border-amber-400 focus:outline-none transition-colors"
                />
              </div>
            </section>

            {/* Primary Pairing Actions */}
            <div className="grid grid-cols-1 gap-3">
              <button
                id="btn-host-party"
                type="button"
                onClick={() => void handleStartHost()}
                className="tactile-btn group flex items-center justify-between rounded-2xl bg-[#f95738] px-5 py-4 text-left text-white shadow-lg shadow-[#f95738]/20 hover:bg-[#ff6648]"
              >
                <div className="flex items-center gap-3.5">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-black/20">
                    <QrCode className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-base font-bold">Host a Party</div>
                    <div className="text-xs text-orange-100/90">
                      Generate QR codes for up to 3 nearby friends
                    </div>
                  </div>
                </div>
                <Crown className="h-5 w-5 opacity-80 transition-transform group-hover:scale-110" />
              </button>

              <button
                id="btn-join-qr"
                type="button"
                onClick={handleStartGuest}
                className="tactile-btn group surface-elevated flex items-center justify-between rounded-2xl px-5 py-4 text-left hover:border-slate-500/60"
              >
                <div className="flex items-center gap-3.5">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-300">
                    <ScanLine className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-base font-bold text-white">Join via QR</div>
                    <div className="text-xs text-slate-400">
                      Scan the Host&apos;s screen to connect P2P
                    </div>
                  </div>
                </div>
                <Radio className="h-5 w-5 text-cyan-400 opacity-80" />
              </button>

              <button
                id="btn-pass-and-play"
                type="button"
                onClick={() => {
                  const first = playerName.trim();
                  if (first) {
                    setLocalNames((prev) => [first, ...prev.slice(1)]);
                  }
                  setFlow('local');
                }}
                className="tactile-btn surface-panel flex items-center justify-between rounded-2xl px-5 py-4 text-left hover:border-amber-400/40"
              >
                <div className="flex items-center gap-3.5">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 text-amber-300">
                    <Gamepad2 className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-base font-bold text-white">
                      Solo / Pass-and-Play Test Mode
                    </div>
                    <div className="text-xs text-slate-400">
                      Play Ludo &amp; Skribbl instantly on one device
                    </div>
                  </div>
                </div>
                <Sparkles className="h-5 w-5 text-amber-400 opacity-80" />
              </button>
            </div>
          </main>
        )}

        {/* HOST PAIRING FLOW */}
        {flow === 'host' && (
          <main className="surface-panel rounded-3xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={handleBackToLanding}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
              >
                <ArrowLeft className="h-4 w-4" />
                {initialStep === 'host-pair' ? 'Back to Hub' : 'Cancel Room'}
              </button>
              <span className="rounded-full bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-300">
                {connectedPlayers.length} / {MAX_PLAYERS} Players
              </span>
            </div>

            {/* Connected Roster Strip */}
            <div className="flex flex-wrap gap-2">
              {snapshot.players.map((p) => (
                <div
                  key={p.id}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${PLAYER_COLOR_META[p.color].softBg}`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: PLAYER_COLOR_META[p.color].hex }}
                  />
                  <span>{p.name}</span>
                  {p.isHost && <Crown className="h-3 w-3 opacity-80" />}
                </div>
              ))}
            </div>

            {hostStep === 'generating' && (
              <div className="flex flex-col items-center justify-center py-10 space-y-3">
                <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
                <p className="text-sm font-medium text-slate-300">
                  Gathering local ICE candidates...
                </p>
              </div>
            )}

            {hostStep === 'show-offer' && (
              <div className="space-y-4">
                <div className="space-y-1 text-center">
                  <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
                    Step 1 of 2 — Show Offer QR
                  </span>
                  <h2 className="text-lg font-bold text-white">
                    Have your friend scan this code
                  </h2>
                </div>

                <div className="mx-auto flex w-fit max-w-full flex-col items-center rounded-2xl bg-white p-5 shadow-xl">
                  <QRCodeSVG
                    value={offerCode}
                    size={268}
                    level="L"
                    bgColor="#ffffff"
                    fgColor="#000000"
                    includeMargin={false}
                    className="h-auto w-full max-w-[268px]"
                  />
                </div>

                <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                  <span>
                    {offerDiag?.hasLanIpv4 && offerDiag.firstIp
                      ? `LAN: ${offerDiag.firstIp} (${offerCode.length}c)`
                      : offerDiag?.hasRelay
                        ? `No LAN IP · Relay ready (${offerCode.length}c)`
                        : `Compressed SDP (${offerCode.length} chars)`}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode(offerCode)}
                    className="inline-flex items-center gap-1 font-medium text-slate-300 hover:text-amber-300"
                  >
                    {copiedCode ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <ClipboardCopy className="h-3.5 w-3.5" />
                        Copy code
                      </>
                    )}
                  </button>
                </div>

                {offerDiag && offerDiag.candidateCount === 0 && (
                  <p className="rounded-xl bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-200 leading-relaxed border border-rose-500/25">
                    <strong>0 local IPs detected:</strong> Android Chrome cannot host WebRTC on its own offline hotspot. Connect both phones to the same Wi-Fi (even with internet unplugged) or turn on Hotspot on the other phone (e.g. iPhone) and join it.
                  </p>
                )}

                {offerDiag && offerDiag.hasMdnsOnly && (
                  <p className="rounded-xl bg-amber-400/12 px-3.5 py-2 text-xs text-amber-200 leading-relaxed">
                    Browser hid your LAN IP (mDNS only). Allow camera access and tap Refresh if pairing fails.
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setHostStep('scan-answer')}
                  className="tactile-btn flex w-full items-center justify-center gap-2 rounded-2xl bg-amber-400 px-5 py-3.5 text-sm font-bold text-slate-950 hover:bg-amber-300"
                >
                  <ScanLine className="h-4 w-4" />
                  Friend Scanned It — Scan Their Answer QR
                </button>
              </div>
            )}

            {hostStep === 'scan-answer' && (
              <div className="space-y-3">
                <div className="space-y-1 text-center">
                  <span className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                    Step 2 of 2 — Scan Guest Answer
                  </span>
                  <h2 className="text-lg font-bold text-white">
                    Scan the QR shown on your friend&apos;s phone
                  </h2>
                </div>

                <QrScannerView
                  expected="answer"
                  onDetected={(code) => void handleHostScannedAnswer(code)}
                  onCancel={() => setHostStep('show-offer')}
                />
              </div>
            )}

            {hostStep === 'connecting' && (
              <div className="flex flex-col items-center justify-center py-8 space-y-4 text-center">
                {!snapshot.handshakeFailed ? (
                  <Loader2 className="h-9 w-9 animate-spin text-emerald-400" />
                ) : (
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-300">
                    <WifiOff className="h-6 w-6" />
                  </div>
                )}
                <div className="space-y-1.5">
                  <p className="text-base font-bold text-white">
                    {snapshot.handshakeFailed
                      ? `Could not connect to ${lastJoinedName || 'friend'}`
                      : `Handshaking with ${lastJoinedName || 'friend'}...`}
                  </p>
                  <p className="text-xs text-slate-400">
                    {snapshot.connectionStatus}
                  </p>
                  {snapshot.handshakeHint && (
                    <p className="mt-2 rounded-xl bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-200 leading-relaxed">
                      {snapshot.handshakeHint}
                    </p>
                  )}
                  {snapshot.diagnostics && (
                    <div className="mt-2 rounded-xl bg-slate-950/90 px-3 py-2 text-left font-mono text-[10px] text-slate-300 border border-slate-800 space-y-0.5 break-all">
                      <div>
                        Local:{' '}
                        {snapshot.diagnostics.localIps.length > 0
                          ? snapshot.diagnostics.localIps.join(', ')
                          : 'none (0)'}
                      </div>
                      <div>
                        Remote ({snapshot.diagnostics.candidatesAdded} added):{' '}
                        {snapshot.diagnostics.remoteIps.length > 0
                          ? snapshot.diagnostics.remoteIps.join(', ')
                          : 'none (0)'}
                      </div>
                      <div>
                        ICE: {snapshot.diagnostics.iceState} | DTLS: {snapshot.diagnostics.dtlsState}{' '}
                        | Conn: {snapshot.diagnostics.connState}
                        {snapshot.diagnostics.localNetworkPerm &&
                        snapshot.diagnostics.localNetworkPerm !== 'unsupported'
                          ? ` | LNA: ${snapshot.diagnostics.localNetworkPerm}`
                          : ''}
                      </div>
                      <div>
                        Pairs: {snapshot.diagnostics.pairsTried} | Sent:{' '}
                        {snapshot.diagnostics.requestsSent} | Recv:{' '}
                        {snapshot.diagnostics.responsesReceived}/
                        {snapshot.diagnostics.requestsReceived}
                      </div>
                      {snapshot.diagnostics.stateLog.length > 0 && (
                        <div className="text-slate-400">
                          Log: {snapshot.diagnostics.stateLog.join(' → ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex w-full flex-col gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => void generateNextOffer()}
                    className="tactile-btn w-full rounded-2xl bg-amber-400 px-4 py-3 text-xs font-bold text-slate-950 hover:bg-amber-300"
                  >
                    {snapshot.handshakeFailed ? 'Retry with Fresh QR' : 'Taking too long? Generate Fresh QR'}
                  </button>
                </div>
              </div>
            )}

            {hostStep === 'joined' && (
              <div className="space-y-4 text-center py-2">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
                  <CheckCircle2 className="h-8 w-8" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl font-bold text-white">
                    {lastJoinedName ? `${lastJoinedName} connected!` : 'Room ready!'}
                  </h2>
                  <p className="text-xs text-slate-400">
                    Direct offline P2P channel active ({connectedPlayers.length}/{MAX_PLAYERS} players).
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      peerManager.cancelPendingOffer();
                      onEnterHub();
                    }}
                    className="tactile-btn w-full rounded-2xl bg-emerald-500 px-5 py-3.5 text-sm font-bold text-slate-950 hover:bg-emerald-400"
                  >
                    Open Game Hub ({connectedPlayers.length} Players)
                  </button>

                  {canAddMoreGuests && (
                    <button
                      type="button"
                      onClick={() => void generateNextOffer()}
                      className="tactile-btn flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-800 px-5 py-3 text-sm font-semibold text-slate-100 hover:bg-slate-700"
                    >
                      <UserPlus className="h-4 w-4" />
                      Pair Another Friend
                    </button>
                  )}
                </div>
              </div>
            )}

            {hostStep !== 'joined' && (
              <div className="border-t border-slate-800 pt-3">
                <button
                  type="button"
                  onClick={() => {
                    peerManager.cancelPendingOffer();
                    onEnterHub();
                  }}
                  className="w-full rounded-xl py-2 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
                >
                  {connectedPlayers.length > 1
                    ? `Done pairing — Go to Game Hub (${connectedPlayers.length} players)`
                    : 'Skip pairing for now & preview Game Hub'}
                </button>
              </div>
            )}
          </main>
        )}

        {/* GUEST PAIRING FLOW */}
        {flow === 'guest' && (
          <main className="surface-panel rounded-3xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={handleBackToLanding}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <span className="text-xs font-semibold text-cyan-300">Guest Pairing</span>
            </div>

            {guestStep === 'scan-offer' && (
              <div className="space-y-3">
                <div className="space-y-1 text-center">
                  <span className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                    Step 1 of 2 — Scan Host QR
                  </span>
                  <h2 className="text-lg font-bold text-white">
                    Scan the Offer QR on the Host&apos;s device
                  </h2>
                </div>
                <QrScannerView
                  expected="offer"
                  onDetected={(code) => void handleGuestScannedOffer(code)}
                />
              </div>
            )}

            {guestStep === 'generating-answer' && (
              <div className="flex flex-col items-center justify-center py-10 space-y-3">
                <Loader2 className="h-8 w-8 animate-spin text-cyan-400" />
                <p className="text-sm font-medium text-slate-300">
                  Creating your compressed Answer QR...
                </p>
              </div>
            )}

            {guestStep === 'show-answer' && (
              <div className="space-y-4 text-center">
                <div className="space-y-1">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                    Step 2 of 2 — Show Answer QR
                  </span>
                  <h2 className="text-lg font-bold text-white">
                    Let {hostNameLabel} scan your screen
                  </h2>
                  <p className="text-xs text-slate-400">
                    You&apos;ll enter the Game Hub automatically as soon as they scan.
                  </p>
                </div>

                <div className="mx-auto flex w-fit max-w-full flex-col items-center rounded-2xl bg-white p-5 shadow-xl">
                  <QRCodeSVG
                    value={answerCode}
                    size={268}
                    level="L"
                    bgColor="#ffffff"
                    fgColor="#000000"
                    includeMargin={false}
                    className="h-auto w-full max-w-[268px]"
                  />
                </div>

                <div className="flex items-center justify-between text-xs text-slate-400 px-1">
                  <span
                    className={`inline-flex items-center gap-1.5 ${
                      snapshot.handshakeFailed ? 'text-rose-300' : 'text-emerald-300'
                    }`}
                  >
                    {!snapshot.handshakeFailed && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    {snapshot.handshakeFailed
                      ? 'Connection failed'
                      : snapshot.connectionStatus.includes('Relay')
                        ? 'Encrypted Relay ready — waiting for Host...'
                        : 'Waiting for Host scan...'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode(answerCode)}
                    className="inline-flex items-center gap-1 font-medium text-slate-300 hover:text-amber-300"
                  >
                    {copiedCode ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <ClipboardCopy className="h-3.5 w-3.5" />
                        Copy code
                      </>
                    )}
                  </button>
                </div>

                {!snapshot.handshakeFailed && (
                  <button
                    type="button"
                    onClick={() => void peerManager.pingHostCandidates()}
                    className="tactile-btn w-full rounded-2xl bg-slate-800 px-4 py-2.5 text-xs font-semibold text-cyan-300 border border-cyan-500/30 hover:bg-slate-700"
                  >
                    Host Scanned My QR — Ping Host Now
                  </button>
                )}

                {snapshot.diagnostics && (
                  <div className="rounded-xl bg-slate-950/90 px-3 py-2 text-left font-mono text-[10px] text-slate-300 border border-slate-800 space-y-0.5 break-all">
                    <div>
                      Local:{' '}
                      {snapshot.diagnostics.localIps.length > 0
                        ? snapshot.diagnostics.localIps.join(', ')
                        : 'none (0)'}
                    </div>
                    <div>
                      Host ({snapshot.diagnostics.candidatesAdded} added):{' '}
                      {snapshot.diagnostics.remoteIps.length > 0
                        ? snapshot.diagnostics.remoteIps.join(', ')
                        : 'none (0)'}
                    </div>
                    <div>
                      ICE: {snapshot.diagnostics.iceState} | DTLS: {snapshot.diagnostics.dtlsState}{' '}
                      | Pairs: {snapshot.diagnostics.pairsTried} | Sent:{' '}
                      {snapshot.diagnostics.requestsSent} | Recv:{' '}
                      {snapshot.diagnostics.responsesReceived}/
                      {snapshot.diagnostics.requestsReceived}
                      {snapshot.diagnostics.localNetworkPerm &&
                      snapshot.diagnostics.localNetworkPerm !== 'unsupported'
                        ? ` | LNA: ${snapshot.diagnostics.localNetworkPerm}`
                        : ''}
                    </div>
                    {snapshot.diagnostics.stateLog.length > 0 && (
                      <div className="text-slate-400">
                        Log: {snapshot.diagnostics.stateLog.join(' → ')}
                      </div>
                    )}
                  </div>
                )}

                {snapshot.handshakeHint && (
                  <div className="space-y-2 pt-1 text-left">
                    <p className="rounded-xl bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-200 leading-relaxed">
                      {snapshot.handshakeHint}
                    </p>
                    <button
                      type="button"
                      onClick={handleStartGuest}
                      className="tactile-btn w-full rounded-2xl bg-cyan-400 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-cyan-300"
                    >
                      Scan New Host QR
                    </button>
                  </div>
                )}
              </div>
            )}
          </main>
        )}

        {/* SOLO / PASS-AND-PLAY TEST MODE */}
        {flow === 'local' && (
          <main className="surface-panel rounded-3xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={handleBackToLanding}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-400 hover:text-white transition-colors"
              >
                <ArrowLeft className="h-4 w-4" />
                Back
              </button>
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <Users className="h-3.5 w-3.5" />
                Pass &amp; Play
              </span>
            </div>

            <div className="space-y-1">
              <h2 className="text-xl font-bold text-white">Single-Device Table Setup</h2>
              <p className="text-xs text-slate-400">
                Great for solo testing or passing one phone around the couch.
              </p>
            </div>

            {/* Player Count Picker */}
            <div className="space-y-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Number of Players
              </span>
              <div className="grid grid-cols-3 gap-2">
                {[2, 3, 4].map((count) => (
                  <button
                    key={count}
                    id={`btn-local-count-${count}`}
                    type="button"
                    onClick={() => setLocalCount(count)}
                    className={`tactile-btn rounded-xl py-2.5 text-sm font-bold transition-colors ${
                      localCount === count
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-slate-900 text-slate-300 border border-slate-700/70 hover:bg-slate-800'
                    }`}
                  >
                    {count} Players
                  </button>
                ))}
              </div>
            </div>

            {/* Player Names */}
            <div className="space-y-2.5">
              {Array.from({ length: localCount }).map((_, idx) => {
                const colorKey = (['red', 'green', 'yellow', 'blue'] as const)[idx];
                const meta = PLAYER_COLOR_META[colorKey];
                return (
                  <div key={colorKey} className="flex items-center gap-2.5">
                    <span
                      className="h-4 w-4 shrink-0 rounded-full ring-2 ring-white/15"
                      style={{ backgroundColor: meta.hex }}
                    />
                    <input
                      type="text"
                      maxLength={16}
                      value={localNames[idx] ?? ''}
                      onChange={(e) => {
                        const next = [...localNames];
                        next[idx] = e.target.value;
                        setLocalNames(next);
                      }}
                      placeholder={`Player ${idx + 1}`}
                      className="w-full rounded-xl bg-slate-950/90 px-3.5 py-2.5 text-sm font-medium text-white placeholder:text-slate-500 border border-slate-700/70 focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                );
              })}
            </div>

            <button
              id="btn-start-local-hub"
              type="button"
              onClick={handleStartLocalMode}
              className="tactile-btn w-full rounded-2xl bg-amber-400 px-5 py-3.5 text-sm font-bold text-slate-950 hover:bg-amber-300 shadow-lg shadow-amber-400/15"
            >
              Launch Pass-and-Play Hub
            </button>
          </main>
        )}
      </div>

      {/* Footer note */}
      <footer className="pt-6 text-center text-[11px] text-slate-500">
        Zero servers &bull; Local WebRTC DataChannels &bull; Works in Airplane Mode + Hotspot
      </footer>
    </div>
  );
}
