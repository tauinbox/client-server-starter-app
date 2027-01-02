import type { Signal } from '@angular/core';
import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal
} from '@angular/core';
import { DOCUMENT } from '@angular/common';

export type ShortcutDef = {
  key: string;
  label: string;
  group: string;
};

type StackEntry = {
  def: ShortcutDef;
  handler: () => void;
};

const INPUT_LIKE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const SAVE_KEYS = new Set(['ctrl+s', 'cmd+s']);

@Injectable({
  providedIn: 'root'
})
export class KeyboardShortcutsService {
  readonly #document = inject(DOCUMENT);
  readonly #destroyRef = inject(DestroyRef);

  readonly isMac: boolean = /Mac|iPhone|iPad|iPod/.test(
    this.#document.defaultView?.navigator.platform ?? ''
  );

  readonly #stacks = new Map<string, StackEntry[]>();
  readonly #revision = signal(0);

  readonly shortcuts: Signal<ShortcutDef[]> = computed(() => {
    this.#revision();
    const result: ShortcutDef[] = [];

    for (const stack of this.#stacks.values()) {
      const top = stack.at(-1)?.def;

      // Entries with an empty label are blocking no-ops; exclude them from help.
      if (top?.label) {
        result.push(top);
      }
    }

    return result;
  });

  constructor() {
    const listener = (event: KeyboardEvent) => this.#onKeydown(event);

    this.#document.addEventListener('keydown', listener);
    this.#destroyRef.onDestroy(() =>
      this.#document.removeEventListener('keydown', listener)
    );
  }

  register(
    { key, label, group }: ShortcutDef,
    handler: () => void
  ): () => void {
    const def: ShortcutDef = { key, label, group };
    const entry: StackEntry = { def, handler };

    if (!this.#stacks.has(key)) {
      this.#stacks.set(key, []);
    }

    this.#stacks.get(key)!.push(entry);
    this.#revision.update((v) => v + 1);

    return () => {
      const stack = this.#stacks.get(key);

      if (!stack) return;

      const idx = stack.lastIndexOf(entry);

      if (idx !== -1) {
        stack.splice(idx, 1);
      }

      if (stack.length === 0) {
        this.#stacks.delete(key);
      }

      this.#revision.update((v) => v + 1);
    };
  }

  /**
   * Registers a "save" shortcut using the platform-appropriate modifier:
   * Cmd+S on Mac, Ctrl+S on Windows/Linux.
   */
  registerSave(label: string, group: string, handler: () => void): () => void {
    return this.register(
      { key: this.isMac ? 'cmd+s' : 'ctrl+s', label, group },
      handler
    );
  }

  #onKeydown(event: KeyboardEvent): void {
    // A browser can send a plain `Event` with no `key`, for example on autofill.
    if (!event.key) return;

    const key = this.#normalise(event);
    const isInputTarget = this.#isInputTarget(event);

    if (isInputTarget && !SAVE_KEYS.has(key)) {
      return;
    }

    const top = this.#stacks.get(key)?.at(-1);

    if (!top) return;

    event.preventDefault();
    top.handler();
  }

  #normalise(event: KeyboardEvent): string {
    const parts: string[] = [];

    if (event.ctrlKey) parts.push('ctrl');

    if (event.metaKey) parts.push('cmd');

    if (event.shiftKey && event.key !== '?') parts.push('shift');

    if (event.altKey) parts.push('alt');

    parts.push(this.#shortcutKey(event));

    return parts.join('+');
  }

  /**
   * The name of the pressed key in a shortcut. A non-Latin layout (Russian, for
   * example) has its own letter in `key`, so there `code` gives the Latin one.
   */
  #shortcutKey({ key, code }: KeyboardEvent): string {
    const letter = /^Key([A-Z])$/.exec(code)?.[1];

    // A Latin letter stays: Dvorak, for example, has "o" at the code `KeyS`.
    if (letter && /^(?!\p{Script=Latin})\p{L}$/u.test(key)) {
      return letter.toLowerCase();
    }

    // Not the code alone: a German layout has "-" (zoom out) at this code.
    if (code === 'Slash' && key === '.') return '/';

    return key.toLowerCase();
  }

  #isInputTarget(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;

    if (!target) return false;

    return INPUT_LIKE_TAGS.has(target.tagName) || target.isContentEditable;
  }
}
