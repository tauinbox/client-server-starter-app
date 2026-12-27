import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  MatButtonToggle,
  MatButtonToggleGroup
} from '@angular/material/button-toggle';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslocoDirective } from '@jsverse/transloco';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import {
  foldFrames,
  frameLocation,
  libraryNames,
  readEventPayload
} from '../../../utils/error-event-view';

export type StackMode = 'app' | 'all' | 'raw';

/**
 * The Stack tab. "Application code" shows the application frames and one line
 * for each run of library frames; "Full stack" shows each frame; "Raw text"
 * shows the stack as it was stored.
 */
@Component({
  selector: 'nxs-error-event-stack',
  imports: [
    NgTemplateOutlet,
    MatButtonToggleGroup,
    MatButtonToggle,
    MatIcon,
    MatProgressSpinner,
    ListEmptyComponent,
    TranslocoDirective
  ],
  templateUrl: './error-event-stack.component.html',
  styleUrl: './error-event-stack.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorEventStackComponent {
  readonly #store = inject(ErrorIssueStore);

  readonly loading = this.#store.eventLoading;
  readonly failed = this.#store.eventFailed;
  protected readonly retry = this.#store.retryEvent;
  readonly issue = this.#store.issue;
  readonly payload = computed(() => {
    const event = this.#store.event();

    return event ? readEventPayload(event.payload) : null;
  });

  readonly frames = computed(() => this.payload()?.frames ?? []);
  readonly groups = computed(() => foldFrames(this.frames()));
  /** The stored text, or the frames as text for a client event. */
  readonly rawText = computed(() => {
    const payload = this.payload();

    if (!payload) return '';

    return (
      payload.stack ??
      this.frames()
        .map(
          (frame) =>
            `    at ${frame.function ?? '<anonymous>'} (${frameLocation(frame)})`
        )
        .join('\n')
    );
  });

  /** The release of the event when a source map gave its frames, else null. */
  readonly sourceMapRelease = computed(() =>
    this.frames().some(({ source }) => source)
      ? (this.#store.event()?.release ?? null)
      : null
  );

  readonly mode = signal<StackMode>('app');

  /** The frames whose source lines are open; the first application frame starts open. */
  readonly #toggled = signal<ReadonlySet<number>>(new Set());
  readonly #firstAppFrame = computed(() =>
    this.frames().findIndex((frame) => frame.inApp)
  );

  protected readonly frameLocation = frameLocation;
  protected readonly libraryNames = libraryNames;

  /** The index of a frame in `frames()`, which the open state uses. */
  indexOf(frame: unknown): number {
    return this.frames().findIndex((item) => item === frame);
  }

  isOpen(index: number): boolean {
    return this.#toggled().has(index) !== (index === this.#firstAppFrame());
  }

  toggle(index: number): void {
    this.#toggled.update((toggled) => {
      const next = new Set(toggled);

      if (!next.delete(index)) next.add(index);

      return next;
    });
  }
}
