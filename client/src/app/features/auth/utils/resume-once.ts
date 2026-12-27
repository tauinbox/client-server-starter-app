import { effect, untracked, type Signal } from '@angular/core';

/**
 * Sends the change that a provider round trip confirmed. The page names it in
 * `target` on the load after the trip: the first value runs `send`, and a later
 * one does nothing. Call it in an injection context.
 */
export function resumeOnce<T>(
  target: Signal<T | null | false>,
  send: (target: T) => void
): void {
  const ref = effect(() => {
    const value = target();

    if (!value) return;

    ref.destroy();
    untracked(() => send(value));
  });
}
