import { describe, expect, it } from 'vitest';
import { positionBetween } from '../src/ordering';

describe('fractional ordering', () => {
  it('starts with a middle position', () => {
    expect(positionBetween(null, null)).toBe('V');
  });

  it('always returns something strictly between its neighbours', () => {
    const a = positionBetween(null, null);
    const before = positionBetween(null, a);
    const after = positionBetween(a, null);
    expect(before < a).toBe(true);
    expect(after > a).toBe(true);
    const mid = positionBetween(a, after);
    expect(a < mid && mid < after).toBe(true);
  });

  it('never ends in the zero digit (that would leave no room later)', () => {
    let list: string[] = [];
    for (let i = 0; i < 300; i++) {
      const at = Math.floor(Math.random() * (list.length + 1));
      const pos = positionBetween(list[at - 1] ?? null, list[at] ?? null);
      expect(pos.endsWith('0')).toBe(false);
      list.splice(at, 0, pos);
    }
  });

  it('keeps a strictly increasing order after thousands of random inserts', () => {
    const list: string[] = [];
    for (let i = 0; i < 3000; i++) {
      const at = Math.floor(Math.random() * (list.length + 1));
      list.splice(at, 0, positionBetween(list[at - 1] ?? null, list[at] ?? null));
    }
    for (let i = 1; i < list.length; i++) expect(list[i - 1] < list[i]).toBe(true);
  });

  it('survives repeatedly inserting at the same spot (worst case)', () => {
    // Always squeezing in right after the first item, 500 times.
    const first = positionBetween(null, null);
    let next = positionBetween(first, null);
    for (let i = 0; i < 500; i++) {
      const mid = positionBetween(first, next);
      expect(first < mid && mid < next).toBe(true);
      next = mid;
    }
    // Always inserting at the very top, 500 times.
    let top = first;
    for (let i = 0; i < 500; i++) {
      const p = positionBetween(null, top);
      expect(p < top).toBe(true);
      top = p;
    }
  });

  it('refuses to order between two equal or reversed positions', () => {
    expect(() => positionBetween('V', 'V')).toThrow();
    expect(() => positionBetween('W', 'V')).toThrow();
  });
});
