import { FOOD_SAFETY_DISCLAIMER } from '@foodrescue/contracts';
import { describe, expect, it } from 'vitest';

describe('@foodrescue/web stub', () => {
  it('references shared food-safety disclaimer contract', () => {
    expect(FOOD_SAFETY_DISCLAIMER).toContain('Coordination platform only');
  });
});
