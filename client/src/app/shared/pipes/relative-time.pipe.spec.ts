import { describe, expect, it } from 'vitest';
import { relativeTime } from './relative-time.pipe';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');

describe('relativeTime', () => {
  it('uses the largest whole unit', () => {
    const at = (ms: number) => relativeTime(NOW - ms, { lang: 'en', now: NOW });

    expect(at(3 * 60_000)).toBe('3 min. ago');
    expect(at(2 * 3600_000)).toBe('2 hr. ago');
    expect(at(24 * 3600_000)).toBe('yesterday');
    expect(at(0)).toBe('now');
  });

  it('follows the language', () => {
    expect(relativeTime(NOW - 3 * 60_000, { lang: 'ru', now: NOW })).toBe(
      '3 мин. назад'
    );
  });
});
