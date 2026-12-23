import { cn } from '@foodrescue/ui';
import { AlertTriangle, Ban, Clock, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { computeExpiryStatus, type ExpiryTier } from '../lib/expiry.js';

interface ExpiryBadgeProps {
  expiresAt: string;
  compact?: boolean;
  className?: string;
}

const TIER_STYLES: Record<ExpiryTier, string> = {
  healthy: 'bg-slate-100 text-slate-800 border-slate-300',
  urgent: 'bg-amber-50 text-amber-900 border-amber-400',
  critical: 'bg-red-50 text-red-900 border-red-400',
  expired: 'bg-slate-900 text-white border-slate-900',
};

export function ExpiryBadge({ expiresAt, compact = false, className }: ExpiryBadgeProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const status = computeExpiryStatus(expiresAt, nowMs);
  const prevTierRef = useRef<ExpiryTier>(status.tier);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const prev = prevTierRef.current;
    if (prev !== status.tier && (status.tier === 'critical' || status.tier === 'expired')) {
      setAnnouncement(`Listing status changed: ${status.label}`);
    }
    prevTierRef.current = status.tier;
  }, [status.tier, status.label]);

  const Icon =
    status.tier === 'expired'
      ? Ban
      : status.tier === 'critical'
        ? ShieldAlert
        : status.tier === 'urgent'
          ? AlertTriangle
          : Clock;

  return (
    <>
      <span
        aria-live="off"
        className={cn(
          'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold tabular-nums',
          TIER_STYLES[status.tier],
          className,
        )}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{compact ? status.shortLabel : status.label}</span>
      </span>
      {announcement ? (
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
      ) : null}
    </>
  );
}
