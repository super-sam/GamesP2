import { useCallback, useEffect, useState } from 'react';
import { GameHub } from './core/components/GameHub';
import { QRLobby } from './core/components/QRLobby';
import type { GameId } from './core/protocol/messages';
import { PeerManager, type PeerSnapshot } from './core/webrtc/PeerManager';
import { useWakeLock } from './core/webrtc/useWakeLock';
import { LudoGame } from './games/ludo/LudoGame';
import { SkribblGame } from './games/skribbl/SkribblGame';

type ShellScreen = 'lobby' | 'hub' | 'pair-more';

export function App() {
  const [peerManager] = useState<PeerManager>(() => new PeerManager());
  const [snapshot, setSnapshot] = useState<PeerSnapshot>(() => peerManager.getSnapshot());
  const [screen, setScreen] = useState<ShellScreen>('lobby');
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  useEffect(() => {
    const unsub = peerManager.subscribeSnapshot((next) => {
      setSnapshot(next);
      if (next.mode === 'idle') {
        setScreen('lobby');
      }
    });
    return () => {
      unsub();
      peerManager.disconnectAll();
    };
  }, [peerManager]);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Keep phone screen awake while inside an active room or game
  const wakeLock = useWakeLock(snapshot.mode !== 'idle');

  const handleEnterHub = useCallback(() => {
    setScreen('hub');
  }, []);

  const handleLaunchGame = useCallback(
    (gameId: GameId) => {
      peerManager.launchGame(gameId);
    },
    [peerManager],
  );

  const handleReturnHub = useCallback(() => {
    peerManager.returnToHub();
    setScreen('hub');
  }, [peerManager]);

  const handleLeaveRoom = useCallback(() => {
    peerManager.disconnectAll();
    setScreen('lobby');
  }, [peerManager]);

  // Active Game Module
  if (snapshot.activeGame === 'ludo') {
    return (
      <LudoGame
        key={snapshot.matchId}
        peerManager={peerManager}
        snapshot={snapshot}
        onReturnHub={handleReturnHub}
      />
    );
  }

  if (snapshot.activeGame === 'skribbl') {
    return (
      <SkribblGame
        key={snapshot.matchId}
        peerManager={peerManager}
        snapshot={snapshot}
        onReturnHub={handleReturnHub}
      />
    );
  }

  // Host pairing an extra guest while keeping current room alive
  if (screen === 'pair-more' && snapshot.mode === 'host') {
    return (
      <QRLobby
        peerManager={peerManager}
        snapshot={snapshot}
        onEnterHub={handleEnterHub}
        initialStep="host-pair"
      />
    );
  }

  // Parent Game Hub Launcher
  if (screen === 'hub' && snapshot.mode !== 'idle') {
    return (
      <GameHub
        snapshot={snapshot}
        isOffline={isOffline}
        wakeLockActive={wakeLock.isActive}
        onLaunchGame={handleLaunchGame}
        onAddPlayer={() => setScreen('pair-more')}
        onRemoveGuest={(peerId) => peerManager.removeGuest(peerId)}
        onLeaveRoom={handleLeaveRoom}
      />
    );
  }

  // Default Landing & QR Pairing Lobby
  return (
    <QRLobby
      peerManager={peerManager}
      snapshot={snapshot}
      onEnterHub={handleEnterHub}
    />
  );
}

export default App;
