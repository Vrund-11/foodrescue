import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { API_BASE, attemptSessionRefresh } from './api.js';
import { useAuth } from './auth.js';

export type SseStatus = 'idle' | 'connecting' | 'live' | 'reconnecting';

interface SseContextValue {
  status: SseStatus;
  lastEventAt: string | null;
}

const SseContext = createContext<SseContextValue>({ status: 'idle', lastEventAt: null });

export function SseProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<SseStatus>('idle');
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const lastEventIdRef = useRef<string | null>(null);

  useEffect(() => {
    lastEventIdRef.current = null;
  }, [session?.activeOrganisationId, session?.user.id]);

  useEffect(() => {
    if (!session) {
      setStatus('idle');
      lastEventIdRef.current = null;
      return;
    }

    let cancelled = false;
    let currentSource: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const markLive = (evt?: Event) => {
      if (evt && 'lastEventId' in evt) {
        const msgEvt = evt as MessageEvent;
        if (typeof msgEvt.lastEventId === 'string' && msgEvt.lastEventId.length > 0) {
          lastEventIdRef.current = msgEvt.lastEventId;
        }
      }
      setStatus('live');
      setLastEventAt(new Date().toISOString());
    };

    const invalidateListings = (evt: Event) => {
      markLive(evt);
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
      void queryClient.invalidateQueries({ queryKey: ['listing'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['reservations'] });
    };

    const invalidateTasks = (evt: Event) => {
      markLive(evt);
      void queryClient.invalidateQueries({ queryKey: ['pickup-tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['pickup-task'] });
      void queryClient.invalidateQueries({ queryKey: ['pickup-task-proofs'] });
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
      void queryClient.invalidateQueries({ queryKey: ['listing'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    };

    const invalidateDashboard = (evt: Event) => {
      markLive(evt);
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };

    const handleSnapshotRequired = (evt: Event) => {
      markLive(evt);
      void queryClient.invalidateQueries();
    };

    const connect = () => {
      if (cancelled) return;
      setStatus('connecting');
      const qs = lastEventIdRef.current
        ? `?lastEventId=${encodeURIComponent(lastEventIdRef.current)}`
        : '';
      const source = new EventSource(`${API_BASE}/events/stream${qs}`, {
        withCredentials: true,
      });
      currentSource = source;

      source.onopen = () => {
        if (!cancelled) {
          markLive();
        }
      };

      source.onerror = () => {
        if (cancelled) return;
        setStatus('reconnecting');
        source.close();
        if (currentSource === source) {
          currentSource = null;
        }
        void attemptSessionRefresh().then((refreshed) => {
          if (cancelled) return;
          reconnectTimer = setTimeout(() => {
            connect();
          }, refreshed ? 1000 : 5000);
        });
      };

      source.addEventListener('listing.updated', invalidateListings);
      source.addEventListener('listing.expiring_soon', invalidateListings);
      source.addEventListener('reservation.created', invalidateListings);
      source.addEventListener('reservation.cancelled', invalidateListings);
      source.addEventListener('task.assigned', invalidateTasks);
      source.addEventListener('task.accepted', invalidateTasks);
      source.addEventListener('task.reassigned', invalidateTasks);
      source.addEventListener('task.status_changed', invalidateTasks);
      source.addEventListener('dashboard.counters_dirty', invalidateDashboard);
      source.addEventListener('snapshot_required', handleSnapshotRequired);
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (currentSource) currentSource.close();
    };
  }, [session?.activeOrganisationId, session?.user.id, queryClient]);

  const value = useMemo(() => ({ status, lastEventAt }), [status, lastEventAt]);

  return <SseContext.Provider value={value}>{children}</SseContext.Provider>;
}

export function useSse(): SseContextValue {
  return useContext(SseContext);
}
