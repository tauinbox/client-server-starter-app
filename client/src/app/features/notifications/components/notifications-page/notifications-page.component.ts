import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { merge } from 'rxjs';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslocoDirective } from '@jsverse/transloco';
import type {
  CredentialChangeSource,
  UserNotificationKind,
  UserNotificationResponse
} from '@app/shared/types';
import { formatUtcDay } from '@app/shared/utils/intl-format';
import { oauthProviderLabel } from '@app/shared/utils/oauth-provider-label';
import { NotificationsService } from '@core/services/notifications.service';
import { LanguageService } from '@core/services/language.service';
import { InfiniteScrollDirective } from '@shared/directives/infinite-scroll.directive';
import { bindListToUrl } from '@shared/store/bind-list-to-url';
import {
  ListSkeletonComponent,
  type ListSkeletonCell
} from '@shared/components/list-skeleton/list-skeleton.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { formatMoney } from '@features/billing/utils/billing-format';
import { UserNotificationsStore } from '../../store/user-notifications.store';

const KIND_ICONS: Record<UserNotificationKind, string> = {
  invoice_paid: 'receipt_long',
  payment_failed: 'error',
  subscription_cancel_scheduled: 'event_busy',
  subscription_canceled: 'cancel',
  renewal_upcoming: 'event_repeat',
  refund_issued: 'undo',
  credit_balance_depleted: 'savings',
  password_changed: 'password',
  email_changed: 'alternate_email',
  provider_linked: 'link',
  provider_unlinked: 'link_off',
  mfa_enabled: 'verified_user',
  mfa_disabled: 'gpp_maybe',
  mfa_recovery_codes_replaced: 'key',
  residence_changed: 'public'
};

/** A notice as the page shows it: the key of its text and the values in it. */
type NoticeRow = {
  notice: UserNotificationResponse;
  icon: string;
  textKey: string;
  params: Record<string, string>;
};

@Component({
  selector: 'nxs-notifications-page',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardContent,
    MatIconButton,
    MatIcon,
    MatProgressSpinner,
    MatTooltip,
    TranslocoDirective,
    InfiniteScrollDirective,
    ListSkeletonComponent,
    ListEmptyComponent,
    LocalizedDatePipe
  ],
  providers: [UserNotificationsStore],
  templateUrl: './notifications-page.component.html',
  styleUrl: './notifications-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NotificationsPageComponent {
  readonly #store = inject(UserNotificationsStore);
  readonly #language = inject(LanguageService).language;

  readonly loading = this.#store.loading;
  readonly loadFailed = this.#store.loadFailed;
  readonly hasMore = this.#store.hasMore;
  readonly isLoadingMore = this.#store.isLoadingMore;
  readonly busy = computed(
    () => this.#store.loading() || this.#store.isLoadingMore()
  );

  readonly skeletonCells: readonly ListSkeletonCell[] = [
    'narrow',
    'wide',
    'medium',
    'actions'
  ];

  readonly rows = computed(() => {
    const lang = this.#language();

    // A tab older than the server can get a kind that this build has no text for.
    return this.#store
      .entities()
      .filter(({ kind }) => Object.hasOwn(KIND_ICONS, kind))
      .map((notice) => toRow(notice, lang));
  });

  constructor() {
    bindListToUrl(this.#store);

    const stream = inject(NotificationsService);

    // A new notice goes on top, and a gap in the stream may have hidden one.
    merge(stream.notificationCreated$, stream.reconnected$)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.reload());
  }

  reload(): void {
    this.#store.load();
  }

  loadMore(): void {
    this.#store.loadMore();
  }

  markRead(id: string): void {
    void this.#store.markRead(id);
  }
}

function toRow(notice: UserNotificationResponse, lang: string): NoticeRow {
  const icon = KIND_ICONS[notice.kind];

  switch (notice.kind) {
    case 'invoice_paid':
    case 'refund_issued': {
      const { amountMinor, currency } = notice.payload;

      return {
        notice,
        icon,
        textKey: notice.kind,
        params: { amount: formatMoney(amountMinor, currency, lang) }
      };
    }
    case 'payment_failed': {
      const { planName, subscriptionStatus, nextAttemptAt } = notice.payload;

      if (!planName || subscriptionStatus === 'incomplete') {
        return { notice, icon, textKey: 'payment_failed', params: {} };
      }

      if (subscriptionStatus === 'canceled') {
        return {
          notice,
          icon,
          textKey: 'payment_failed_ended',
          params: { plan: planName }
        };
      }

      return nextAttemptAt
        ? {
            notice,
            icon,
            textKey: 'payment_failed_retry',
            params: { plan: planName, date: formatUtcDay(nextAttemptAt, lang) }
          }
        : {
            notice,
            icon,
            textKey: 'payment_failed_provider',
            params: { plan: planName }
          };
    }
    case 'subscription_cancel_scheduled': {
      const { planName, accessEndsAt } = notice.payload;

      return {
        notice,
        icon,
        textKey: notice.kind,
        params: { plan: planName, date: formatUtcDay(accessEndsAt, lang) }
      };
    }
    case 'renewal_upcoming': {
      const { planName, renewsAt, amountMinor, currency } = notice.payload;

      return {
        notice,
        icon,
        textKey: notice.kind,
        params: {
          plan: planName,
          date: formatUtcDay(renewsAt, lang),
          amount: formatMoney(amountMinor, currency, lang)
        }
      };
    }
    case 'subscription_canceled':
      return {
        notice,
        icon,
        textKey: notice.kind,
        params: { plan: notice.payload.planName }
      };
    case 'password_changed':
    case 'email_changed':
    case 'mfa_disabled':
      return {
        notice,
        icon,
        textKey: sourceKey(notice.kind, notice.payload.source),
        params: {}
      };
    case 'provider_linked':
      return {
        notice,
        icon,
        textKey: notice.kind,
        params: { provider: oauthProviderLabel(notice.payload.provider) }
      };
    case 'provider_unlinked': {
      const { provider, source } = notice.payload;

      return {
        notice,
        icon,
        textKey: sourceKey(notice.kind, source),
        params: { provider: oauthProviderLabel(provider) }
      };
    }
    case 'credit_balance_depleted':
    case 'mfa_enabled':
    case 'mfa_recovery_codes_replaced':
    case 'residence_changed':
      return { notice, icon, textKey: notice.kind, params: {} };
  }
}

/** The own change of the user has the bare key of the kind. */
function sourceKey(
  kind: UserNotificationKind,
  source: CredentialChangeSource
): string {
  return source === 'self' ? kind : `${kind}_${source}`;
}
