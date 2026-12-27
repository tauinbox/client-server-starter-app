import type { OnChanges } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input
} from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';
import {
  ActivatedRoute,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet
} from '@angular/router';
import { MatCard, MatCardContent } from '@angular/material/card';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTabLink, MatTabNav, MatTabNavPanel } from '@angular/material/tabs';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslocoDirective } from '@jsverse/transloco';
import type { ErrorIssueStatus } from '@app/shared/constants';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { RelativeTimePipe } from '@shared/pipes/relative-time.pipe';
import { NotifyService } from '@core/services/notify.service';
import { RequirePermissionsDirective } from '@features/auth/directives/require-permissions.directive';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { issueMarkdown } from '../../../utils/error-issue-markdown';
import { shortId } from '../../../utils/error-event-view';
import { ErrorIssueSummaryComponent } from '../error-issue-summary/error-issue-summary.component';

/** The tabs of the issue page, each a child route. */
export const ERROR_ISSUE_TABS = [
  { path: 'stack', label: 'admin.errorTracking.issue.tabStack' },
  { path: 'actions', label: 'admin.errorTracking.issue.tabActions' },
  { path: 'context', label: 'admin.errorTracking.issue.tabContext' },
  { path: 'events', label: 'admin.errorTracking.issue.tabEvents' }
] as const;

/**
 * One error issue: its counts, its status actions, and the event
 * that `?event=` names (the latest one without it) in the tabs.
 */
@Component({
  selector: 'nxs-error-issue-page',
  imports: [
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    LocalizedDatePipe,
    RelativeTimePipe,
    MatCard,
    MatCardContent,
    MatButton,
    MatIconButton,
    MatIcon,
    MatProgressSpinner,
    MatTabNav,
    MatTabLink,
    MatTabNavPanel,
    MatTooltip,
    RequirePermissionsDirective,
    TranslocoDirective,
    ErrorIssueSummaryComponent
  ],
  templateUrl: './error-issue-page.component.html',
  styleUrl: './error-issue-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorIssuePageComponent implements OnChanges {
  readonly #store = inject(ErrorIssueStore);
  readonly #clipboard = inject(Clipboard);
  readonly #notify = inject(NotifyService);
  readonly #router = inject(Router);
  readonly #route = inject(ActivatedRoute);

  /** The issue id of the route. */
  readonly id = input.required<string>();
  /** The `?event=` query param. */
  readonly event = input<string | undefined>();

  readonly tabs = ERROR_ISSUE_TABS;
  readonly loadedIssue = this.#store.issue;
  readonly loading = this.#store.issueLoading;
  readonly shownEvent = this.#store.event;
  readonly eventLoading = this.#store.eventLoading;
  readonly eventFailed = this.#store.eventFailed;
  readonly neighbors = this.#store.neighbors;
  readonly pendingStatus = this.#store.pendingStatus;
  readonly showsLatest = computed(() => !this.event());
  readonly loadFailure = computed(() => {
    const status = this.#store.issueError();

    if (status === null) return null;

    return status === 404 ? 'notFound' : 'failed';
  });

  protected readonly shortId = shortId;

  // Runs before the tabs of the outlet are created, so the event list of the
  // page reads the issue id of this route.
  ngOnChanges(): void {
    this.#store.open(this.id(), this.event() ?? null);
  }

  retry(): void {
    this.#store.reset();
    this.ngOnChanges();
  }

  setStatus(status: ErrorIssueStatus): void {
    this.#store.setStatus(status);
  }

  /** Opens a neighbor of the shown event in the current tab. */
  showEvent(eventId: string | null | undefined): void {
    // A button with `disabledInteractive` still sends its clicks.
    if (!eventId) return;

    void this.#router.navigate([], {
      relativeTo: this.#route,
      queryParams: { event: eventId },
      queryParamsHandling: 'merge'
    });
  }

  copyMarkdown(): void {
    const issue = this.loadedIssue();

    if (!issue) return;

    const copied = this.#clipboard.copy(
      issueMarkdown(issue, this.#store.event())
    );

    if (copied) {
      this.#notify.success('admin.errorTracking.issue.successCopied');
    } else {
      this.#notify.error('admin.errorTracking.issue.errorCopyFailed');
    }
  }
}
