import { useEffect, useState } from 'react';

interface WakeLockState {
  isSupported: boolean;
  isActive: boolean;
}

/**
 * Keeps mobile device screens awake during active lobbies and games using
 * the Screen Wake Lock API, automatically re-acquiring when returning to the tab.
 */
export function useWakeLock(enabled: boolean): WakeLockState {
  const isSupported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof navigator.wakeLock?.request === 'function';

  const [lockHeld, setLockHeld] = useState(false);

  useEffect(() => {
    if (!enabled || !isSupported) {
      return;
    }

    let cancelled = false;
    let sentinel: WakeLockSentinel | null = null;

    const acquire = async () => {
      try {
        if (document.visibilityState !== 'visible') return;
        const lock = await navigator.wakeLock.request('screen');
        if (cancelled) {
          await lock.release();
          return;
        }
        sentinel = lock;
        setLockHeld(true);
        lock.addEventListener('release', () => {
          if (!cancelled) {
            setLockHeld(false);
          }
        });
      } catch {
        if (!cancelled) {
          setLockHeld(false);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void acquire();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
      setLockHeld(false);
    };
  }, [enabled, isSupported]);

  return { isSupported, isActive: enabled && isSupported && lockHeld };
}
