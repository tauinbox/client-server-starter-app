import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { resumeOnce } from './resume-once';

describe('resumeOnce', () => {
  it('sends the first value and no later one', () => {
    const target = signal<string | null>(null);
    const send = vi.fn();

    TestBed.runInInjectionContext(() => resumeOnce(target, send));
    TestBed.tick();
    expect(send).not.toHaveBeenCalled();

    target.set('first');
    TestBed.tick();
    target.set('second');
    TestBed.tick();

    expect(send).toHaveBeenCalledExactlyOnceWith('first');
  });
});
