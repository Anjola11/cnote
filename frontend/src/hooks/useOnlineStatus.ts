import { useState, useEffect } from 'react';
import api from '../services/api';

function getHealthUrl(): string {
  const base = api.defaults.baseURL || '/api/v1';
  if (base.startsWith('http://') || base.startsWith('https://')) {
    try {
      return `${new URL(base).origin}/`;
    } catch {
      return '/';
    }
  }
  return '/';
}

async function hasApiConnectivity(): Promise<boolean> {
  try {
    await fetch(getHealthUrl(), {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Monitors browser online/offline state and verifies connectivity against Cnote's own API
 * instead of third-party origins like gstatic.com.
 */
export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isVerified, setIsVerified] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const verify = async () => {
      if (document.hidden) return;
      if (navigator.onLine) {
        const reachable = await hasApiConnectivity();
        if (isMounted) setIsVerified(reachable);
      } else if (isMounted) {
        setIsVerified(false);
      }
    };

    verify();

    // Check every 60s when tab is visible instead of hammering every 15s
    const interval = setInterval(verify, 60000);

    const handleOffline = () => {
      setIsOnline(false);
      setIsVerified(false);
    };

    const handleOnline = () => {
      setIsOnline(true);
      verify();
    };

    const handleVisibility = () => {
      if (!document.hidden && navigator.onLine) {
        verify();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    const conn = (navigator as any).connection;
    const handleConnChange = () => {
      if (conn?.effectiveType === 'slow-2g') {
        if (isMounted) setIsVerified(false);
      } else if (navigator.onLine) {
        hasApiConnectivity().then((ok) => {
          if (isMounted) setIsVerified(ok);
        });
      }
    };
    conn?.addEventListener('change', handleConnChange);

    return () => {
      isMounted = false;
      clearInterval(interval);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
      conn?.removeEventListener('change', handleConnChange);
    };
  }, []);

  return isOnline && isVerified;
}
