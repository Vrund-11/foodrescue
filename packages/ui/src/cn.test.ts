import { describe, expect, it } from 'vitest';
import { cn } from './cn.js';

describe('@foodrescue/ui', () => {
  it('merges conflicting tailwind classes cleanly', () => {
    const isHidden = process.env.VITEST === 'never';
    expect(cn('px-2 py-1 text-sm', 'px-4', isHidden && 'hidden')).toBe('py-1 text-sm px-4');
  });
});
