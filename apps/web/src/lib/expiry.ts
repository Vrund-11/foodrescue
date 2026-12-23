export type ExpiryTier = 'healthy' | 'urgent' | 'critical' | 'expired';

export interface ExpiryStatus {
  tier: ExpiryTier;
  minutesRemaining: number;
  label: string;
  shortLabel: string;
  isExpired: boolean;
}

/**
 * Computes expiry urgency tier and explicit countdown label from an ISO timestamp.
 * Thresholds match SCREENS-AND-FLOWS.md §1:
 * - <= 0m: expired
 * - < 60m: critical
 * - 60m..180m: urgent
 * - > 180m: healthy
 */
export function computeExpiryStatus(expiresAtIso: string, nowMs: number = Date.now()): ExpiryStatus {
  const targetMs = new Date(expiresAtIso).getTime();
  if (Number.isNaN(targetMs)) {
    return {
      tier: 'expired',
      minutesRemaining: 0,
      label: 'Expired',
      shortLabel: 'Expired',
      isExpired: true,
    };
  }

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return {
      tier: 'expired',
      minutesRemaining: 0,
      label: 'Expired',
      shortLabel: 'Expired',
      isExpired: true,
    };
  }

  const totalMinutes = Math.max(1, Math.ceil(diffMs / 60_000));
  const formatted = formatDurationMinutes(totalMinutes);

  if (totalMinutes < 60) {
    return {
      tier: 'critical',
      minutesRemaining: totalMinutes,
      label: `Critical · ${formatted} left`,
      shortLabel: `${formatted} left`,
      isExpired: false,
    };
  }

  if (totalMinutes <= 180) {
    return {
      tier: 'urgent',
      minutesRemaining: totalMinutes,
      label: `Urgent · ${formatted} left`,
      shortLabel: `${formatted} left`,
      isExpired: false,
    };
  }

  return {
    tier: 'healthy',
    minutesRemaining: totalMinutes,
    label: `Expires in ${formatted}`,
    shortLabel: `${formatted} left`,
    isExpired: false,
  };
}

export function formatDurationMinutes(totalMinutes: number): string {
  if (totalMinutes <= 0) return '0m';
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const mins = totalMinutes % 60;

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${mins}m`;
}
