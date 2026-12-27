import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  CLIENT_ERROR_LIMITS,
  type ErrorBreadcrumbKind
} from '@app/shared/constants';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { readEventPayload } from '../../../utils/error-event-view';
import { auditLogLink } from '../../../utils/audit-log-link';

const KIND_ICONS: Record<ErrorBreadcrumbKind, string> = {
  navigation: 'route',
  http: 'swap_horiz',
  click: 'touch_app'
};

/** The Actions tab: the steps of the user before a client error, oldest first. */
@Component({
  selector: 'nxs-error-event-actions',
  imports: [
    RouterLink,
    LocalizedDatePipe,
    MatIcon,
    MatProgressSpinner,
    ListEmptyComponent,
    TranslocoDirective
  ],
  templateUrl: './error-event-actions.component.html',
  styleUrl: './error-event-actions.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorEventActionsComponent {
  readonly #store = inject(ErrorIssueStore);

  readonly loading = this.#store.eventLoading;
  readonly failed = this.#store.eventFailed;
  protected readonly retry = this.#store.retryEvent;
  readonly breadcrumbs = computed(() => {
    const event = this.#store.event();

    return event ? readEventPayload(event.payload).breadcrumbs : [];
  });

  protected readonly maxActions = CLIENT_ERROR_LIMITS.breadcrumbs;
  protected readonly kindIcons = KIND_ICONS;
  protected readonly auditLogLink = auditLogLink;
}
