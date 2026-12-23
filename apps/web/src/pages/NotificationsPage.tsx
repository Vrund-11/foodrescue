import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatDateTimeShort } from '../lib/format.js';
import type { NotificationDto } from '../types/api.js';

function resolveResourceHref(item: NotificationDto): string | null {
  if (!item.resourceId || !item.resourceType) return null;
  if (item.resourceType === 'food_listing' || item.resourceType === 'listing') {
    return `/listings/${item.resourceId}`;
  }
  if (item.resourceType === 'reservation') {
    return '/listings';
  }
  if (item.resourceType === 'pickup_task' || item.resourceType === 'pickup') {
    return `/pickups/${item.resourceId}`;
  }
  return null;
}

export default function NotificationsPage() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [extraItems, setExtraItems] = useState<NotificationDto[]>([]);

  const notifQuery = useQuery({
    queryKey: ['notifications', 'list', session?.activeOrganisationId, unreadOnly, cursor],
    queryFn: () => api.listNotifications(unreadOnly, cursor),
    enabled: Boolean(session),
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => api.markNotificationRead(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const items = cursor ? [...extraItems, ...(notifQuery.data?.data ?? [])] : (notifQuery.data?.data ?? []);

  const handleLoadMore = () => {
    if (!notifQuery.data?.nextCursor) return;
    setExtraItems(items);
    setCursor(notifQuery.data.nextCursor);
  };

  const handleToggleUnread = (nextUnread: boolean) => {
    setUnreadOnly(nextUnread);
    setCursor(undefined);
    setExtraItems([]);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-950">
            <Bell className="h-6 w-6 text-[#2563EB]" aria-hidden="true" />
            <span>Notifications</span>
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Real-time reservation, pickup offer, and expiry alerts.
          </p>
        </div>

        <label className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => handleToggleUnread(e.target.checked)}
            className="h-4 w-4 accent-[#2563EB]"
          />
          <span>Unread only</span>
        </label>
      </div>

      {notifQuery.error ? (
        <ApiErrorBanner error={notifQuery.error} onRetry={() => void notifQuery.refetch()} />
      ) : null}

      {notifQuery.isLoading && items.length === 0 ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-white" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
          {unreadOnly ? 'All caught up — no unread notifications.' : 'No notifications yet.'}
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const href = resolveResourceHref(item);
            const isUnread = !item.readAt;
            return (
              <li
                key={item.id}
                className={`rounded-xl border p-4 shadow-sm ${
                  isUnread
                    ? 'border-[#BFDBFE] bg-[#EFF6FF]/60'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      {isUnread ? (
                        <span className="h-2 w-2 rounded-full bg-[#EA580C]" aria-hidden="true" />
                      ) : null}
                      <h2 className="text-sm font-bold text-slate-950">{item.title}</h2>
                    </div>
                    <p className="text-sm text-slate-700">{item.body}</p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {formatDateTimeShort(item.createdAt)} · {item.eventType}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {href ? (
                      <Link
                        to={href}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[#2563EB] bg-white px-3 py-1.5 text-xs font-semibold text-[#2563EB] hover:bg-[#EFF6FF]"
                      >
                        <span>Open</span>
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    ) : null}

                    {isUnread ? (
                      <button
                        type="button"
                        disabled={markReadMutation.isPending}
                        onClick={() => markReadMutation.mutate(item.id)}
                        className="inline-flex min-h-[38px] items-center gap-1 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-95"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Mark read</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {notifQuery.data?.hasMore && notifQuery.data.nextCursor ? (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={handleLoadMore}
            className="min-h-[44px] rounded-lg border-2 border-[#2563EB] px-5 py-2 text-xs font-bold text-[#2563EB] hover:bg-[#EFF6FF]"
          >
            Load older notifications
          </button>
        </div>
      ) : null}
    </div>
  );
}
