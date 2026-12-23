import type { Allergen } from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { formatAllergen } from '../lib/format.js';

interface AllergenChipsProps {
  allergens: readonly Allergen[];
  allergensNoneConfirmed: boolean;
  allergenOtherText?: string | null;
  className?: string;
}

export function AllergenChips({
  allergens,
  allergensNoneConfirmed,
  allergenOtherText,
  className,
}: AllergenChipsProps) {
  if (allergens.length === 0 && allergensNoneConfirmed) {
    return (
      <div className={cn('inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-900', className)}>
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>No known listed allergens (donor confirmed)</span>
      </div>
    );
  }

  if (allergens.length === 0 && !allergensNoneConfirmed) {
    return (
      <div className={cn('inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-900', className)}>
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Allergen info missing — cannot publish or reserve</span>
      </div>
    );
  }

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)} aria-label="Declared allergens">
      {allergens.map((allergen) => {
        const label =
          allergen === 'other' && allergenOtherText
            ? `Other: ${allergenOtherText}`
            : formatAllergen(allergen);
        return (
          <span
            key={allergen}
            className="inline-flex items-center gap-1 rounded-md border border-amber-400 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-950"
          >
            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-700" aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      })}
    </div>
  );
}
