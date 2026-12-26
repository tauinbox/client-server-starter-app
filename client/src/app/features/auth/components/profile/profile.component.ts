import type { OnInit, WritableSignal } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatChip, MatChipAvatar } from '@angular/material/chips';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import {
  email as emailValidator,
  form,
  maxLength,
  minLength,
  required,
  submit,
  validate
} from '@angular/forms/signals';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import { MatButton } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatIcon } from '@angular/material/icon';
import { AuthService } from '../../services/auth.service';
import { AuthStore } from '../../store/auth.store';
import { SessionStorageService } from '@core/services/session-storage.service';
import { NotifyService } from '@core/services/notify.service';
import { TwoFactorComponent } from '../two-factor/two-factor.component';
import { ActiveSessionsComponent } from '../active-sessions/active-sessions.component';
import {
  LinkedProvidersComponent,
  type LinkedAccount,
  type ProviderChange
} from '../linked-providers/linked-providers.component';
import { PreferencesCardComponent } from '../preferences-card/preferences-card.component';
import { ResidenceCardComponent } from '../residence-card/residence-card.component';
import type { UserResponse } from '@app/shared/types';
import {
  ErrorKeys,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  OAUTH_ERROR,
  STEP_UP_OPERATION,
  isCountryCode,
  type CountryCode
} from '@app/shared/constants';
import type {
  SessionRevokeTarget,
  StepUpFactorsRequest,
  UpdateProfile
} from '../../models/auth.types';
import { stepUpFactorOf } from '../../utils/step-up-factor-form';
import type { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Observable } from 'rxjs';
import { concat, defer, EMPTY, NEVER, tap } from 'rxjs';
import {
  fieldRefusal,
  PASSWORD_REFUSALS,
  submitRequest,
  type FieldRefusal
} from '@shared/utils/submit-request.utils';
import { HeldRefusal } from '@shared/forms/held-refusal';
import {
  isOAuthProvider,
  type OAuthProvider
} from '../../constants/auth-api.const';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { PasswordToggleComponent } from '@shared/components/password-toggle/password-toggle.component';
import { PasswordStrengthComponent } from '@shared/components/password-strength/password-strength.component';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { requiredNotBlank } from '@shared/forms/required-not-blank';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import {
  isAdminRole,
  roleIcon,
  sortRolesForDisplay
} from '@shared/utils/role-display.utils';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { normalizeEmail } from '@app/shared/utils/email';
import { oauthProviderLabel } from '@app/shared/utils/oauth-provider-label';
import { AppRouteSegmentEnum } from '../../../../app.route-segment.enum';
import {
  PASSWORD_CHANGED,
  PASSWORD_CHANGED_PARAM
} from '../../constants/password-changed.const';

type ProfileData = {
  email: string;
  name: string;
  currentPassword: string;
  code: string;
  password: string;
  confirmPassword: string;
};

/**
 * A step-up re-authentication leaves the app for the provider and comes back
 * as a full page load, so the change the user asked for has to survive it.
 * One record holds it, because one round trip is bound to one operation.
 */
const PENDING_REAUTH_KEY = 'pending_reauth';

/**
 * A first password is stored as the bare operation and never as the password
 * itself: a credential must not sit in web storage, so the user types it again
 * on return.
 */
type PendingReauth =
  | { operation: typeof STEP_UP_OPERATION.EMAIL_CHANGE; email: string }
  | {
      operation:
        | typeof STEP_UP_OPERATION.PASSWORD_SET
        | typeof STEP_UP_OPERATION.MFA_SETUP;
    }
  | ProviderChange
  | {
      operation: typeof STEP_UP_OPERATION.SESSION_REVOKE;
      target: SessionRevokeTarget;
    }
  | {
      operation: typeof STEP_UP_OPERATION.RESIDENCE_CHANGE;
      country: CountryCode;
    };

function isSessionRevokeTarget(value: unknown): value is SessionRevokeTarget {
  if (typeof value !== 'object' || value === null) return false;

  const target = value as Record<string, unknown>;

  return (
    target['scope'] === 'others' ||
    (target['scope'] === 'one' && typeof target['sessionId'] === 'string')
  );
}

/** The record is read back from session storage, so its shape is checked. */
function isPendingReauth(value: unknown): value is PendingReauth {
  if (typeof value !== 'object' || value === null) return false;

  const pending = value as Record<string, unknown>;

  switch (pending['operation']) {
    case STEP_UP_OPERATION.EMAIL_CHANGE:
      return typeof pending['email'] === 'string' && pending['email'] !== '';
    case STEP_UP_OPERATION.PASSWORD_SET:
    case STEP_UP_OPERATION.MFA_SETUP:
      return true;
    case STEP_UP_OPERATION.OAUTH_LINK:
    case STEP_UP_OPERATION.OAUTH_UNLINK:
      return (
        typeof pending['provider'] === 'string' &&
        isOAuthProvider(pending['provider'])
      );
    case STEP_UP_OPERATION.SESSION_REVOKE:
      return isSessionRevokeTarget(pending['target']);
    case STEP_UP_OPERATION.RESIDENCE_CHANGE:
      return isCountryCode(pending['country']);
    default:
      return false;
  }
}

const INITIAL_PROFILE: ProfileData = {
  email: '',
  name: '',
  currentPassword: '',
  code: '',
  password: '',
  confirmPassword: ''
};

/**
 * Both sides of every "did the e-mail change?" comparison go through the shared
 * canonicalizer: comparing a normalised form value against a raw stored address
 * reports a change for an address that only differs in case.
 */
function canonicalEmail(value: string | undefined): string {
  return normalizeEmail(value) ?? '';
}

@Component({
  selector: 'nxs-profile',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardContent,
    MatCardTitle,
    MatChip,
    MatChipAvatar,
    MatProgressSpinner,
    MatButton,
    MatCheckbox,
    MatIcon,
    LocalizedDatePipe,
    ListEmptyComponent,
    PasswordToggleComponent,
    PasswordStrengthComponent,
    NxsFormFieldComponent,
    TranslocoDirective,
    LinkedProvidersComponent,
    TwoFactorComponent,
    ActiveSessionsComponent,
    PreferencesCardComponent,
    ResidenceCardComponent
  ],
  templateUrl: './profile.component.html',
  styleUrl: './profile.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProfileComponent implements OnInit {
  readonly #authService = inject(AuthService);
  readonly #notify = inject(NotifyService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #sessionStorage = inject(SessionStorageService);
  readonly #route = inject(ActivatedRoute);
  readonly #router = inject(Router);
  readonly #transloco = inject(TranslocoService);
  readonly #adaptiveDialog = inject(AdaptiveDialogService);
  readonly #authStore = inject(AuthStore);

  protected readonly mustEnrolMfa = this.#authStore.mustEnrolMfa;

  protected readonly user = signal<UserResponse | null>(null);
  readonly roleChips = computed(() =>
    sortRolesForDisplay(this.user()?.roles ?? [])
  );

  protected readonly roleIcon = roleIcon;
  protected readonly isAdminRole = isAdminRole;
  readonly initials = computed(() => {
    const u = this.user();

    if (!u) return '';

    return u.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word.charAt(0))
      .join('')
      .toUpperCase();
  });

  protected readonly loading = signal(true);
  /** The email change that a provider round trip confirmed, sent on return. */
  protected readonly resumingEmailChange = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly oauthAccounts = signal<LinkedAccount[]>([]);
  protected readonly oauthAccountsFailed = signal(false);

  /** Shared with the providers card, so a round trip it asks for disables it. */
  protected readonly providersBusy = signal(false);

  /**
   * The server refuses every write of the own profile record (name, locale,
   * password, address) without this grant, so the page offers no form. The
   * header card still shows the name and the address.
   */
  protected readonly canEditProfile = computed(() =>
    this.#authStore.hasPermissions({ action: 'update', subject: 'Profile' })
  );

  readonly profileModel = signal<ProfileData>({ ...INITIAL_PROFILE });
  readonly #refusedPassword = new HeldRefusal<ProfileData>(PASSWORD_REFUSALS, [
    'password',
    'name'
  ]);

  readonly #refusedCurrentPassword = new HeldRefusal<ProfileData>(
    [ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD],
    ['currentPassword']
  );

  readonly #refusedCode = new HeldRefusal<ProfileData>(
    [ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE],
    ['code']
  );

  readonly profileForm = form(
    this.profileModel,
    (path) => {
      required(path.email, { message: 'auth.profile.emailRequired' });
      emailValidator(path.email, { message: 'auth.profile.emailInvalid' });
      requiredNotBlank(path.name, { message: 'auth.profile.nameRequired' });
      minLength(path.password, MIN_PASSWORD_LENGTH, {
        message: 'auth.profile.passwordMinLength'
      });
      maxLength(path.password, MAX_PASSWORD_LENGTH, {
        message: 'auth.profile.passwordMaxLength'
      });
      validate(path.password, () =>
        this.#refusedPassword.error(this.profileModel())
      );
      // Each field is demanded only from the account whose step-up factor it is.
      requiredNotBlank(path.currentPassword, {
        message: 'auth.profile.currentPasswordRequired',
        when: ({ valueOf }) =>
          this.stepUpFactor() === 'password' &&
          this.#isSensitive(valueOf(path.password), valueOf(path.email))
      });
      requiredNotBlank(path.code, {
        message: 'auth.profile.codeRequired',
        when: ({ valueOf }) =>
          this.stepUpFactor() === 'code' &&
          this.#isSensitive(valueOf(path.password), valueOf(path.email))
      });
      // A hidden field must not keep the form invalid.
      validate(path.currentPassword, () =>
        this.requiresCurrentPassword()
          ? this.#refusedCurrentPassword.error(this.profileModel())
          : null
      );
      validate(path.code, () =>
        this.requiresCode()
          ? this.#refusedCode.error(this.profileModel())
          : null
      );
      validate(path.confirmPassword, ({ value, valueOf }) => {
        const confirm = value();
        const password = valueOf(path.password);

        if (!password) return null;

        if (confirm !== password) {
          return {
            kind: 'passwordMismatch',
            message: 'forms.errors.passwordMismatch'
          };
        }

        return null;
      });
    },
    { submission: { action: () => this.#save() } }
  );

  protected readonly passwordTyped = computed(
    () => !!this.profileModel().password
  );

  /**
   * A new password that replaces the old one can also disconnect the linked
   * providers: one that someone else linked while knowing the old password
   * would keep signing in. A first password replaces nothing, and the provider
   * is how that account gets in, so it is not offered there. A list that did
   * not load can hold one, so the offer stands without the names.
   */
  protected readonly offerProviderRemoval = computed(
    () =>
      this.passwordTyped() &&
      !!this.user()?.hasPassword &&
      (this.oauthAccounts().length > 0 || this.oauthAccountsFailed())
  );

  /** On by default; the owner turns it off to keep their own providers. */
  protected readonly removeProviders = signal(true);

  protected readonly linkedProvidersLabel = computed(() =>
    this.oauthAccounts()
      .map((account) => oauthProviderLabel(account.provider))
      .join(', ')
  );

  /**
   * The factor a sensitive change asks for. The profile may not be loaded yet,
   * and the safe default there is the password, because that one asks for a
   * factor rather than skipping it.
   */
  protected readonly stepUpFactor = computed(() => stepUpFactorOf(this.user()));

  /** The provider a step-up round trip can run against. */
  protected readonly reauthProvider = computed(() => {
    const linked = this.oauthAccounts().map((a) => a.provider);

    return linked.find(isOAuthProvider) ?? null;
  });

  protected readonly reauthProviderLabel = computed(() => {
    const provider = this.reauthProvider();

    return provider ? oauthProviderLabel(provider) : '';
  });

  /** Why no round trip can start: no provider, or a list that did not load. */
  readonly #noProviderKey = computed(() =>
    this.oauthAccountsFailed()
      ? 'auth.profile.errorAccountsLoadFailed'
      : 'auth.profile.errorReauthNoProvider'
  );

  /**
   * The factor field appears whenever a sensitive change is queued - either a
   * password update OR an email change. An account with neither a password
   * nor an authenticator proves itself through its provider instead, so no
   * field applies to it.
   */
  protected readonly requiresCurrentPassword = computed(
    () =>
      this.stepUpFactor() === 'password' &&
      this.#isSensitive(this.profileModel().password, this.profileModel().email)
  );

  protected readonly requiresCode = computed(
    () =>
      this.stepUpFactor() === 'code' &&
      this.#isSensitive(this.profileModel().password, this.profileModel().email)
  );

  /** True when this submit will leave the app for the provider. */
  protected readonly emailChangeNeedsReauth = computed(
    () =>
      this.stepUpFactor() === 'none' &&
      this.#isEmailChange(this.profileModel().email)
  );

  /**
   * True from the load that follows a completed round trip until the change it
   * was taken for is accepted. The proof itself is an httpOnly cookie the page
   * cannot read, so this is the only signal the form has that a submit is worth
   * sending rather than another trip to the provider.
   */
  readonly #reauthConfirmed = signal(false);

  /** The same signal for the two-factor card, which resumes on its own. */
  protected readonly resumeMfaSetup = signal(false);

  /** The same signal for the sessions card. */
  protected readonly resumeSessionRevoke = signal<SessionRevokeTarget | null>(
    null
  );

  /** The same signal for the providers card. */
  protected readonly resumeProviderChange = signal<ProviderChange | null>(null);

  /** The same signal for the residence card. */
  protected readonly resumeResidenceChange = signal<CountryCode | null>(null);

  /**
   * True once a sign-in method changed on this page. A device that signed in
   * with the old method keeps its session, so the sessions card offers to end
   * the others. It is an offer, never an automatic sign-out.
   */
  protected readonly offerSignOutOthers = signal(false);

  protected readonly passwordSetNeedsReauth = computed(
    () =>
      this.stepUpFactor() === 'none' &&
      this.passwordTyped() &&
      !this.#reauthConfirmed()
  );

  /** Null when no notice applies, so the template reads one value. */
  protected readonly reauthNoticeKey = computed(() => {
    if (this.emailChangeNeedsReauth()) return 'auth.profile.reauthNotice';

    if (this.passwordSetNeedsReauth())
      return 'auth.profile.reauthNoticePassword';

    return null;
  });

  ngOnInit() {
    this.loadProfile();
    this.loadOAuthAccounts();
    this.#checkOAuthLinkedParam();
    this.#resumeAfterReauth();
  }

  /**
   * Runs on the page load that follows a provider round trip. The proof lives
   * in an httpOnly cookie the server set, so all this needs is which change the
   * user asked for before leaving. An email change resumes on its own, and a
   * first password waits for the user to type it again.
   */
  #resumeAfterReauth(): void {
    const reauth = this.#route.snapshot.queryParamMap.get('reauth');
    const pending = this.#sessionStorage.getItem(
      PENDING_REAUTH_KEY,
      isPendingReauth
    );

    this.#sessionStorage.removeItem(PENDING_REAUTH_KEY);

    if (reauth !== 'ok') return;

    void this.#router.navigate([], {
      queryParams: { reauth: null },
      queryParamsHandling: 'merge'
    });

    // Confirmed for the password only. The proof is bound to the operation the
    // round trip declared, so a trip taken for the address opens no password
    // submit, and a bare `?reauth=ok` load opens nothing at all.
    this.#reauthConfirmed.set(
      pending?.operation === STEP_UP_OPERATION.PASSWORD_SET
    );

    if (!pending) return;

    switch (pending.operation) {
      case STEP_UP_OPERATION.EMAIL_CHANGE:
        this.#resumeEmailChange(pending.email);

        return;
      case STEP_UP_OPERATION.PASSWORD_SET:
        this.#notify.info('auth.profile.reauthDonePassword');

        return;
      case STEP_UP_OPERATION.OAUTH_LINK:
      case STEP_UP_OPERATION.OAUTH_UNLINK:
        this.resumeProviderChange.set(pending);

        return;
      case STEP_UP_OPERATION.SESSION_REVOKE:
        this.resumeSessionRevoke.set(pending.target);

        return;
      case STEP_UP_OPERATION.RESIDENCE_CHANGE:
        this.resumeResidenceChange.set(pending.country);

        return;
      // The card holds the enrolment, so all it needs is the signal that the
      // proof its request will carry is now there.
      case STEP_UP_OPERATION.MFA_SETUP:
        this.resumeMfaSetup.set(true);

        return;
    }
  }

  /** Every event of the two-factor card changes a sign-in factor. */
  protected onTwoFactorChanged(): void {
    this.offerSignOutOthers.set(true);
    // The reload builds new cards, which would read a spent resume signal. A
    // retry of a failed first load keeps the signals: no card has read them.
    this.resumeMfaSetup.set(false);
    this.resumeSessionRevoke.set(null);
    this.resumeProviderChange.set(null);
    this.resumeResidenceChange.set(null);
    this.loadProfile();
  }

  /**
   * The two-factor card cannot leave the app on its own: the provider, the
   * label and the return address all belong to this page, exactly as they do
   * for an email change and for a first password.
   */
  protected startMfaReauth(): void {
    this.#startReauth({ operation: STEP_UP_OPERATION.MFA_SETUP });
  }

  /** The sessions card asks for the round trip the same way. */
  protected startSessionsReauth(target: SessionRevokeTarget): void {
    this.#startReauth({ operation: STEP_UP_OPERATION.SESSION_REVOKE, target });
  }

  /** The residence card asks for it with the country the user chose. */
  protected startResidenceReauth(country: CountryCode): void {
    this.#startReauth({
      operation: STEP_UP_OPERATION.RESIDENCE_CHANGE,
      country
    });
  }

  /** And so does the providers card, for a link or an unlink. */
  protected startProviderReauth(change: ProviderChange): void {
    this.#startReauth(change, this.providersBusy);
  }

  /** A device that signed in with the removed provider keeps its session. */
  protected onProviderUnlinked(provider: OAuthProvider): void {
    this.oauthAccounts.update((accounts) =>
      accounts.filter((a) => a.provider !== provider)
    );
    this.offerSignOutOthers.set(true);
  }

  /**
   * The round trip that the cards and the provider controls ask for. Both
   * outcomes that stop it are reported in a snackbar; `busy` is the control
   * that stays disabled while the request is out, when there is one.
   */
  #startReauth(pending: PendingReauth, busy?: WritableSignal<boolean>): void {
    const trip$ = this.#reauthTrip(pending);

    if (!trip$) {
      this.#notify.error(this.#noProviderKey());

      return;
    }

    busy?.set(true);
    trip$.subscribe({
      error: (err: HttpErrorResponse) => {
        busy?.set(false);
        this.#notify.error(err, 'auth.profile.errorReauthFailed');
      }
    });
  }

  /**
   * The one way this page leaves for a step-up round trip. `before$` runs
   * first, so what the user typed is saved before the redirect can discard
   * it. Null when no linked provider can run the trip. Each caller reports
   * that, and a failed request, in its own place.
   */
  #reauthTrip(
    pending: PendingReauth,
    before$: Observable<unknown> = EMPTY
  ): Observable<unknown> | null {
    const provider = this.reauthProvider();

    if (!provider) return null;

    return concat(
      before$,
      defer(() => this.#authService.initOAuthReauth(pending.operation))
    ).pipe(
      tap({
        complete: () => {
          this.#sessionStorage.setItem(PENDING_REAUTH_KEY, pending);
          this.#notify.info('auth.profile.reauthRedirecting', {
            provider: this.reauthProviderLabel()
          });
          this.#authService.startOAuth(provider);
        }
      }),
      takeUntilDestroyed(this.#destroyRef)
    );
  }

  /** A save that runs before leaving, so the page shows the stored names. */
  #saveBeforeLeaving(update: UpdateProfile): Observable<unknown> {
    return this.#authService
      .updateProfile(update)
      .pipe(tap((user) => this.user.set(user)));
  }

  #resumeEmailChange(pending: string): void {
    this.resumingEmailChange.set(true);
    this.#authService
      .initiateEmailChange(pending)
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: () => {
          this.resumingEmailChange.set(false);
          this.#notify.success('auth.profile.emailChangeInitiated');
        },
        error: (err: HttpErrorResponse) => {
          this.resumingEmailChange.set(false);
          // In a snackbar: the form is not on screen when the profile failed.
          this.#notify.error(err, 'auth.profile.errorEmailChangeFailed');
        }
      });
  }

  #checkOAuthLinkedParam(): void {
    const provider = this.#route.snapshot.queryParamMap.get('oauth_linked');
    const error = this.#route.snapshot.queryParamMap.get('oauth_error');

    if (provider) {
      // A forged ?oauth_linked= value never linked anything, so it gets no toast.
      if (isOAuthProvider(provider)) {
        this.#notify.success('auth.profile.oauthConnected', {
          provider: oauthProviderLabel(provider)
        });
        this.offerSignOutOthers.set(true);
      }

      void this.#router.navigate([], {
        queryParams: { oauth_linked: null },
        queryParamsHandling: 'merge'
      });
    } else if (error) {
      if (error === OAUTH_ERROR.CANCELLED) {
        this.#notify.info('auth.profile.linkCancelled');
      } else if (error === OAUTH_ERROR.REAUTH_FAILED) {
        this.#notify.error('auth.profile.errorReauthFailed');
      } else {
        this.#notify.error('auth.profile.errorLinkFailed');
      }

      void this.#router.navigate([], {
        queryParams: { oauth_error: null },
        queryParamsHandling: 'merge'
      });
    }
  }

  #isEmailChange(email: string): boolean {
    const loaded = canonicalEmail(this.user()?.email);

    return !!loaded && canonicalEmail(email) !== loaded;
  }

  /** A password update or an email change, each of which needs a step-up. */
  #isSensitive(password: string, email: string): boolean {
    return !!password || this.#isEmailChange(email);
  }

  /**
   * The factor the form holds, as the body of a step-up route. Exactly one
   * field, because the server DTO rejects an empty one.
   */
  #stepUpRequest(values: ProfileData): StepUpFactorsRequest {
    switch (this.stepUpFactor()) {
      case 'password':
        return { currentPassword: values.currentPassword };
      case 'code':
        return { code: values.code.trim() };
      default:
        return {};
    }
  }

  /**
   * Puts a refused factor on its field. False when the page no longer shows
   * that field, or the user changed its value while the request ran.
   */
  #holdStepUp(err: HttpErrorResponse, sent: ProfileData): boolean {
    const { currentPassword, code } = this.profileForm;

    if (this.requiresCurrentPassword())
      return (
        sent.currentPassword === currentPassword().value() &&
        this.#refusedCurrentPassword.hold(err, currentPassword, sent)
      );

    return (
      this.requiresCode() &&
      sent.code === code().value() &&
      this.#refusedCode.hold(err, code, sent)
    );
  }

  loadProfile(): void {
    this.loading.set(true);
    this.error.set(null);

    this.#authService
      .getProfile()
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: (user) => {
          this.user.set(user);
          this.profileModel.set({
            ...INITIAL_PROFILE,
            email: user.email,
            name: user.name
          });
          this.loading.set(false);
          this.profileForm().reset();
        },
        error: (err: HttpErrorResponse) => {
          this.loading.set(false);
          this.#notify.error(err, 'auth.profile.errorLoadFailed');
        }
      });
  }

  loadOAuthAccounts(): void {
    this.#authService
      .getOAuthAccounts()
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: (accounts) => {
          this.oauthAccounts.set(accounts);
          this.oauthAccountsFailed.set(false);
        },
        error: () => {
          this.oauthAccounts.set([]);
          this.oauthAccountsFailed.set(true);
        }
      });
  }

  /**
   * An email change is confirmed in a dialog before the form submits, so the
   * form shows no progress while the dialog waits for the user.
   */
  onSubmit(): void {
    if (
      this.profileForm().invalid() ||
      this.profileForm().submitting() ||
      this.resumingEmailChange() ||
      !this.user() ||
      !this.canEditProfile()
    )
      return;

    const { email } = this.profileModel();

    if (!this.#isEmailChange(email)) {
      void submit(this.profileForm);

      return;
    }

    const newEmail = canonicalEmail(email);

    this.#adaptiveDialog
      .openConfirm({
        title: this.#transloco.translate(
          'auth.profile.confirmEmailChangeTitle'
        ),
        message: this.#transloco.translate(
          'auth.profile.confirmEmailChangeMessage',
          { newEmail }
        ),
        confirmButton: this.#transloco.translate(
          'auth.profile.confirmEmailChangeButton'
        ),
        cancelButton: this.#transloco.translate('common.cancel'),
        icon: 'mark_email_unread'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((confirmed) => {
        if (confirmed) void submit(this.profileForm);
      });
  }

  /**
   * One submit carries every edit on the form, so an email change never
   * discards the name or password typed alongside it. The two requests run in
   * sequence and in this order because they share the current password: the
   * profile update rehashes it and revokes the session, so an initiate sent
   * afterwards would be rejected as a wrong password.
   *
   * A code is single use, so it cannot authorise both requests. An account
   * that steps up with a code saves a new password first, on its own.
   */
  #save(): Promise<FieldRefusal | undefined> {
    const values = this.profileModel();
    const newEmail = this.#isEmailChange(values.email)
      ? canonicalEmail(values.email)
      : null;
    const updateData = this.#buildProfileUpdate(values, newEmail !== null);

    if (newEmail !== null && this.stepUpFactor() === 'none') {
      return this.#startReauthForEmailChange(newEmail, updateData);
    }

    if (
      newEmail !== null &&
      this.stepUpFactor() === 'code' &&
      updateData?.password
    ) {
      this.error.set(
        this.#transloco.translate('auth.profile.errorPasswordBeforeEmail')
      );

      return Promise.resolve(undefined);
    }

    if (this.passwordSetNeedsReauth()) {
      return this.#startReauthForPasswordSet();
    }

    this.error.set(null);

    const ops: Observable<unknown>[] = [];
    let emailInitiated = false;
    let savedUser: UserResponse | null = null;

    if (newEmail !== null) {
      ops.push(
        this.#authService
          .initiateEmailChange(newEmail, this.#stepUpRequest(values))
          .pipe(
            tap({
              complete: () => {
                emailInitiated = true;
              }
            })
          )
      );
    }

    if (updateData) {
      // Deferred so a failed email initiation leaves the profile untouched:
      // the request is never even built, let alone sent.
      ops.push(
        defer(() => this.#authService.updateProfile(updateData)).pipe(
          tap((user) => {
            savedUser = user;
          })
        )
      );
    }

    return submitRequest(concat(...ops), this.#destroyRef, {
      complete: () => {
        if (savedUser && updateData?.password) {
          this.#endSessionAfterPasswordChange(emailInitiated);

          return;
        }

        this.#applySavedProfile(savedUser);
        this.#notify.success(this.#successKey(newEmail !== null, !!savedUser));
      },
      refusal: (err) =>
        fieldRefusal(err, this.profileForm.email, [
          ErrorKeys.USERS.EMAIL_EXISTS,
          ErrorKeys.AUTH.SAME_EMAIL
        ]),
      error: (err: HttpErrorResponse) => {
        if (
          this.#refusedPassword.hold(err, this.profileForm.password, values) ||
          this.#holdStepUp(err, values)
        )
          return;

        // A proof that expired between the round trip and this submit leaves
        // the form with nothing to retry against, so the next submit has to
        // start a fresh round trip rather than repeat this failure.
        if (
          (err.error as { errorKey?: string } | null)?.errorKey ===
          ErrorKeys.AUTH.REAUTH_REQUIRED
        ) {
          this.#reauthConfirmed.set(false);
        }

        this.error.set(
          parseHttpErrorMessage(
            err,
            this.#transloco,
            newEmail !== null && !emailInitiated
              ? 'auth.profile.errorEmailChangeFailed'
              : 'auth.profile.errorUpdateFailed'
          )
        );
      }
    });
  }

  /**
   * An account with neither a password nor an authenticator proves itself by
   * completing a round trip at its provider, which is a full page load.
   * Anything else the user typed is therefore saved BEFORE leaving, so the
   * redirect never discards it.
   *
   * A first password in the same submit is refused rather than handled: saving
   * it ends the session, which would leave the round trip authenticating a
   * session that no longer exists. Saving it alone also makes the account one
   * that holds a password, so the ordinary path serves the next attempt.
   */
  #startReauthForEmailChange(
    newEmail: string,
    updateData: UpdateProfile | null
  ): Promise<undefined> {
    if (this.profileModel().password.trim()) {
      this.error.set(
        this.#transloco.translate('auth.profile.errorPasswordBeforeEmail')
      );

      return Promise.resolve(undefined);
    }

    const trip$ = this.#reauthTrip(
      { operation: STEP_UP_OPERATION.EMAIL_CHANGE, email: newEmail },
      updateData ? this.#saveBeforeLeaving(updateData) : EMPTY
    );

    if (!trip$) {
      this.error.set(this.#transloco.translate(this.#noProviderKey()));

      return Promise.resolve(undefined);
    }

    return this.#leaveForReauth(trip$, 'auth.profile.errorEmailChangeFailed');
  }

  /**
   * The first password on an account created through a provider needs the same
   * fresh proof of identity an email change needs, and the round trip is a full
   * page load. The name fields are therefore saved before leaving, exactly as
   * the email path saves them.
   *
   * The password itself is NOT carried across: a credential in session storage
   * would be readable by any script on the origin, and the round trip exists to
   * make a stolen session unable to bind one. The user types it again on
   * return, which the resume notice asks for.
   */
  #startReauthForPasswordSet(): Promise<undefined> {
    const values = this.profileModel();
    const u = this.user();
    const nameChanged = !u || values.name !== u.name;

    const trip$ = this.#reauthTrip(
      { operation: STEP_UP_OPERATION.PASSWORD_SET },
      nameChanged
        ? this.#saveBeforeLeaving({
            name: values.name
          })
        : EMPTY
    );

    if (!trip$) {
      this.error.set(this.#transloco.translate(this.#noProviderKey()));

      return Promise.resolve(undefined);
    }

    return this.#leaveForReauth(trip$, 'auth.profile.errorUpdateFailed');
  }

  /**
   * The form stays submitting after the trip starts, because the page leaves
   * for the provider.
   */
  #leaveForReauth(
    trip$: Observable<unknown>,
    fallbackKey: string
  ): Promise<undefined> {
    this.error.set(null);

    return submitRequest(concat(trip$, NEVER), this.#destroyRef, {
      error: (err: HttpErrorResponse) => {
        this.error.set(
          parseHttpErrorMessage(err, this.#transloco, fallbackKey)
        );
      }
    });
  }

  /**
   * Returns null only when an email change is in flight and no other field was
   * touched - without one, a submit always persists the personal fields, so a
   * revert-to-original edit still gets its confirmation.
   */
  #buildProfileUpdate(
    values: ProfileData,
    emailChanging: boolean
  ): UpdateProfile | null {
    const u = this.user();
    const passwordChanged = !!values.password.trim();
    const nameChanged = !u || values.name !== u.name;

    if (emailChanging && !nameChanged && !passwordChanged) return null;

    const updateData: UpdateProfile = {
      name: values.name
    };

    if (passwordChanged) {
      return {
        ...updateData,
        password: values.password,
        ...(this.offerProviderRemoval()
          ? { removeLinkedProviders: this.removeProviders() }
          : {}),
        ...this.#stepUpRequest(values)
      };
    }

    return updateData;
  }

  /**
   * The server has already revoked every session, including this one, so the
   * token in memory is dead: `logout()` would post it and get a 401. Clearing
   * the persisted user also signs out the other tabs.
   */
  #endSessionAfterPasswordChange(emailInitiated: boolean): void {
    this.#authService.cancelRefresh();
    this.#authService.clearSession();
    void this.#router.navigate([`/${AppRouteSegmentEnum.Login}`], {
      queryParams: {
        [PASSWORD_CHANGED_PARAM]: emailInitiated
          ? PASSWORD_CHANGED.EmailPending
          : PASSWORD_CHANGED.Done
      },
      replaceUrl: true
    });
  }

  #successKey(emailChanging: boolean, profileSaved: boolean): string {
    if (!emailChanging) return 'auth.profile.successUpdated';

    return profileSaved
      ? 'auth.profile.emailChangeInitiatedWithProfile'
      : 'auth.profile.emailChangeInitiated';
  }

  /**
   * The email field goes back to the stored address on purpose: a requested
   * change is not applied until the user confirms it from the link.
   */
  #applySavedProfile(savedUser: UserResponse | null): void {
    if (savedUser) this.user.set(savedUser);

    const current = this.user();

    if (!current) return;

    this.profileModel.set({
      ...INITIAL_PROFILE,
      email: current.email,
      name: current.name
    });
    this.profileForm().reset();
  }
}
