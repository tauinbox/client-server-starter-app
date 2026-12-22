import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslocoDirective } from '@jsverse/transloco';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { RequirePermissionsDirective } from '@features/auth/directives/require-permissions.directive';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { auditLogLink } from '../../../utils/audit-log-link';
import {
  distributionGroups,
  issueHistory
} from '../../../utils/error-issue-summary-view';

/** Which releases, browsers and users an issue hits, and how its status changed. */
@Component({
  selector: 'nxs-error-issue-summary',
  imports: [
    RouterLink,
    LocalizedDatePipe,
    MatProgressSpinner,
    MatTooltip,
    RequirePermissionsDirective,
    TranslocoDirective
  ],
  templateUrl: './error-issue-summary.component.html',
  styleUrl: './error-issue-summary.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorIssueSummaryComponent {
  readonly #store = inject(ErrorIssueStore);

  readonly issue = this.#store.issue;
  readonly summary = this.#store.summary;
  readonly failed = this.#store.summaryFailed;
  readonly groups = computed(() => {
    const summary = this.summary();

    return summary ? distributionGroups(summary.distribution) : [];
  });

  readonly history = computed(() => {
    const issue = this.issue();
    const summary = this.summary();

    return issue && summary ? issueHistory(issue, summary.history) : [];
  });

  protected readonly auditLogLink = auditLogLink;
}
