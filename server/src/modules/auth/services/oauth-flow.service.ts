import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Cache } from 'cache-manager';
import { randomUUID } from 'crypto';
import {
  ErrorKeys,
  OAUTH_ERROR,
  REAUTH_PROOF_MAX_AGE_SECONDS,
  STEP_UP_OPERATION,
  TOKEN_PURPOSE,
  type CountryCode,
  type ErrorKey,
  type SignInRefusalReason,
  type StepUpOperation
} from '@app/shared/constants';
import type { OAuthResidenceRequiredResponse } from '@app/shared/types';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { isStepUpOperation } from '@app/shared/utils/step-up-operation';
import { signedTokenAccount } from '@app/shared/utils/token-revocation';
import { ApiError } from '../../../common/errors/api-error';
import { SingleUseTokenLedger } from '../../../common/utils/single-use-token-ledger';
import {
  AuditService,
  type AuditContext,
  type SignedInActor
} from '../../audit/audit.service';
import { RegionRegistryService } from '../../core/region-registry/region-registry.service';
import { MailService } from '../../mail/mail.service';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/services/users.service';
import { isEmailExistsConflict } from '../../users/utils/email-taken';
import {
  OAUTH_DATA_COOKIE,
  OAUTH_LINK_COOKIE,
  OAUTH_REAUTH_COOKIE,
  OAUTH_SIGNUP_COOKIE,
  REAUTH_PROOF_COOKIE
} from '../constants/oauth.constants';
import type { MfaRequiredResponseDto } from '../dtos/mfa.dto';
import { OAuthProvider } from '../enums/oauth-provider.enum';
import { AccountSecurityChangedEvent } from '../events/account-security-changed.event';
import { AccountRefusedException } from '../exceptions/account-refused.exception';
import { OAuthAuthenticationFailedException } from '../exceptions/oauth-authentication-failed.exception';
import type { OAuthUserProfile } from '../types/oauth-profile';
import type { ClaimedFlow } from '../utils/auth-cookies';
import {
  OAuthFailureAudit,
  type OAuthCallbackData,
  type OAuthIntentAccount,
  type ReauthIntentAccount
} from '../utils/oauth-failure-audit';
import { AuthService, type StepUpFactors } from './auth.service';
import { OAuthAccountService } from './oauth-account.service';
import { OAuthService } from './oauth.service';
import { PurposeTokenService } from './purpose-token.service';

const INTENT_MAX_AGE_SECONDS = 300;
const DATA_MAX_AGE_SECONDS = 60;
// The user reads the page and picks a country, so this outlives the exchange.
const SIGNUP_MAX_AGE_SECONDS = 600;

/** A signed value that the controller sends as a short-lived cookie. */
export interface OAuthCookie {
  base: string;
  value: string;
  maxAgeSeconds: number;
}

/** The answer to a provider callback: a page of the client and its cookies. */
export interface OAuthCallbackAnswer {
  path: string;
  cookies: OAuthCookie[];
}

/** An account that may sign in now, and the provider that proved it. */
export interface OAuthSignIn {
  user: User;
  provider: string;
}

function invalidOAuthData(): ApiError {
  return new ApiError(
    ErrorKeys.AUTH.INVALID_OAUTH_DATA,
    'Invalid or expired OAuth data'
  );
}

/** The `reason` of a row whose intent cookie did not verify. */
const INTENT_INVALID_REASON: SignInRefusalReason = 'intent_invalid';

/**
 * The `reason` of a link or step-up refusal of the service. The error key is
 * the answer to the client, and its text changes with the answer, so the
 * audit row gets a value of the refusal vocabulary instead.
 */
const OAUTH_REFUSAL_REASONS: Partial<Record<ErrorKey, SignInRefusalReason>> = {
  [ErrorKeys.AUTH.OAUTH_ALREADY_LINKED]: 'identity_linked_elsewhere',
  [ErrorKeys.AUTH.OAUTH_PROVIDER_ALREADY_LINKED]: 'provider_already_linked',
  [ErrorKeys.AUTH.REAUTH_REQUIRED]: 'identity_not_linked'
};

/** The `reason` of an audit row for a refused provider callback. */
function oauthFailureReason(error: unknown): SignInRefusalReason {
  if (error instanceof AccountRefusedException) {
    return error.refusal;
  }

  if (error instanceof OAuthAuthenticationFailedException) {
    return error.fault ? 'unexpected_error' : error.oauthError;
  }

  if (error instanceof ApiError) {
    return OAUTH_REFUSAL_REASONS[error.errorKey] ?? 'unexpected_error';
  }

  return 'unexpected_error';
}

/** The account that a refused provider callback names in its audit row. */
function oauthFailureTarget(error: unknown): { id: string } | null {
  if (error instanceof AccountRefusedException) {
    return { id: error.userId };
  }

  if (error instanceof OAuthAuthenticationFailedException && error.accountId) {
    return { id: error.accountId };
  }

  return null;
}

/**
 * The level rule of the global exception filter, applied here because the
 * callback answers with a redirect and no exception reaches that filter: a
 * refusal is a warning, a fault is an error with its stack.
 */
function logCallbackFailure(
  logger: Logger,
  {
    label,
    provider,
    error
  }: { label: string; provider: string; error: unknown }
): void {
  if (isRefusal(error)) {
    logger.warn(`${label} via ${provider}: ${error.message}`);

    return;
  }

  logger.error(`${label} via ${provider}`, error);
}

function isRefusal(error: unknown): error is Error {
  return (
    (error instanceof OAuthAuthenticationFailedException && !error.fault) ||
    (error instanceof HttpException && error.getStatus() < 500)
  );
}

/**
 * The provider flows: the sign-in, the sign-up, the link, the unlink and the
 * re-authentication. It knows no request and no response: the controller
 * reads and writes the cookies and sends the redirect.
 */
@Injectable()
export class OAuthFlowService {
  private readonly logger = new Logger(OAuthFlowService.name);

  private readonly dataLedger: SingleUseTokenLedger;
  private readonly signupLedger: SingleUseTokenLedger;

  constructor(
    private readonly oauthService: OAuthService,
    private readonly oauthAccountService: OAuthAccountService,
    private readonly authService: AuthService,
    private readonly usersService: UsersService,
    private readonly purposeTokens: PurposeTokenService,
    private readonly regionRegistry: RegionRegistryService,
    private readonly failureAudit: OAuthFailureAudit,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(CACHE_MANAGER) cache: Cache
  ) {
    this.dataLedger = new SingleUseTokenLedger(
      cache,
      'oauth-data:spent:',
      this.logger
    );
    this.signupLedger = new SingleUseTokenLedger(
      cache,
      'oauth-signup:spent:',
      this.logger
    );
  }

  /**
   * A linked provider is a sign-in credential that outlives every session; only
   * an unlink or an account recovery deletes it. A stolen session must
   * therefore not be able to plant one, so this demands the same fresh proof of
   * identity the other credential changes do.
   */
  async startLink(
    actor: SignedInActor,
    stepUp: StepUpFactors
  ): Promise<OAuthCookie> {
    await this.assertStepUp(actor, {
      stepUp,
      operation: STEP_UP_OPERATION.OAUTH_LINK
    });

    return {
      base: OAUTH_LINK_COOKIE,
      value: this.purposeTokens.sign(
        { sub: actor.actorId, email: actor.actorEmail },
        {
          purpose: TOKEN_PURPOSE.OAUTH_LINK,
          expiresIn: INTENT_MAX_AGE_SECONDS
        }
      ),
      maxAgeSeconds: INTENT_MAX_AGE_SECONDS
    };
  }

  /**
   * Starts a step-up re-authentication for an account that holds no password.
   * The operation travels in the intent token, so the proof the callback mints
   * is bound to the change the user asked for and authorizes nothing else.
   */
  startReauth(actor: SignedInActor, operation: StepUpOperation): OAuthCookie {
    return {
      base: OAUTH_REAUTH_COOKIE,
      value: this.purposeTokens.sign(
        { sub: actor.actorId, email: actor.actorEmail, operation },
        {
          purpose: TOKEN_PURPOSE.OAUTH_REAUTH,
          expiresIn: INTENT_MAX_AGE_SECONDS
        }
      ),
      maxAgeSeconds: INTENT_MAX_AGE_SECONDS
    };
  }

  /**
   * Removing a provider is a credential change in the same way that adding one
   * is: the row it deletes is a sign-in method, and a stolen session must not
   * be able to strip the owner of one. So it demands the same fresh proof of
   * identity the link demands.
   */
  async unlink(
    provider: string,
    { actor, stepUp }: { actor: SignedInActor; stepUp: StepUpFactors }
  ): Promise<void> {
    if (!Object.values(OAuthProvider).includes(provider as OAuthProvider)) {
      throw new ApiError(
        ErrorKeys.AUTH.INVALID_OAUTH_PROVIDER,
        `Invalid OAuth provider: ${provider}`
      );
    }

    await this.assertStepUp(actor, {
      stepUp,
      operation: STEP_UP_OPERATION.OAUTH_UNLINK
    });

    const { email, locale } = await this.oauthAccountService.unlinkProvider(
      actor.actorId,
      provider
    );

    this.auditService.logFireAndForget({
      action: AuditAction.OAUTH_UNLINK,
      ...actor,
      targetId: actor.actorId,
      targetType: 'User',
      details: { provider }
    });

    this.mailService
      .sendOAuthUnlinkedNotification(email, provider, {
        locale,
        ip: actor.context.ip
      })
      .catch((err) =>
        this.logger.error('Failed to send provider-unlinked notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(actor.actorId, {
        kind: 'provider_unlinked',
        payload: { provider, source: 'self' }
      })
    );
  }

  /** Never throws: a refused callback is a redirect that names the error. */
  async completeCallback(
    profile: OAuthUserProfile,
    { flow, context }: { flow: ClaimedFlow; context: AuditContext }
  ): Promise<OAuthCallbackAnswer> {
    switch (flow.kind) {
      case 'reauth':
        return this.completeReauth(profile, { token: flow.token, context });
      case 'link':
        return this.completeLink(profile, { token: flow.token, context });
      case 'login':
        return this.completeSignIn(profile, context);
    }
  }

  /**
   * Spends the `oauth_data` cookie of the callback. An answer with no `user`
   * goes to the client as it is: no session exists for it yet.
   *
   * The caller issues the session here and not at the callback: only this
   * request carries the refresh cookie of the session it replaces, which must
   * end before the session limit counts the new one.
   */
  async exchange(
    cookie: string,
    context: AuditContext
  ): Promise<
    OAuthSignIn | MfaRequiredResponseDto | OAuthResidenceRequiredResponse
  > {
    const { data, issuedAtMs } = await this.spendData(cookie, context);

    // The account carries a second factor, so the round trip bought only the
    // right to present a code.
    if ('mfaRequired' in data) {
      return data;
    }

    // No account exists yet: POST /auth/oauth/signup creates it once the user
    // declares the country of residence.
    if ('residenceRequired' in data) {
      return data;
    }

    // The account can have been refused since the callback. The answer is the
    // one of a bad cookie, so the exchange leaks no account state.
    const user = await this.usersService.findById(data.userId);
    const verdict = signedTokenAccount(user, issuedAtMs);

    if ('refusal' in verdict) {
      // The signed cookie names the account, so the row names it too.
      this.failureAudit.loginFailure(
        { provider: data.provider, reason: verdict.refusal, context },
        { id: data.userId }
      );

      throw invalidOAuthData();
    }

    return { user: verdict.user, provider: data.provider };
  }

  /**
   * Creates the account of the provider identity that the callback held in
   * the `oauth_signup` cookie. The account may sign in only when the provider
   * asserted the address; else the refusal is `errors.auth.emailNotVerified`.
   *
   * `onCookieSpent` runs once the cookie has no more use. A refused country
   * keeps it, so the user corrects the country with no second round trip.
   */
  async signUp(
    cookie: string,
    {
      residenceCountry,
      context,
      onCookieSpent
    }: {
      residenceCountry: CountryCode;
      context: AuditContext;
      onCookieSpent: () => void;
    }
  ): Promise<OAuthSignIn> {
    let payload: { jti?: string; profile: OAuthUserProfile } | null;

    try {
      payload = this.purposeTokens.verify<{
        jti?: string;
        profile: OAuthUserProfile;
      }>(cookie, TOKEN_PURPOSE.OAUTH_SIGNUP);
    } catch {
      payload = null;
    }

    if (!payload?.jti) {
      onCookieSpent();

      throw invalidOAuthData();
    }

    const { jti, profile } = payload;

    // The verdict depends on the country only and writes no audit row, as at
    // registration.
    await this.regionRegistry.assertServesCountry(residenceCountry);

    onCookieSpent();

    // A cleared cookie is spent only in this browser; a value captured before
    // this request is refused by the ledger.
    if (!(await this.signupLedger.claim(jti, SIGNUP_MAX_AGE_SECONDS * 1000))) {
      throw invalidOAuthData();
    }

    const user = await this.createAccount(profile, {
      residenceCountry,
      context
    });

    // The account exists and the verification mail is sent, as at
    // registration; the session waits for the owner of the mailbox.
    if (!user.isEmailVerified) {
      this.failureAudit.loginFailure(
        {
          provider: profile.provider,
          reason: OAUTH_ERROR.EMAIL_NOT_VERIFIED,
          context
        },
        { id: user.id }
      );

      throw new ApiError(
        ErrorKeys.AUTH.EMAIL_NOT_VERIFIED,
        'Please verify your email address before logging in'
      );
    }

    return { user, provider: profile.provider };
  }

  private async assertStepUp(
    actor: SignedInActor,
    { stepUp, operation }: { stepUp: StepUpFactors; operation: StepUpOperation }
  ): Promise<void> {
    await this.authService.assertStepUpForUser(actor.actorId, {
      currentPassword: stepUp.currentPassword,
      reauthProof: stepUp.reauthProof,
      operation,
      totpCode: stepUp.code,
      auditContext: actor.context
    });
  }

  private async spendData(
    cookie: string,
    context: AuditContext
  ): Promise<{ data: OAuthCallbackData; issuedAtMs: number }> {
    try {
      const payload = this.purposeTokens.verify<{
        jti?: string;
        data: OAuthCallbackData;
      }>(cookie, TOKEN_PURPOSE.OAUTH_DATA);

      if (!payload) {
        throw new Error('Invalid OAuth data token');
      }

      const { jti, data, issuedAtMs } = payload;

      if (!jti) {
        throw new Error('Missing token id');
      }

      // A value captured before the exchange stays valid for the rest of its
      // life unless the server records that it was already spent.
      if (
        !(await this.dataLedger.claim(jti, DATA_MAX_AGE_SECONDS * 1000, () =>
          this.failureAudit.replayedExchange(data, context)
        ))
      ) {
        throw new Error('OAuth data already exchanged');
      }

      return { data, issuedAtMs };
    } catch {
      throw invalidOAuthData();
    }
  }

  private async createAccount(
    profile: OAuthUserProfile,
    {
      residenceCountry,
      context
    }: { residenceCountry: CountryCode; context: AuditContext }
  ): Promise<User> {
    try {
      return await this.oauthService.createOAuthUser(profile, {
        residenceCountry,
        auditContext: context
      });
    } catch (error) {
      // The row the callback writes when the address is taken at that time.
      if (isEmailExistsConflict(error)) {
        this.failureAudit.loginFailure(
          {
            provider: profile.provider,
            reason: OAUTH_ERROR.EMAIL_ALREADY_REGISTERED,
            context
          },
          null
        );
      }

      throw error;
    }
  }

  private async completeSignIn(
    profile: OAuthUserProfile,
    context: AuditContext
  ): Promise<OAuthCallbackAnswer> {
    const { provider } = profile;

    try {
      const result = await this.oauthService.loginWithOAuth(profile, context);
      const cookies: OAuthCookie[] = [];

      // No session and no success row yet: /exchange writes both when it
      // finishes the sign-in, and POST /auth/mfa/verify does for a challenge.
      let data: OAuthCallbackData;

      if ('signupProfile' in result) {
        cookies.push({
          base: OAUTH_SIGNUP_COOKIE,
          value: this.purposeTokens.sign(
            { profile: result.signupProfile, jti: randomUUID() },
            {
              purpose: TOKEN_PURPOSE.OAUTH_SIGNUP,
              expiresIn: SIGNUP_MAX_AGE_SECONDS
            }
          ),
          maxAgeSeconds: SIGNUP_MAX_AGE_SECONDS
        });
        data = { residenceRequired: true };
      } else if ('mfaRequired' in result) {
        data = result;
      } else {
        data = { userId: result.id, provider };
      }

      cookies.push({
        base: OAUTH_DATA_COOKIE,
        value: this.purposeTokens.sign(
          { data, jti: randomUUID() },
          {
            purpose: TOKEN_PURPOSE.OAUTH_DATA,
            expiresIn: DATA_MAX_AGE_SECONDS
          }
        ),
        maxAgeSeconds: DATA_MAX_AGE_SECONDS
      });

      return { path: '/oauth/callback', cookies };
    } catch (error) {
      this.failureAudit.loginFailure(
        { provider, reason: oauthFailureReason(error), context },
        oauthFailureTarget(error)
      );
      logCallbackFailure(this.logger, {
        label: 'OAuth callback error',
        provider,
        error
      });

      const oauthError =
        error instanceof OAuthAuthenticationFailedException
          ? error.oauthError
          : OAUTH_ERROR.AUTH_FAILED;

      return { path: `/login?oauth_error=${oauthError}`, cookies: [] };
    }
  }

  /**
   * Turns one completed provider round trip into a short-lived proof that the
   * caller re-authenticated. It mints no session and links nothing, so the
   * worst a stolen intent can produce is a proof for an account whose provider
   * identity the attacker already controls.
   *
   * The proof repeats the operation the intent declared. A proof minted to
   * change an address therefore cannot bind a password.
   */
  private async completeReauth(
    { provider, providerId }: OAuthUserProfile,
    { token, context }: { token: string; context: AuditContext }
  ): Promise<OAuthCallbackAnswer> {
    let payload: (ReauthIntentAccount & { issuedAtMs: number }) | null = null;

    try {
      payload = this.purposeTokens.verify<ReauthIntentAccount>(
        token,
        TOKEN_PURPOSE.OAUTH_REAUTH
      );

      if (!payload) {
        throw new OAuthAuthenticationFailedException(OAUTH_ERROR.REAUTH_FAILED);
      }

      const { sub, operation, issuedAtMs } = payload;

      if (!isStepUpOperation(operation)) {
        throw new Error('Re-authentication token names no known operation');
      }

      await this.oauthService.assertReauthenticated(
        sub,
        { provider, providerId },
        issuedAtMs
      );

      // The id is what the single-use ledger records, so a value captured
      // before the change is refused once the owner has spent it.
      const proof = this.purposeTokens.sign(
        { sub, operation, jti: randomUUID() },
        {
          purpose: TOKEN_PURPOSE.REAUTH_PROOF,
          expiresIn: REAUTH_PROOF_MAX_AGE_SECONDS
        }
      );

      return {
        path: '/profile?reauth=ok',
        cookies: [
          {
            base: REAUTH_PROOF_COOKIE,
            value: proof,
            maxAgeSeconds: REAUTH_PROOF_MAX_AGE_SECONDS
          }
        ]
      };
    } catch (error) {
      this.failureAudit.stepUpFailure(
        {
          provider,
          reason: payload ? oauthFailureReason(error) : INTENT_INVALID_REASON,
          context
        },
        payload ?? undefined
      );
      logCallbackFailure(this.logger, {
        label: 'OAuth re-authentication error',
        provider,
        error
      });

      return {
        path: `/profile?oauth_error=${OAUTH_ERROR.REAUTH_FAILED}`,
        cookies: []
      };
    }
  }

  private async completeLink(
    { provider, providerId }: OAuthUserProfile,
    { token, context }: { token: string; context: AuditContext }
  ): Promise<OAuthCallbackAnswer> {
    let account: OAuthIntentAccount | undefined;

    try {
      const payload = this.purposeTokens.verify<OAuthIntentAccount>(
        token,
        TOKEN_PURPOSE.OAUTH_LINK
      );

      if (!payload) {
        throw new OAuthAuthenticationFailedException(OAUTH_ERROR.LINK_FAILED);
      }

      account = { sub: payload.sub, email: payload.email };

      await this.oauthService.linkOAuthToUser(
        account.sub,
        { provider, providerId },
        { linkTokenIssuedAtMs: payload.issuedAtMs, auditContext: context }
      );

      return { path: `/profile?oauth_linked=${provider}`, cookies: [] };
    } catch (error) {
      this.failureAudit.linkFailure(
        {
          provider,
          reason: account ? oauthFailureReason(error) : INTENT_INVALID_REASON,
          context
        },
        account
      );
      logCallbackFailure(this.logger, {
        label: 'OAuth link error',
        provider,
        error
      });

      return {
        path: `/profile?oauth_error=${OAUTH_ERROR.LINK_FAILED}`,
        cookies: []
      };
    }
  }
}
