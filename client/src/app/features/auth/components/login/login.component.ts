import type { OnDestroy, OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import {
  MatCard,
  MatCardActions,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import {
  email as emailValidator,
  form,
  required
} from '@angular/forms/signals';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { MatIcon } from '@angular/material/icon';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatDivider } from '@angular/material/divider';
import { DOCUMENT } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import type { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { map, take } from 'rxjs/operators';
import { isOAuthProvider } from '../../constants/auth-api.const';
import {
  PASSWORD_CHANGED,
  PASSWORD_CHANGED_PARAM
} from '../../constants/password-changed.const';
import type { PasswordChangedValue } from '../../constants/password-changed.const';
import {
  SESSION_ENDED,
  SESSION_ENDED_PARAM
} from '../../constants/session-ended.const';
import { SESSION_IDLE_TIMEOUT_MS } from '@app/shared/constants';
import { safeReturnUrl } from '../../utils/safe-return-url';
import type {
  LockoutErrorData,
  MfaRequiredResponse
} from '../../models/auth.types';
import { PasswordToggleComponent } from '@shared/components/password-toggle/password-toggle.component';
import { CaptchaWidgetComponent } from '@shared/components/captcha-widget/captcha-widget.component';
import { MfaChallengeComponent } from '../mfa-challenge/mfa-challenge.component';
import { SignInRegionComponent } from '../sign-in-region/sign-in-region.component';
import { SignInRegionService } from '../../services/sign-in-region.service';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import {
  ErrorKeys,
  OAUTH_ERROR,
  OAUTH_PROVIDER_FLAGS,
  type DataRegion
} from '@app/shared/constants';
import { RegionConfigService } from '@core/services/region-config.service';

type LoginData = {
  email: string;
  password: string;
};

const OAUTH_ERROR_KEYS: Record<string, string> = {
  [OAUTH_ERROR.AUTH_FAILED]: 'auth.login.errorOauthFailed',
  [OAUTH_ERROR.CANCELLED]: 'auth.login.errorOauthCancelled',
  [OAUTH_ERROR.NO_EMAIL]: 'auth.login.errorNoEmail',
  [OAUTH_ERROR.EMAIL_ALREADY_REGISTERED]:
    'auth.login.errorEmailAlreadyRegistered'
};

const PEER_REGION_LABEL_KEYS: Record<DataRegion, string> = {
  intl: 'auth.login.peerRegionIntl',
  ru: 'auth.login.peerRegionRu'
};

@Component({
  selector: 'nxs-login',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardContent,
    MatCardTitle,
    MatIcon,
    MatButton,
    MatProgressSpinner,
    MatCardActions,
    MatDivider,
    RouterLink,
    NxsFormFieldComponent,
    PasswordToggleComponent,
    CaptchaWidgetComponent,
    MfaChallengeComponent,
    SignInRegionComponent,
    TranslocoDirective
  ],
  templateUrl: './login.component.html',
  styleUrl: './login.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LoginComponent implements OnInit, OnDestroy {
  readonly #authService = inject(AuthService);
  readonly #router = inject(Router);
  readonly #route = inject(ActivatedRoute);
  readonly #destroyRef = inject(DestroyRef);
  readonly #window = inject(DOCUMENT).defaultView;
  readonly #translocoService = inject(TranslocoService);
  readonly #flagsStore = inject(FeatureFlagsStore);

  // Static links to the other cells. An email that this cell does not hold
  // gets the usual invalid-credentials answer; no cell asks another one.
  protected readonly peerLinks = toSignal(
    inject(RegionConfigService)
      .peerLinks()
      .pipe(
        map((links) =>
          links.map(({ region, url }) => ({
            url,
            labelKey: PEER_REGION_LABEL_KEYS[region]
          }))
        )
      ),
    { initialValue: [] }
  );

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly regionPending = inject(SignInRegionService).pending;

  // A provider button is shown only when its public feature flag resolves true,
  // which the server gates on the provider being configured. The whole OAuth
  // block is hidden when none resolve true.
  protected readonly visibleOAuthProviders = computed(() => {
    const flags = this.#flagsStore.flags();

    return OAUTH_PROVIDER_FLAGS.filter((p) => flags[p.flagKey] === true).map(
      (p) => ({
        id: p.provider,
        icon: p.provider,
        labelKey: `auth.providers.${p.provider}`
      })
    );
  });

  // Lockout
  protected readonly lockoutSeconds = signal(0);
  #lockoutTimer: ReturnType<typeof setInterval> | null = null;

  // Email verification
  protected readonly emailNotVerified = signal(false);
  protected readonly resendingVerification = signal(false);
  protected readonly verificationResent = signal(false);

  // The resend route carries the same soft captcha gate as register and
  // forgot-password: the server asks for a token only once the per-address
  // budget is nearly spent, so the widget stays hidden on the ordinary path.
  protected readonly resendCaptchaRequired = signal(false);
  protected readonly resendCaptchaToken = signal<string | null>(null);
  protected readonly resendError = signal<string | null>(null);

  // Post-registration banner
  protected readonly pendingVerification = signal(false);

  // Post-password-change banner: the profile page ends the session and lands here.
  protected readonly passwordChanged = signal<PasswordChangedValue | null>(
    null
  );

  protected readonly passwordChangedValues = PASSWORD_CHANGED;

  // Idle-timeout banner: the client ended the session after no input.
  protected readonly signedOutIdle = signal(false);
  protected readonly idleTimeoutMinutes = SESSION_IDLE_TIMEOUT_MS / 60_000;

  // The challenge a correct password buys on an account with a second factor.
  // Holding it here, rather than in storage, keeps it out of every other tab
  // and drops it the moment the user leaves the page.
  protected readonly mfaChallenge = signal<MfaRequiredResponse | null>(null);

  readonly loginModel = signal<LoginData>({ email: '', password: '' });
  readonly loginForm = form(this.loginModel, (path) => {
    required(path.email, { message: 'auth.login.emailRequired' });
    emailValidator(path.email, { message: 'auth.login.emailInvalid' });
    required(path.password, { message: 'auth.login.passwordRequired' });
  });

  ngOnInit(): void {
    // The session teardown clears the flag store, and a bootstrap whose refresh
    // failed never populates it, so this route can be reached with an empty map
    // and no OAuth buttons. `load()` joins an in-flight fetch and is a no-op
    // once the flags are loaded, so it costs nothing on the ordinary paths.
    void this.#flagsStore.load();

    const oauthError = this.#route.snapshot.queryParams['oauth_error'];

    if (oauthError) {
      const fullKey =
        OAUTH_ERROR_KEYS[oauthError] ?? 'auth.login.errorAuthFailed';
      // Strip the 'auth.' prefix because we pass scope='auth' separately.
      // selectTranslate(key, params, 'auth') auto-loads the scope's
      // translation file (which the *transloco directive only does at
      // render time — after ngOnInit), then emits the translated string.
      const scopedKey = fullKey.replace(/^auth\./, '');

      this.#translocoService
        .selectTranslate(scopedKey, undefined, 'auth')
        .pipe(take(1), takeUntilDestroyed(this.#destroyRef))
        .subscribe((value) => this.error.set(value));
    }

    const { registered } = this.#route.snapshot.queryParams;

    if (registered === 'pending-verification') {
      this.pendingVerification.set(true);
    }

    const passwordChanged =
      this.#route.snapshot.queryParams[PASSWORD_CHANGED_PARAM];

    if (passwordChanged === PASSWORD_CHANGED.Done) {
      this.passwordChanged.set(PASSWORD_CHANGED.Done);
    } else if (passwordChanged === PASSWORD_CHANGED.EmailPending) {
      this.passwordChanged.set(PASSWORD_CHANGED.EmailPending);
    }

    if (
      this.#route.snapshot.queryParams[SESSION_ENDED_PARAM] ===
      SESSION_ENDED.Idle
    ) {
      this.signedOutIdle.set(true);
    }
  }

  ngOnDestroy(): void {
    this.#clearLockoutTimer();
  }

  onOAuthLogin(provider: string): void {
    if (!isOAuthProvider(provider)) return;

    this.#authService.startOAuth(provider, { returnUrl: this.#returnUrl() });
  }

  onSubmit(): void {
    if (this.loginForm().invalid()) return;

    this.loading.set(true);
    this.error.set(null);
    this.emailNotVerified.set(false);
    this.verificationResent.set(false);
    this.resendError.set(null);
    this.pendingVerification.set(false);
    this.passwordChanged.set(null);
    this.signedOutIdle.set(false);

    this.#authService
      .login(this.loginModel())
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: (response) => {
          this.loading.set(false);

          if ('mfaRequired' in response) {
            this.mfaChallenge.set(response);

            return;
          }

          void this.#router.navigateByUrl(this.#returnUrl());
        },
        error: (err: HttpErrorResponse) => {
          this.loading.set(false);
          this.#handleLoginError(err);
        }
      });
  }

  /** The code was accepted, so the session the password started is live. */
  onMfaVerified(): void {
    void this.#router.navigateByUrl(this.#returnUrl());
  }

  /** The challenge died: back to the password form, carrying the reason. */
  onMfaExpired(message: string): void {
    this.cancelMfa();
    this.error.set(message);
  }

  /** Drops the challenge and puts the password form back. */
  cancelMfa(): void {
    this.mfaChallenge.set(null);
    this.error.set(null);
  }

  protected onResendCaptchaToken(token: string | null): void {
    this.resendCaptchaToken.set(token);

    if (token) {
      this.resendError.set(null);
    }
  }

  protected canResend(): boolean {
    if (this.resendingVerification()) return false;

    if (this.resendCaptchaRequired() && !this.resendCaptchaToken())
      return false;

    return true;
  }

  resendVerification(): void {
    const { email } = this.loginModel();

    if (!email || !this.canResend()) return;

    this.resendingVerification.set(true);
    this.resendError.set(null);
    this.#authService
      .resendVerificationEmail(email, this.resendCaptchaToken())
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: () => {
          this.resendingVerification.set(false);
          this.verificationResent.set(true);
        },
        error: (err: HttpErrorResponse) => {
          this.resendingVerification.set(false);
          this.#handleResendError(err);
        }
      });
  }

  // A token is spent by the attempt that carried it, so the gate always drops
  // it and asks the widget for a fresh one.
  #handleResendError(err: HttpErrorResponse): void {
    const errorKey = err.error?.errorKey as string | undefined;

    if (
      errorKey === ErrorKeys.AUTH.CAPTCHA_REQUIRED ||
      errorKey === ErrorKeys.AUTH.CAPTCHA_INVALID
    ) {
      this.resendCaptchaRequired.set(true);
      this.resendCaptchaToken.set(null);
      this.resendError.set(parseHttpErrorMessage(err, this.#translocoService));

      return;
    }

    this.resendError.set(
      this.#resolveErrorMessage(err, 'auth.login.errorResendVerificationFailed')
    );
  }

  /** Attacker-supplied `?returnUrl=` is only followed when same-origin. */
  #returnUrl(): string {
    const returnUrl = this.#route.snapshot.queryParams['returnUrl'] as unknown;

    return safeReturnUrl(returnUrl, this.#window?.location.origin) ?? '/';
  }

  #handleLoginError(err: HttpErrorResponse): void {
    if (err.status === 423) {
      // A 423 from anything but the API (proxy/CDN error page, empty body) has
      // no `retryAfter`: read it defensively so the message is still shown and
      // the countdown interval is never seeded with NaN.
      const data =
        typeof err.error === 'object' && err.error !== null
          ? (err.error as Partial<LockoutErrorData>)
          : null;
      const retryAfter = data?.retryAfter;

      if (
        typeof retryAfter === 'number' &&
        Number.isFinite(retryAfter) &&
        retryAfter > 0
      ) {
        this.#startLockoutCountdown(retryAfter);
      }

      this.error.set(
        this.#resolveErrorMessage(err, 'errors.auth.accountLocked')
      );

      return;
    }

    if (
      err.status === 403 &&
      err.error?.errorKey === ErrorKeys.AUTH.EMAIL_NOT_VERIFIED
    ) {
      this.emailNotVerified.set(true);
      this.error.set(
        this.#resolveErrorMessage(err, 'errors.auth.emailNotVerified')
      );

      return;
    }

    this.error.set(
      this.#resolveErrorMessage(err, 'auth.login.errorCredentialsInvalid')
    );
  }

  #resolveErrorMessage(err: HttpErrorResponse, fallbackKey: string): string {
    return parseHttpErrorMessage(err, this.#translocoService, fallbackKey);
  }

  #startLockoutCountdown(seconds: number): void {
    this.#clearLockoutTimer();
    this.lockoutSeconds.set(seconds);

    this.#lockoutTimer = setInterval(() => {
      const remaining = this.lockoutSeconds() - 1;

      if (remaining <= 0) {
        this.#clearLockoutTimer();
        this.lockoutSeconds.set(0);
        this.error.set(null);
      } else {
        this.lockoutSeconds.set(remaining);
      }
    }, 1000);
  }

  #clearLockoutTimer(): void {
    if (this.#lockoutTimer) {
      clearInterval(this.#lockoutTimer);
      this.#lockoutTimer = null;
    }
  }
}
