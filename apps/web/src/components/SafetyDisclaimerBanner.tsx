import { FOOD_SAFETY_DISCLAIMER } from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';
import { Info } from 'lucide-react';

interface SafetyDisclaimerBannerProps {
  compact?: boolean;
  className?: string;
}

export function SafetyDisclaimerBanner({ compact = false, className }: SafetyDisclaimerBannerProps) {
  return (
    <div
      role="note"
      className={cn(
        'flex items-start gap-2.5 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-2.5 text-slate-800',
        className,
      )}
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#2563EB]" aria-hidden="true" />
      <div className="text-xs leading-relaxed">
        <p className="font-semibold text-slate-900">
          Coordination platform only — not a food-safety certification
        </p>
        {!compact ? (
          <p className="mt-0.5 text-slate-700">
            {FOOD_SAFETY_DISCLAIMER} Donors disclose handling &amp; allergens; recipients inspect food
            at handoff.
          </p>
        ) : null}
      </div>
    </div>
  );
}
