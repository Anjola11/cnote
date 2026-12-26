import { useRef, useEffect, useCallback } from 'react';
import type { SaveStatus } from '../types';
import { usePatchNote } from './useNotes';
import { set, del } from 'idb-keyval';
import { useBlocker } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../services/api';

const getHash = (obj: any) => JSON.stringify(obj);

function hasPendingBlobImage(node: any): boolean {
  if (!node || typeof node !== 'object') return false;
  const stack: any[] = [node];
  let visited = 0;
  while (stack.length > 0 && visited < 50_000) {
    const curr = stack.pop();
    if (!curr || typeof curr !== 'object') continue;
    visited += 1;
    if (
      curr.type === 'image' &&
      typeof curr.attrs?.src === 'string' &&
      curr.attrs.src.startsWith('blob:')
    ) {
      return true;
    }
    if (Array.isArray(curr.content)) {
      for (const child of curr.content) {
        if (child) stack.push(child);
      }
    }
  }
  return false;
}

export interface LocalNoteDraft {
  content: object;
  version: number;
  updatedAt: number;
}

export function useAutoSave(
  noteId: string,
  content: object | null,
  setSaveStatus: (status: SaveStatus) => void,
  enabled: boolean = true,
  currentVersion?: number
) {
  const { mutateAsync } = usePatchNote();

  const lastSavedHash = useRef<string | null>(null);
  const failureCount = useRef(0);
  const isSaving = useRef(false);
  const queuedContent = useRef<object | null>(null);
  const serverVersion = useRef<number | undefined>(currentVersion);
  const isConflict = useRef(false);
  const isCancelled = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (currentVersion !== undefined) {
      serverVersion.current = currentVersion;
    }
  }, [currentVersion]);

  const probeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxFlushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processQueueRef = useRef<(() => void) | null>(null);
  const flushRef = useRef<(() => Promise<void>) | null>(null);

  const isFirstRender = useRef(true);

  const clearAllTimers = useCallback(() => {
    if (debounceTimer.current) { clearTimeout(debounceTimer.current); debounceTimer.current = null; }
    if (maxFlushTimer.current) { clearTimeout(maxFlushTimer.current); maxFlushTimer.current = null; }
    if (probeTimer.current) { clearTimeout(probeTimer.current); probeTimer.current = null; }
    if (idleTimer.current) { clearTimeout(idleTimer.current); idleTimer.current = null; }
    if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
  }, []);

  const scheduleIdleReset = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      if (mountedRef.current) {
        setSaveStatus('idle');
      }
    }, 2000);
  }, [setSaveStatus]);

  useEffect(() => {
    if (content && lastSavedHash.current === null) {
      lastSavedHash.current = getHash(content);
    }
  }, [content]);

  const scheduleProbe = useCallback(() => {
    if (probeTimer.current) clearTimeout(probeTimer.current);
    if (isConflict.current || isCancelled.current) return;

    const attempts = failureCount.current - 3;
    let delay = 5000;
    if (attempts === 1) delay = 15000;
    if (attempts >= 2) delay = 30000;

    probeTimer.current = setTimeout(async () => {
      const contentToSave = queuedContent.current;
      if (!contentToSave || isConflict.current || isCancelled.current) return;
      if (hasPendingBlobImage(contentToSave)) {
        scheduleProbe();
        return;
      }

      try {
        const res = await mutateAsync({
          id: noteId,
          data: { content: contentToSave, version: serverVersion.current } as any,
        });
        serverVersion.current = res.version;
        lastSavedHash.current = getHash(contentToSave);
        failureCount.current = 0;
        queuedContent.current = null;
        del(`note-${noteId}`).catch(() => {});
        if (mountedRef.current) {
          setSaveStatus('saved');
          scheduleIdleReset();
        }
        isSaving.current = false;
        if (queuedContent.current && processQueueRef.current) {
          processQueueRef.current();
        }
      } catch (err: any) {
        if (err.response?.status === 409) {
          isConflict.current = true;
          if (mountedRef.current) setSaveStatus('conflict');
          toast.error('This note was edited elsewhere — please reload to see the latest version.', {
            id: 'conflict',
            duration: 10000,
          });
          return;
        }
        failureCount.current += 1;
        scheduleProbe();
      }
    }, delay);
  }, [noteId, mutateAsync, setSaveStatus, scheduleIdleReset]);

  const processQueue = useCallback(async () => {
    if (
      isSaving.current ||
      !queuedContent.current ||
      failureCount.current >= 3 ||
      isConflict.current ||
      isCancelled.current
    ) {
      return;
    }

    const contentToSave = queuedContent.current;
    // Wait until optimistic blob: image uploads resolve to permanent URLs
    if (hasPendingBlobImage(contentToSave)) {
      if (mountedRef.current) setSaveStatus('saved-locally');
      return;
    }

    const contentHash = getHash(contentToSave);
    if (contentHash === lastSavedHash.current) {
      queuedContent.current = null;
      del(`note-${noteId}`).catch(() => {});
      if (mountedRef.current) {
        setSaveStatus('saved');
        scheduleIdleReset();
      }
      return;
    }

    isSaving.current = true;
    if (mountedRef.current) {
      setSaveStatus(failureCount.current > 0 ? 'degraded' : 'saving');
    }

    try {
      const res = await mutateAsync({
        id: noteId,
        data: { content: contentToSave, version: serverVersion.current } as any,
      });
      serverVersion.current = res.version;
      lastSavedHash.current = contentHash;
      failureCount.current = 0;

      if (queuedContent.current && getHash(queuedContent.current) === contentHash) {
        queuedContent.current = null;
        del(`note-${noteId}`).catch(() => {});
      }
      if (mountedRef.current) {
        setSaveStatus('saved');
        scheduleIdleReset();
      }
    } catch (err: any) {
      if (err.response?.status === 409) {
        isConflict.current = true;
        if (mountedRef.current) setSaveStatus('conflict');
        toast.error('This note was edited elsewhere — please reload to see the latest version.', {
          id: 'conflict',
          duration: 10000,
        });
        return;
      }

      if (!queuedContent.current) {
        queuedContent.current = contentToSave;
      }

      failureCount.current += 1;

      if (failureCount.current >= 3) {
        if (mountedRef.current) setSaveStatus('circuit-open');
        scheduleProbe();
      } else {
        if (mountedRef.current) setSaveStatus('degraded');
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => {
          isSaving.current = false;
          if (processQueueRef.current) processQueueRef.current();
        }, 2000);
        return;
      }
    }

    isSaving.current = false;
    if (queuedContent.current) {
      processQueue();
    }
  }, [noteId, mutateAsync, setSaveStatus, scheduleProbe, scheduleIdleReset]);

  useEffect(() => {
    processQueueRef.current = processQueue;
  }, [processQueue]);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }

    if (!content || !enabled || isConflict.current || isCancelled.current) return;
    if (getHash(content) === lastSavedHash.current) return;

    queuedContent.current = content;

    const draft: LocalNoteDraft = {
      content,
      version: serverVersion.current ?? 0,
      updatedAt: Date.now(),
    };
    set(`note-${noteId}`, draft)
      .then(() => {
        if (mountedRef.current && failureCount.current < 3 && !isSaving.current && !isConflict.current) {
          setSaveStatus('saved-locally');
        }
      })
      .catch(err => console.error('IndexedDB save failed:', err));

    if (debounceTimer.current) clearTimeout(debounceTimer.current);

    if (!maxFlushTimer.current) {
      maxFlushTimer.current = setTimeout(() => {
        maxFlushTimer.current = null;
        if (debounceTimer.current) clearTimeout(debounceTimer.current);
        if (processQueueRef.current) processQueueRef.current();
      }, 10000);
    }

    debounceTimer.current = setTimeout(() => {
      if (maxFlushTimer.current) {
        clearTimeout(maxFlushTimer.current);
        maxFlushTimer.current = null;
      }
      if (processQueueRef.current) processQueueRef.current();
    }, 2000);

    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [content, enabled, setSaveStatus, noteId]);

  const flush = useCallback(async () => {
    if (!queuedContent.current || isConflict.current || isCancelled.current) return;
    const contentToSave = queuedContent.current;
    if (hasPendingBlobImage(contentToSave)) return;

    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    if (maxFlushTimer.current) {
      clearTimeout(maxFlushTimer.current);
      maxFlushTimer.current = null;
    }

    isSaving.current = true;
    if (mountedRef.current) setSaveStatus('saving');
    try {
      const res = await mutateAsync({
        id: noteId,
        data: { content: contentToSave, version: serverVersion.current } as any,
      });
      serverVersion.current = res.version;
      lastSavedHash.current = getHash(contentToSave);
      queuedContent.current = null;
      del(`note-${noteId}`).catch(() => {});
      if (mountedRef.current) {
        setSaveStatus('saved');
        scheduleIdleReset();
      }
    } catch (err: any) {
      if (err.response?.status === 409) {
        isConflict.current = true;
        if (mountedRef.current) setSaveStatus('conflict');
        toast.error('This note was edited elsewhere — please reload to see the latest version.', {
          id: 'conflict',
          duration: 10000,
        });
        throw err;
      }
      if (mountedRef.current) setSaveStatus('degraded');
      throw err;
    } finally {
      isSaving.current = false;
    }
  }, [noteId, mutateAsync, setSaveStatus, scheduleIdleReset]);

  const retry = useCallback(() => {
    if (isConflict.current || isCancelled.current) return;
    failureCount.current = 0;
    isSaving.current = false;
    if (probeTimer.current) {
      clearTimeout(probeTimer.current);
      probeTimer.current = null;
    }
    processQueueRef.current?.();
  }, []);

  const cancelPending = useCallback(() => {
    isCancelled.current = true;
    queuedContent.current = null;
    clearAllTimers();
    del(`note-${noteId}`).catch(() => {});
  }, [clearAllTimers, noteId]);

  useEffect(() => {
    flushRef.current = flush;
  }, [flush]);

  const blocker = useBlocker(
    useCallback(
      ({ nextLocation, currentLocation }) => {
        return (
          enabled &&
          !isCancelled.current &&
          queuedContent.current !== null &&
          !hasPendingBlobImage(queuedContent.current) &&
          !isConflict.current &&
          nextLocation.pathname !== currentLocation.pathname
        );
      },
      [enabled]
    )
  );

  useEffect(() => {
    if (blocker.state === 'blocked') {
      const toastId = toast.loading('Saving changes before leaving...');
      flush()
        .then(() => {
          toast.success('Changes saved', { id: toastId });
          blocker.proceed?.();
        })
        .catch(err => {
          console.error('Failed to save content on navigation:', err);
          toast.error('Failed to save changes. Navigating anyway...', { id: toastId });
          queuedContent.current = null;
          blocker.proceed?.();
        });
    }
  }, [blocker.state, flush]);

  useEffect(() => {
    const sendExitBeacon = (e?: BeforeUnloadEvent) => {
      if (!queuedContent.current || isConflict.current || isCancelled.current) return;
      if (hasPendingBlobImage(queuedContent.current)) return;

      const blob = new Blob(
        [JSON.stringify({ content: queuedContent.current, version: serverVersion.current })],
        { type: 'application/json' }
      );
      const beaconUrl = `${api.defaults.baseURL}/notes/${noteId}/beacon`;
      const success = navigator.sendBeacon(beaconUrl, blob);
      // Keep the versioned IDB draft intact on unload; next load compares version & content safely
      if (!success && e) {
        e.preventDefault();
        e.returnValue = '';
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden && queuedContent.current && !isConflict.current && !isCancelled.current && !isSaving.current) {
        flushRef.current?.().catch(() => {});
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', sendExitBeacon);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('beforeunload', sendExitBeacon);
    };
  }, [noteId]);

  useEffect(() => {
    return () => {
      if (
        queuedContent.current &&
        !isConflict.current &&
        !isCancelled.current &&
        !hasPendingBlobImage(queuedContent.current)
      ) {
        const contentToSave = queuedContent.current;
        const versionToSave = serverVersion.current;
        mutateAsync({
          id: noteId,
          data: { content: contentToSave, version: versionToSave } as any,
        })
          .then(() => del(`note-${noteId}`).catch(() => {}))
          .catch(err => {
            console.error('Failed to flush autosave on unmount:', err);
          });
      }
      clearAllTimers();
    };
  }, [noteId, mutateAsync, clearAllTimers]);

  return { flush, retry, cancelPending };
}
