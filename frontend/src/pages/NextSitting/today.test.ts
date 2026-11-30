import { describe, expect, it } from 'vitest';
import { localTime, localTimeSeconds } from './today';

describe('today', () => {
  it('stamps a Sitting sheet step to the second and a Sitting result to the minute (FEAT-75)', () => {
    const t = new Date(2026, 11, 1, 3, 7, 9);
    expect(localTimeSeconds(t)).toBe('03:07:09');
    expect(localTime(t)).toBe('03:07');
  });
});
