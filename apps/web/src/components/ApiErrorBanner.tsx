import { AlertOctagon, Check, Copy, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../lib/api.js';

interface ApiErrorBannerProps {
  error: unknown;
  onRetry?: () => void;
  retryLabel?: string;
}

function getFriendlyHeadline(err: ApiError): string {
  if (err.status === 409 && err.code === 'LISTING_ALREADY_RESERVED') {
    return 'Claimed by another organisation';
  }
  if (err.status === 410 || err.code === 'LISTING_EXPIRED') {
    return 'Listing expired';
  }
  if (err.status === 409 && err.code === 'TASK_REASSIGNED') {
    return 'Pickup task was reassigned';
  }
  if (err.status === 409) {
    return 'Conflict detected';
  }
  if (err.status === 422) {
    return 'Validation check failed';
  }
  return 'Request could not be completed';
}

export function ApiErrorBanner({ error, onRetry, retryLabel }: ApiErrorBannerProps) {
  const [copied, setCopied] = useState(false);
  if (!error) return null;

  const apiErr =
    error instanceof ApiError
      ? error
      : new ApiError({
          status: 500,
          code: 'UNKNOWN_ERROR',
          message: error instanceof Error ? error.message : 'An unexpected error occurred.',
          requestId: 'local',
        });

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(apiErr.requestId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const defaultRetryLabel =
    apiErr.status === 409 || apiErr.status === 410 ? 'Refresh list' : 'Retry';

  return (
    <div
      role="alert"
      className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-950"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertOctagon className="mt-0.5 h-5 w-5 shrink-0 text-[#DC2626]" aria-hidden="true" />
          <div>
            <p className="font-semibold">{getFriendlyHeadline(apiErr)}</p>
            <p className="mt-0.5 text-red-900">{apiErr.message}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-red-800">
              <span className="rounded border border-red-200 bg-white px-2 py-0.5 font-mono">
                {apiErr.code}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded border border-red-200 bg-white px-2 py-0.5 font-mono text-red-900 hover:bg-red-100"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-700" aria-hidden="true" />
                ) : (
                  <Copy className="h-3 w-3" aria-hidden="true" />
                )}
                <span>requestId: {apiErr.requestId.slice(0, 12)}</span>
              </button>
            </div>
          </div>
        </div>

        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-900 hover:bg-red-100"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{retryLabel ?? defaultRetryLabel}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
