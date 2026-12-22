import { FOOD_SAFETY_DISCLAIMER } from '@foodrescue/contracts';
import { cn } from '@foodrescue/ui';

export function App() {
  return (
    <main className={cn('min-h-screen p-6 bg-[var(--color-background)] text-[var(--color-foreground)]')}>
      <h1 className="text-2xl font-bold">FoodRescue</h1>
      <p className="mt-2 text-sm text-[var(--color-muted-foreground)]">{FOOD_SAFETY_DISCLAIMER}</p>
    </main>
  );
}
