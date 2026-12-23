import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { API_BASE } from './api.js';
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

  useEffect(() => {
    if (!session) {
      setStatus('idle');
      return;
    }

    setStatus('connecting');
    const source = new EventSource(`${API_BASE}/events/stream`, { withCredentials: true });

    const markLive = () => {
      setStatus('live');
      setLastEventAt(new Date().toISOString());
    };

    source.onopen = () => {
      markLive();
    };

    source.onerror = () => {
      setStatus('reconnecting');
    };

    const invalidateListings = () => {
      markLive();
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
      void queryClient.invalidateQueries({ queryKey: ['listing'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    };

    const invalidateTasks = () => {
      markLive();
      void queryClient.invalidateQueries({ queryKey: ['pickup-tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['listings'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    };

    const invalidateDashboard = () => {
      markLive();
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };

    const handleSnapshotRequired = () => {
      markLive();
      void queryClient.invalidateQueries();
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

    return () => {
      source.close();
    };
  }, [session?.activeOrganisationId, session?.user.id, queryClient]);

  const value = useMemo(() => ({ status, lastEventAt }), [status, lastEventAt]);

  return <SseContext.Provider value={value}>{children}</SseContext.Provider>;
}

export function useSse(): SseContextValue {
  return useContext(SseContext);
}
