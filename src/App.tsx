import {
  Suspense,
  createElement,
  lazy,
  useCallback,
  useEffect,
  useState,
  type ComponentType,
} from 'react';
import { GameHub } from './core/components/GameHub';
import { QRLobby } from './core/components/QRLobby';
import type { GameId } from './core/protocol/messages';
import type { GameComponentProps, GameModule } from './core/registry/gameModule';
import { gameRegistry } from './core/registry/gameRegistry';
import { PeerManager, type PeerSnapshot } from './core/webrtc/PeerManager';
import { useWakeLock } from './core/webrtc/useWakeLock';

type ShellScreen = 'lobby' | 'hub' | 'pair-more';

const lazyGameCache = new Map<GameId, ComponentType<GameComponentProps>>();

function getLazyGameComponent(mod: GameModule): ComponentType<GameComponentProps> {
  const existing = lazyGameCache.get(mod.manifest.id);
  if (existing) return existing;
  const LazyComp = lazy(mod.load);
  lazyGameCache.set(mod.manifest.id, LazyComp);
  return LazyComp;
}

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

  // Active Game Module resolved dynamically from GameRegistry
  if (snapshot.activeGame) {
    const activeModule = gameRegistry.get(snapshot.activeGame);
    if (!activeModule) {
      return (
        <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center px-6 text-center">
          <div className="surface-elevated w-full rounded-3xl p-6 space-y-4">
            <h1 className="text-lg font-bold text-white">Game Not Installed</h1>
            <p className="text-xs text-slate-400">
              Game module <code className="text-amber-300">{snapshot.activeGame}</code> is not
              registered on this device.
            </p>
            <button
              type="button"
              onClick={handleReturnHub}
              className="tactile-btn w-full rounded-2xl bg-amber-400 px-4 py-3 text-sm font-bold text-slate-950"
            >
              Return to Game Hub
            </button>
          </div>
        </div>
      );
    }

    return (
      <Suspense
        fallback={
          <div className="mx-auto flex min-h-screen w-full max-w-md flex-col items-center justify-center px-6 text-center">
            <div className="surface-panel rounded-3xl px-6 py-5 space-y-2">
              <div className="text-sm font-bold text-white">
                Loading {activeModule.manifest.title}...
              </div>
              <p className="text-xs text-slate-400">Preparing offline game bundle</p>
            </div>
          </div>
        }
      >
        {createElement(getLazyGameComponent(activeModule), {
          key: snapshot.matchId,
          peerManager,
          snapshot,
          onReturnHub: handleReturnHub,
        })}
      </Suspense>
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
