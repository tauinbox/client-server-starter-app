import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslocoDirective } from '@jsverse/transloco';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { contextGroups } from '../../../utils/error-event-view';
import { auditLogLink } from '../../../utils/audit-log-link';

/** The Context tab: the event fields, then the stored context in groups. */
@Component({
  selector: 'nxs-error-event-context',
  imports: [
    RouterLink,
    LocalizedDatePipe,
    MatProgressSpinner,
    ListEmptyComponent,
    TranslocoDirective
  ],
  templateUrl: './error-event-context.component.html',
  styleUrl: './error-event-context.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorEventContextComponent {
  readonly #store = inject(ErrorIssueStore);

  readonly loading = this.#store.eventLoading;
  readonly failed = this.#store.eventFailed;
  protected readonly retry = this.#store.retryEvent;
  readonly event = this.#store.event;
  readonly groups = computed(() => {
    const event = this.event();

    return event ? contextGroups(event.payload) : [];
  });

  protected readonly auditLogLink = auditLogLink;
}
