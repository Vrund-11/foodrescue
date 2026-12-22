import { describe, expect, it } from 'vitest';
import { WORKER_QUEUES } from './index.js';

describe('@foodrescue/worker stub', () => {
  it('declares all 7 canonical queues', () => {
    expect(WORKER_QUEUES).toHaveLength(7);
    expect(WORKER_QUEUES).toContain('outbox-relay');
    expect(WORKER_QUEUES).toContain('expiry');
  });
});
