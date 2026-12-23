import type { FoodUnit } from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';
import { Scale, Utensils } from 'lucide-react';
import { formatQuantity } from '../lib/format.js';

interface QuantityDisplayProps {
  quantity: number;
  unit: FoodUnit;
  estimatedMeals: number | null;
  layout?: 'inline' | 'stacked';
  className?: string;
}

/**
 * Renders physical quantity + unit strictly separate from nullable donor-provided estimatedMeals.
 * Never auto-converts weight/containers into meal counts.
 */
export function QuantityDisplay({
  quantity,
  unit,
  estimatedMeals,
  layout = 'inline',
  className,
}: QuantityDisplayProps) {
  return (
    <div
      className={cn(
        layout === 'stacked' ? 'flex flex-col gap-1' : 'flex flex-wrap items-center gap-3',
        className,
      )}
    >
      <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900 tabular-nums">
        <Scale className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
        <span>{formatQuantity(quantity, unit)}</span>
      </span>

      <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 tabular-nums">
        <Utensils className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
        {estimatedMeals !== null ? (
          <span>Donor est.: {estimatedMeals} meals</span>
        ) : (
          <span>Meal estimate not provided</span>
        )}
      </span>
    </div>
  );
}
