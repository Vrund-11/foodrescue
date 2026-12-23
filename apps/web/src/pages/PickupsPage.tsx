import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Clock, Truck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiErrorBanner } from '../components/ApiErrorBanner.js';
import { ExpiryBadge } from '../components/ExpiryBadge.js';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.js';
import { formatDateTimeShort, formatPickupStatus } from '../lib/format.js';
import type { PickupTaskDto } from '../types/api.js';

export default function PickupsPage() {
  const { session } = useAuth();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['pickup-tasks', session?.activeOrganisationId],
    queryFn: () => api.listVolunteerPickupTasks(),
    enabled: Boolean(session),
  });

  const tasks = data?.data ?? [];
  const activeTasks = tasks.filter((t) =>
    ['assigned', 'accepted', 'arrived', 'collected'].includes(t.status),
  );
  const pastTasks = tasks.filter((t) => !activeTasks.includes(t));

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-950">Pickup Queue</h1>
        <p className="mt-1 text-sm text-slate-600">
          Mobile handoff queue with live accept deadlines and photo proof upload.
        </p>
      </div>

      {error ? <ApiErrorBanner error={error} onRetry={() => void refetch()} /> : null}

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2].map((i) => (
            <div key={i} className="h-32 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : activeTasks.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <Truck className="mx-auto h-8 w-8 text-[#2563EB]" aria-hidden="true" />
          <p className="mt-3 text-base font-semibold text-slate-900">No active pickup tasks</p>
          <p className="mt-1 text-sm text-slate-600">
            Update your weekly availability so coordinators can assign nearby pickups.
          </p>
          <Link
            to="/availability"
            className="mt-4 inline-flex min-h-[48px] items-center justify-center rounded-lg bg-[#2563EB] px-5 py-2.5 text-sm font-bold text-white"
          >
            Set Availability
          </Link>
        </div>
      ) : (
        <section className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">
            Active &amp; Pending Offers ({activeTasks.length})
          </h2>
          {activeTasks.map((task: PickupTaskDto) => (
            <article
              key={task.id}
              className="rounded-xl border border-[#BFDBFE] bg-white p-4 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="inline-block rounded bg-[#EFF6FF] px-2 py-0.5 text-xs font-bold text-[#1E40AF]">
                    {formatPickupStatus(task.status)}
                  </span>
                  <h3 className="mt-1.5 text-base font-bold text-slate-950">
                    {task.listing?.title ?? `Pickup #${task.id.slice(0, 8)}`}
                  </h3>
                </div>
                {task.status === 'assigned' ? (
                  <ExpiryBadge expiresAt={task.acceptDeadlineAt} />
                ) : null}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-[#2563EB]" aria-hidden="true" />
                  Window: {formatDateTimeShort(task.pickupWindowStart)} –{' '}
                  {formatDateTimeShort(task.pickupWindowEnd)}
                </span>
              </div>

              <Link
                to={`/pickups/${task.id}`}
                className="mt-4 flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#EA580C] px-4 py-3 text-sm font-bold text-black hover:opacity-90"
              >
                <span>Open Stepper</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </article>
          ))}
        </section>
      )}

      {pastTasks.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">
            Completed &amp; Past Tasks
          </h2>
          {pastTasks.map((task) => (
            <Link
              key={task.id}
              to={`/pickups/${task.id}`}
              className="flex min-h-[56px] items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm hover:border-[#2563EB]"
            >
              <div>
                <p className="font-semibold text-slate-900">
                  {task.listing?.title ?? `Task #${task.id.slice(0, 8)}`}
                </p>
                <p className="text-xs text-slate-500 tabular-nums">
                  {formatDateTimeShort(task.assignedAt)}
                </p>
              </div>
              <span className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                {formatPickupStatus(task.status)}
              </span>
            </Link>
          ))}
        </section>
      ) : null}
    </div>
  );
}
