import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Cache } from 'cache-manager';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { DataSource, IsNull } from 'typeorm';
import { UsersService } from '../../users/services/users.service';
import { RegisterDto } from '../dtos/register.dto';
import { User } from '../../users/entities/user.entity';
import { addUserRole } from '../../users/utils/user-roles';
import { UserCreatedEvent } from '../../users/events/user-created.event';
import { UserUpdatedEvent } from '../../users/events/user-updated.event';
import {
  addressTakenWhere,
  emailExistsConflict,
  isEmailExistsConflict
} from '../../users/utils/email-taken';
import { RefreshToken } from '../entities/refresh-token.entity';
import { AccountSecurityChangedEvent } from '../events/account-security-changed.event';
import { LocalAuthRequest } from '../types/auth.request';
import { RefreshTokenService } from './refresh-token.service';
import { RoleService } from './role.service';
import { SessionIssuerService } from './session-issuer.service';
import { TokenGeneratorService } from './token-generator.service';
import { MailService } from '../../mail/mail.service';
import {
  AuditService,
  AuditContext,
  AuditLogParams
} from '../../audit/audit.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { RegionRegistryService } from '../../core/region-registry/region-registry.service';
import { BreachedPasswordService } from '../breached-password/breached-password.service';
import { MfaService } from './mfa.service';
import { OAuthAccountService } from './oauth-account.service';
import { FailedAttemptCounter } from '../../../common/utils/failed-attempt-counter';
import { hashToken } from '../../../common/utils/hash-token';
import { lockedException } from '../../../common/utils/locked-exception';
import { ApiError } from '../../../common/errors/api-error';
import {
  hashPassword,
  PasswordHashVersion,
  prehashPassword,
  verifyPassword
} from '../../../common/utils/password-hash';
import { SingleUseTokenLedger } from '../../../common/utils/single-use-token-ledger';
import { issueMailedToken } from '../../../common/utils/issue-mailed-token.util';
import { withTransaction } from '../../../common/utils/with-transaction.util';
import { isUniqueViolation } from '../../../common/utils/is-unique-violation.util';
import {
  BCRYPT_SALT_ROUNDS,
  EMAIL_CHANGE_TOKEN_EXPIRY_MS,
  ErrorKeys,
  type ErrorKey,
  LOCKOUT_DURATION_MS,
  MAX_FAILED_ATTEMPTS,
  REAUTH_PROOF_MAX_AGE_SECONDS,
  RESET_TOKEN_EXPIRY_MS,
  STEP_UP_OPERATION,
  SYSTEM_ROLES,
  TOKEN_PURPOSE,
  VERIFICATION_TOKEN_EXPIRY_MS,
  type CountryCode,
  type SignInRefusalReason,
  type StepUpOperation
} from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import {
  accountRefusal,
  stampedBeforeRevocation,
  type SignedTokenRefusal
} from '@app/shared/utils/token-revocation';
import { InitiateEmailChangeDto } from '../dtos/initiate-email-change.dto';
import {
  issuedBeforeMinIat,
  readJwtMinIat
} from '../jwt-module-options.factory';
import { PurposeTokenService } from './purpose-token.service';
import {
  normalizeIpAddress,
  type SessionClient
} from '../utils/session-client';
import { SYSTEM_ABILITY } from '../casl/app-ability';

type ConfirmEmailChangeOutcome =
  | {
      kind: 'applied';
      userId: string;
      previous: User;
      oldEmail: string;
      newEmail: string;
      locale: string;
      verified: boolean;
    }
  | { kind: 'expired'; userId: string }
  | { kind: 'conflict'; userId: string };

/** The key and the message of one refusal, before it becomes an `ApiError`. */
interface Refusal {
  key: ErrorKey;
  message: string;
}

const INVALID_REFRESH_TOKEN: Refusal = {
  key: ErrorKeys.AUTH.INVALID_REFRESH_TOKEN,
  message: 'Invalid refresh token'
};

/** The answer of a refresh whose account can no longer sign in. */
const REFRESH_ACCOUNT_REFUSALS: Record<
  Exclude<SignedTokenRefusal, 'session_revoked'>,
  Refusal
> = {
  account_not_found: {
    key: ErrorKeys.AUTH.USER_NOT_FOUND,
    message: 'User not found'
  },
  account_deactivated: {
    key: ErrorKeys.AUTH.USER_DEACTIVATED,
    message: 'User account is deactivated'
  }
};

const ENUMERATION_SAFE_INITIATE_RESPONSE = {
  message:
    'If the new email is available, a confirmation link has been sent to it.'
};

const ENUMERATION_SAFE_RESEND_RESPONSE = {
  message:
    'If an account with that email exists and is not yet verified, a verification email has been sent.'
};

const ENUMERATION_SAFE_FORGOT_RESPONSE = {
  message:
    'If an account with that email exists, a password reset link has been sent.'
};

/**
 * Bars the account, not the caller. The step-up routes are throttled by client
 * address, so a caller who already holds a session buys a fresh budget of
 * password guesses with every address it adds. The namespace is its own: a
 * spent budget here never shuts the owner out of `POST /auth/login`.
 */
const STEP_UP_PASSWORD_FAILURE_KEY_PREFIX = 'step-up:password-failures:';

/** The factors of a request body and the proof of a provider round trip. */
export interface StepUpFactors {
  currentPassword?: string;
  code?: string;
  reauthProof?: string;
}

/** What a caller offers to prove itself again before a sensitive write. */
export interface StepUpRequest {
  operation: StepUpOperation;
  currentPassword?: string;
  reauthProof?: string;
  totpCode?: string;
  auditContext?: AuditContext;
}

/** The outcome of one step-up, and the brake that attempt may have tripped. */
interface StepUpVerdict {
  /** The factor that refused the caller, or null when the caller proved itself. */
  factor: 'password' | 'reauth_proof' | 'code' | null;
  /** How long the account stays barred, set only when this attempt barred it. */
  lockedMs?: number;
}

/**
 * The answer for each factor that can refuse a step-up. The session of the
 * request is valid and only the extra proof is not, so it is a refusal and
 * not an Unauthorized: on a session route the client takes an Unauthorized
 * as an expired session.
 */
const STEP_UP_REFUSALS: Record<
  NonNullable<StepUpVerdict['factor']>,
  Refusal
> = {
  reauth_proof: {
    key: ErrorKeys.AUTH.REAUTH_REQUIRED,
    message: 'Confirm it is you with your sign-in provider, then try again'
  },
  password: {
    key: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD,
    message: 'Current password is incorrect'
  },
  code: {
    key: ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE,
    message: 'Verification code is incorrect'
  }
};

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private readonly reauthProofLedger: SingleUseTokenLedger;

  private readonly stepUpPasswordFailures: FailedAttemptCounter;

  constructor(
    private dataSource: DataSource,
    private usersService: UsersService,
    private configService: ConfigService,
    private refreshTokenService: RefreshTokenService,
    private roleService: RoleService,
    private tokenGenerator: TokenGeneratorService,
    private mailService: MailService,
    private auditService: AuditService,
    private metricsService: MetricsService,
    private sessionIssuer: SessionIssuerService,
    private purposeTokens: PurposeTokenService,
    private breachedPasswordService: BreachedPasswordService,
    private mfaService: MfaService,
    private oauthAccountService: OAuthAccountService,
    private regionRegistry: RegionRegistryService,
    private eventEmitter: EventEmitter2,
    @Inject(CACHE_MANAGER) cache: Cache
  ) {
    this.reauthProofLedger = new SingleUseTokenLedger(
      cache,
      'reauth-proof:spent:',
      this.logger
    );
    this.stepUpPasswordFailures = new FailedAttemptCounter(
      cache,
      STEP_UP_PASSWORD_FAILURE_KEY_PREFIX,
      this.logger
    );
  }

  // Dummy hash for constant-time rejection (prevents timing attacks).
  // Derived from BCRYPT_SALT_ROUNDS so its cost can never drift from real
  // password hashes - a cost mismatch would reopen the timing oracle.
  // Pre-hashed like a current row, so an unusable address pays the same
  // HMAC and bcrypt as a real one.
  private static readonly DUMMY_HASH = bcrypt.hashSync(
    prehashPassword('dummy-password-for-timing-equalization'),
    BCRYPT_SALT_ROUNDS
  );

  async validateUser(
    email: string,
    password: string,
    context: AuditContext
  ): Promise<User> {
    const user = await this.usersService.findByEmail(email);

    // The dummy comparison keeps an unusable address as slow as a wrong password.
    if (!user || !user.isActive || !user.password) {
      await verifyPassword(
        password,
        AuthService.DUMMY_HASH,
        PasswordHashVersion.PREHASHED
      );
      throw this.invalidCredentials(email, {
        failedLoginAttempts: null,
        context
      });
    }

    if (user.lockedUntil) {
      if (user.lockedUntil.getTime() > Date.now()) {
        // Answer before the password is checked: two answers for a right and a
        // wrong guess would let a locked account keep taking guesses.
        throw this.lockedLogin(
          { email, userId: user.id, lockedUntil: user.lockedUntil, context },
          {
            reason: 'account_locked'
          }
        );
      }

      // The window elapsed. Left at the threshold, one wrong password per window
      // would keep any known account locked indefinitely.
      await this.usersService.resetLoginAttempts(user.id);
    }

    // Take the slot before checking the password: a read-then-check lets a
    // concurrent burst all see the same open budget and all be checked.
    const { failedLoginAttempts, lockedUntil } =
      await this.usersService.incrementFailedAttemptsAndLockIfNeeded(
        user.id,
        MAX_FAILED_ATTEMPTS,
        LOCKOUT_DURATION_MS
      );

    if (failedLoginAttempts > MAX_FAILED_ATTEMPTS && lockedUntil) {
      throw this.lockedLogin(
        { email, userId: user.id, lockedUntil, context },
        {
          reason: 'account_locked'
        }
      );
    }

    const valid = await verifyPassword(
      password,
      user.password,
      user.passwordHashVersion
    );

    if (!valid) {
      if (failedLoginAttempts >= MAX_FAILED_ATTEMPTS && lockedUntil) {
        throw this.lockedLogin(
          { email, userId: user.id, lockedUntil, context },
          {
            reason: 'account_locked_after_max_attempts',
            failedLoginAttempts
          }
        );
      }

      throw this.invalidCredentials(email, { failedLoginAttempts, context });
    }

    // Before the verification check: five correct passwords must not lock an
    // unverified account.
    await this.usersService.resetLoginAttempts(user.id);

    // Check email verification
    if (!user.isEmailVerified) {
      this.auditService.logFireAndForget({
        action: AuditAction.USER_LOGIN_FAILURE,
        actorEmail: email,
        targetId: user.id,
        targetType: 'User',
        details: {
          reason: 'email_not_verified' satisfies SignInRefusalReason
        },
        context
      });
      this.metricsService.recordAuthEvent('login_failure');
      throw new ApiError(
        ErrorKeys.AUTH.EMAIL_NOT_VERIFIED,
        'Please verify your email address before logging in'
      );
    }

    // Return the User entity itself so ClassSerializerInterceptor can apply
    // @Exclude() / @Expose({ groups: [...] }) decorators downstream. Manually
    // building a plain object would bypass those decorators and leak fields
    // such as failedLoginAttempts / lockedUntil into the login response.
    return user;
  }

  /**
   * Turns a proven identity into a session. It is deliberately unaware of which
   * factors were checked: the password path and the second-factor path both
   * arrive here only once every gate the account carries has been passed.
   */
  async login(user: LocalAuthRequest['user'], client: SessionClient) {
    return this.sessionIssuer.issueSession(user, client);
  }

  async register(
    registerDto: RegisterDto,
    auditContext?: AuditContext
  ): Promise<{ message: string }> {
    // First: the verdict depends on the country only, so it says nothing about
    // the address, and a refused resident costs no breach lookup.
    await this.regionRegistry.assertServesCountry(registerDto.residenceCountry);

    // Ahead of the address conflict below, so the caller reads the same verdict
    // whether or not the address happens to be taken, and ahead of the hash so
    // a refused password never costs a bcrypt round.
    await this.breachedPasswordService.assertNotBreached(
      registerDto.password,
      registerDto
    );

    // Compute hash outside the transaction (CPU-intensive, no DB involvement)
    const { hash: hashedPassword, version: passwordHashVersion } =
      await hashPassword(registerDto.password);
    const { rawToken, hashedToken, expiresAt } = issueMailedToken(
      VERIFICATION_TOKEN_EXPIRY_MS
    );

    // Create user and set verification token atomically so a partial failure
    // never leaves a user without a token (which would prevent email verification).
    let user: User;

    try {
      user = await withTransaction(this.dataSource, async (manager) => {
        const existing = await manager.findOne(User, {
          where: addressTakenWhere(registerDto.email)
        });

        if (existing) {
          throw emailExistsConflict();
        }

        let newUser: User;

        try {
          newUser = await manager.save(User, {
            ...registerDto,
            password: hashedPassword,
            passwordHashVersion,
            emailVerificationToken: hashedToken,
            emailVerificationExpiresAt: expiresAt
          });
        } catch (error: unknown) {
          if (isUniqueViolation(error)) throw emailExistsConflict();

          throw error;
        }

        // Assign default 'user' role
        const userRole = await this.roleService.findRoleByName(
          SYSTEM_ROLES.USER
        );

        await addUserRole(manager, { userId: newUser.id, roleId: userRole.id });

        return newUser;
      });
    } catch (error: unknown) {
      // Both conflict throw sites sit inside the callback, so catching around
      // the call audits either of them in one place.
      if (isEmailExistsConflict(error)) {
        this.auditService.logFireAndForget({
          action: AuditAction.USER_REGISTER_CONFLICT,
          actorEmail: registerDto.email,
          context: auditContext
        });
      }

      throw error;
    }

    this.auditService.logFireAndForget({
      action: AuditAction.USER_REGISTER,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      context: auditContext
    });

    this.metricsService.recordAuthEvent('register');
    this.eventEmitter.emit(
      UserCreatedEvent.name,
      new UserCreatedEvent(user.id)
    );

    // Send verification email (fire-and-forget — delivery failure is non-fatal)
    this.mailService
      .sendEmailVerification(user.email, rawToken, user.locale)
      .catch((err) =>
        this.logger.error('Failed to send verification email', err)
      );

    return {
      message:
        'Registration successful. Please check your email to verify your account.'
    };
  }

  /**
   * The one declaration of the country of residence of an account that has
   * none. The country is checked first, as at registration, so a refused
   * country writes nothing and the owner can choose again.
   */
  async declareResidence(
    userId: string,
    {
      residenceCountry,
      auditContext
    }: { residenceCountry: CountryCode; auditContext?: AuditContext }
  ): Promise<User> {
    await this.regionRegistry.assertServesCountry(residenceCountry);

    const user = await this.writeResidence(userId, {
      country: residenceCountry,
      expected: null,
      auditContext
    });

    if (!user) {
      throw new ApiError(
        ErrorKeys.AUTH.RESIDENCE_ALREADY_DECLARED,
        'The country of residence is already declared'
      );
    }

    return user;
  }

  /**
   * A change of the declared country by its owner. A first declaration needs
   * no proof, because it grants nothing; a change replaces a legal record, so
   * it needs the step-up of the account, and the owner gets a notice. The
   * region is checked first, so a refused country spends no factor. The same
   * country writes nothing and sends nothing.
   */
  async changeResidence(
    userId: string,
    {
      residenceCountry,
      factors,
      auditContext
    }: {
      residenceCountry: CountryCode;
      factors: StepUpFactors;
      auditContext?: AuditContext;
    }
  ): Promise<User> {
    await this.regionRegistry.assertServesCountry(residenceCountry);

    const verified = await this.assertStepUpForUser(userId, {
      currentPassword: factors.currentPassword,
      reauthProof: factors.reauthProof,
      operation: STEP_UP_OPERATION.RESIDENCE_CHANGE,
      totpCode: factors.code,
      auditContext
    });
    const previous = verified.residenceCountry;

    if (previous === residenceCountry) return verified;

    const user = await this.writeResidence(userId, {
      country: residenceCountry,
      expected: previous,
      auditContext
    });

    if (!user) {
      throw new ApiError(
        ErrorKeys.AUTH.RESIDENCE_CONFLICT,
        'The country of residence changed during this request'
      );
    }

    this.mailService
      .sendResidenceChangedNotification(user.email, {
        previous,
        current: residenceCountry,
        locale: user.locale,
        ip: auditContext?.ip
      })
      .catch((err) =>
        this.logger.error('Failed to send residence-changed notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(user.id, {
        kind: 'residence_changed',
        payload: {}
      })
    );

    return user;
  }

  /** One audited write of the country; null when it moved since the read. */
  private async writeResidence(
    userId: string,
    {
      country,
      expected,
      auditContext
    }: {
      country: CountryCode;
      expected: CountryCode | null;
      auditContext?: AuditContext;
    }
  ): Promise<User | null> {
    const user = await this.usersService.declareResidence(userId, {
      country,
      expected,
      audit: (written) => [
        {
          action: AuditAction.USER_UPDATE,
          actorId: userId,
          actorEmail: written.email,
          targetId: userId,
          targetType: 'User',
          details: { changedFields: ['residenceCountry'], source: 'self' },
          context: auditContext
        }
      ]
    });

    if (user) {
      this.eventEmitter.emit(
        UserUpdatedEvent.name,
        new UserUpdatedEvent(userId)
      );
    }

    return user;
  }

  async verifyEmail(
    token: string,
    auditContext?: AuditContext
  ): Promise<{ message: string }> {
    const hashedToken = hashToken(token);
    const user =
      await this.usersService.findByEmailVerificationToken(hashedToken);
    const invalidToken = new ApiError(
      ErrorKeys.AUTH.INVALID_VERIFICATION_TOKEN,
      'Invalid or expired verification token'
    );

    // A deactivated account is refused like an unknown token, matching
    // resetPassword, so the response reveals no account state.
    if (!user || !user.isActive) {
      throw invalidToken;
    }

    if (
      user.emailVerificationExpiresAt &&
      user.emailVerificationExpiresAt.getTime() < Date.now()
    ) {
      throw new ApiError(
        ErrorKeys.AUTH.VERIFICATION_TOKEN_EXPIRED,
        'Verification token has expired. Please request a new one.'
      );
    }

    const verified = await this.usersService.markEmailVerified(user.id, {
      emailVerificationToken: hashedToken
    });

    if (!verified) {
      throw invalidToken;
    }

    this.auditService.logFireAndForget({
      action: AuditAction.EMAIL_VERIFIED,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { source: 'link' },
      context: auditContext
    });

    return { message: 'Email verified successfully' };
  }

  async resendVerificationEmail(
    email: string,
    auditContext?: AuditContext
  ): Promise<{ message: string }> {
    const user = await this.usersService.findByEmail(email);

    // Always return success to prevent email enumeration. A deactivated account
    // gets no new token either, matching the isActive gate in forgotPassword:
    // the address it would verify still cannot sign in.
    if (!user || !user.isActive || user.isEmailVerified) {
      return ENUMERATION_SAFE_RESEND_RESPONSE;
    }

    const { rawToken, hashedToken, expiresAt } = issueMailedToken(
      VERIFICATION_TOKEN_EXPIRY_MS
    );

    const issued = await this.usersService.setEmailVerificationToken(user.id, {
      email: user.email,
      hashedToken,
      expiresAt
    });

    // The row changed after the read: the address moved, was verified, or the
    // account was deactivated. The same answer as for any of those states.
    if (!issued) {
      return ENUMERATION_SAFE_RESEND_RESPONSE;
    }

    this.auditService.logFireAndForget({
      action: AuditAction.EMAIL_VERIFICATION_RESEND,
      actorEmail: email,
      targetId: user.id,
      targetType: 'User',
      context: auditContext
    });

    this.mailService
      .sendEmailVerification(user.email, rawToken, user.locale)
      .catch((err) =>
        this.logger.error('Failed to resend verification email', err)
      );

    return ENUMERATION_SAFE_RESEND_RESPONSE;
  }

  async forgotPassword(
    email: string,
    auditContext?: AuditContext
  ): Promise<{ message: string }> {
    const user = await this.usersService.findByEmail(email);

    // Always return success to prevent email enumeration
    if (!user || !user.isActive) {
      return ENUMERATION_SAFE_FORGOT_RESPONSE;
    }

    const { rawToken, hashedToken, expiresAt } = issueMailedToken(
      RESET_TOKEN_EXPIRY_MS
    );

    const issued = await this.usersService.setPasswordResetToken(user.id, {
      email: user.email,
      hashedToken,
      expiresAt
    });

    // The address moved or the account was deactivated after the read: the
    // mailbox that asked no longer owns the account.
    if (!issued) {
      return ENUMERATION_SAFE_FORGOT_RESPONSE;
    }

    this.auditService.logFireAndForget({
      action: AuditAction.PASSWORD_RESET_REQUEST,
      actorEmail: email,
      targetId: user.id,
      targetType: 'User',
      context: auditContext
    });

    this.mailService
      .sendPasswordReset(user.email, rawToken, user.locale)
      .catch((err) =>
        this.logger.error('Failed to send password reset email', err)
      );

    return ENUMERATION_SAFE_FORGOT_RESPONSE;
  }

  async resetPassword(
    token: string,
    newPassword: string,
    auditContext?: AuditContext
  ): Promise<{ message: string }> {
    const hashedToken = hashToken(token);
    const user = await this.usersService.findByPasswordResetToken(hashedToken);

    // Deactivation must also void a reset token issued while the account was
    // still active, matching the isActive gate in forgotPassword. The response
    // stays identical to the not-found case so it reveals no account state.
    if (!user || !user.isActive) {
      throw new ApiError(
        ErrorKeys.AUTH.INVALID_RESET_TOKEN,
        'Invalid or expired password reset token'
      );
    }

    if (
      user.passwordResetExpiresAt &&
      user.passwordResetExpiresAt.getTime() < Date.now()
    ) {
      throw new ApiError(
        ErrorKeys.AUTH.RESET_TOKEN_EXPIRED,
        'Password reset token has expired. Please request a new one.'
      );
    }

    // After the token checks: the token is what authorises this call, and an
    // invalid one must not buy an outbound lookup.
    await this.breachedPasswordService.assertNotBreached(newPassword, user);

    // Compute hash outside the transaction (CPU-intensive, no DB involvement)
    const { hash: hashedPassword, version: passwordHashVersion } =
      await hashPassword(newPassword);

    // Update password, clear reset token, and invalidate all sessions atomically.
    // Without a transaction, a failure between steps could leave the account in an
    // inconsistent state (e.g. password changed but old sessions still active).
    const { removedProviders, verified } = await withTransaction(
      this.dataSource,
      async (manager) => {
        // Keyed on the token too: a password change or an ownership change that
        // lands between the lookup above and this write clears the token, and
        // the stale reset must then lose instead of overwriting it. The throw
        // stays inside the transaction so the session delete rolls back with it.
        const consumed = await manager.update(
          User,
          { id: user.id, passwordResetToken: hashedToken },
          {
            password: hashedPassword,
            passwordHashVersion,
            passwordResetToken: null,
            passwordResetExpiresAt: null,
            // Reset also cancels any in-flight self-service email change — proof
            // of email ownership is invalidated when password ownership changes.
            pendingEmail: null,
            pendingEmailToken: null,
            pendingEmailExpiresAt: null,
            // Proving mailbox ownership outranks the failed-guess counter: without
            // this the reset succeeds and the new password is still locked out.
            failedLoginAttempts: 0,
            lockedUntil: null,
            tokenRevokedAt: new Date()
          }
        );

        if (consumed.affected === 0) {
          throw new ApiError(
            ErrorKeys.AUTH.INVALID_RESET_TOKEN,
            'Invalid or expired password reset token'
          );
        }

        // Redeeming the token is the same proof of mailbox control that the
        // verification link carries: it is only ever mailed to user.email.
        const flipped = await manager.update(
          User,
          { id: user.id, isEmailVerified: false },
          { isEmailVerified: true }
        );

        await manager.delete(RefreshToken, { userId: user.id });

        // A provider that an intruder linked while holding the password would
        // otherwise keep signing in after the owner takes the account back.
        return {
          removedProviders: await this.oauthAccountService.removeAllForUser(
            user.id,
            manager
          ),
          verified: flipped.affected === 1
        };
      }
    );

    this.auditService.logFireAndForget({
      action: AuditAction.PASSWORD_RESET_COMPLETE,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      context: auditContext
    });

    if (verified) {
      this.auditService.logFireAndForget({
        action: AuditAction.EMAIL_VERIFIED,
        actorId: user.id,
        actorEmail: user.email,
        targetId: user.id,
        targetType: 'User',
        details: { source: 'reset' },
        context: auditContext
      });
    }

    this.reportRemovedProviders(user, removedProviders, {
      source: 'password_reset',
      actor: { actorId: user.id, actorEmail: user.email },
      auditContext
    });

    this.mailService
      .sendPasswordChangedNotification(user.email, 'reset', {
        locale: user.locale,
        ip: auditContext?.ip
      })
      .catch((err) =>
        this.logger.error('Failed to send password-changed notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(user.id, {
        kind: 'password_changed',
        payload: { source: 'reset' }
      })
    );

    return { message: 'Password has been reset successfully' };
  }

  /**
   * An administrator recovery (a new password or a new address) takes the
   * account back from whoever held it, so the providers that holder could
   * have linked go too. An owner who changes the password on the profile can
   * ask for the same. The password reset removes them in its own transaction.
   */
  async removeLinkedProviders(
    account: Pick<User, 'id' | 'email' | 'locale'>,
    {
      source,
      actor,
      auditContext
    }: {
      source: 'admin' | 'self';
      actor: Pick<AuditLogParams, 'actorId' | 'actorEmail'>;
      auditContext?: AuditContext;
    }
  ): Promise<void> {
    const removed = await this.oauthAccountService.removeAllForUser(account.id);

    this.reportRemovedProviders(account, removed, {
      source,
      actor,
      auditContext
    });
  }

  async linkedProviders(userId: string): Promise<string[]> {
    const accounts = await this.oauthAccountService.findByUserId(userId);

    return accounts.map((account) => account.provider);
  }

  private reportRemovedProviders(
    account: Pick<User, 'id' | 'email' | 'locale'>,
    providers: string[],
    {
      source,
      actor,
      auditContext
    }: {
      source: 'password_reset' | 'admin' | 'self';
      actor: Pick<AuditLogParams, 'actorId' | 'actorEmail'>;
      auditContext?: AuditContext;
    }
  ): void {
    for (const provider of providers) {
      this.auditService.logFireAndForget({
        action: AuditAction.OAUTH_UNLINK,
        ...actor,
        targetId: account.id,
        targetType: 'User',
        details: { provider, source },
        context: auditContext
      });
      this.mailService
        .sendOAuthUnlinkedNotification(account.email, provider, {
          locale: account.locale,
          ip: auditContext?.ip
        })
        .catch((err) =>
          this.logger.error(
            'Failed to send provider-unlinked notification',
            err
          )
        );
      this.eventEmitter.emit(
        AccountSecurityChangedEvent.name,
        new AccountSecurityChangedEvent(account.id, {
          kind: 'provider_unlinked',
          payload: {
            provider,
            source: source === 'password_reset' ? 'reset' : source
          }
        })
      );
    }
  }

  async refreshTokens(refreshToken: string, context: AuditContext) {
    const ipAddress = normalizeIpAddress(context.ip);
    const tokenDoc = await this.refreshTokenService.findByToken(refreshToken);

    // OAuth 2.0 Security BCP — refresh-token reuse detection.
    // A token already revoked but not yet expired means the legitimate chain
    // has rotated past it; presenting it indicates a possible compromise.
    // Revoke ALL sessions for the user as a safety measure (RFC 6819,
    // draft-ietf-oauth-security-topics §4.13).
    if (tokenDoc && tokenDoc.revoked && !tokenDoc.isExpired()) {
      // A lost rotation response replays the old cookie. End only this
      // session and issue nothing, so a thief gains no token either.
      const successor =
        await this.refreshTokenService.findLostResponseSuccessor(tokenDoc);

      if (successor) {
        await this.refreshTokenService.deleteBySessionId(tokenDoc.sessionId);
        // A thief replays from another address, the owner's device from the
        // one that sent the lost rotation; null when either is unknown.
        const sameIp =
          ipAddress === null || successor.ipAddress === null
            ? null
            : ipAddress === successor.ipAddress;

        throw this.refreshRefusal(
          'lost_response_replay',
          { actorId: tokenDoc.userId, context },
          {
            extraDetails: {
              sessionId: tokenDoc.sessionId,
              replayAgeMs: successor.ageMs,
              sameIp
            }
          }
        );
      }

      await this.revokeAllUserSessions(tokenDoc.userId);
      this.auditService.logFireAndForget({
        action: AuditAction.TOKEN_REUSE_DETECTED,
        actorId: tokenDoc.userId,
        targetId: tokenDoc.userId,
        targetType: 'User',
        details: { tokenId: tokenDoc.id, sessionId: tokenDoc.sessionId },
        context
      });
      this.metricsService.recordAuthEvent('token_reuse_detected');
      throw new ApiError(
        INVALID_REFRESH_TOKEN.key,
        INVALID_REFRESH_TOKEN.message
      );
    }

    if (!tokenDoc || tokenDoc.revoked || tokenDoc.isExpired()) {
      throw this.refreshRefusal('invalid_or_expired_token', { context });
    }

    // Absolute session timeout (OWASP ASVS 5.0 V7). Rotation restarts the
    // refresh window, so the session start is the only value that bounds the
    // chain. Ordered after the reuse detector on purpose: a replayed token must
    // still be reported as a possible compromise rather than refused for age.
    const absoluteMaxMs = Number(
      this.configService.getOrThrow<string>('SESSION_ABSOLUTE_MAX_MS')
    );

    if (
      absoluteMaxMs > 0 &&
      Date.now() - tokenDoc.sessionStartedAt.getTime() >= absoluteMaxMs
    ) {
      await this.refreshTokenService.deleteBySessionId(tokenDoc.sessionId);
      throw this.refreshRefusal(
        'session_absolute_lifetime_exceeded',
        { actorId: tokenDoc.userId, context },
        {
          refusal: {
            key: ErrorKeys.AUTH.SESSION_EXPIRED,
            message:
              'Session has reached its maximum duration. Please log in again.'
          }
        }
      );
    }

    if (
      issuedBeforeMinIat(
        tokenDoc.createdAt.getTime() / 1000,
        readJwtMinIat(this.configService)
      )
    ) {
      // Deleted, not revoked: a revoked unexpired row is what the reuse
      // detector reads as theft, so a replay would purge every session.
      await this.refreshTokenService.deleteBySessionId(tokenDoc.sessionId);
      throw this.refreshRefusal(
        'session_invalidated_by_rotation',
        { actorId: tokenDoc.userId, context },
        {
          refusal: {
            key: ErrorKeys.AUTH.SESSION_INVALIDATED,
            message:
              'Session invalidated due to key rotation. Please log in again.'
          }
        }
      );
    }

    // Not `findOne`: its error would replace the refusal below, and a
    // soft-deleted account whose session is not yet revoked arrives here.
    const found = await this.usersService.findById(tokenDoc.userId);
    const owner = accountRefusal(found);

    if ('refusal' in owner) {
      await this.refreshTokenService.deleteBySessionId(tokenDoc.sessionId);
      throw this.refreshRefusal(
        owner.refusal,
        found
          ? { actorId: found.id, actorEmail: found.email, context }
          : { actorId: tokenDoc.userId, context },
        { refusal: REFRESH_ACCOUNT_REFUSALS[owner.refusal] }
      );
    }

    const { user } = owner;

    if (
      stampedBeforeRevocation(tokenDoc.sessionStartedAt, user.tokenRevokedAt)
    ) {
      await this.refreshTokenService.deleteBySessionId(tokenDoc.sessionId);
      throw this.refreshRefusal('session_revoked', {
        actorId: user.id,
        actorEmail: user.email,
        context
      });
    }

    // Rotation replaces a row inside one session, so the session id carries
    // over. An access token another tab of the same device still holds keeps
    // working, which a per-row id would have ended on every refresh.
    const tokens = this.tokenGenerator.generateTokens(
      user.id,
      user.email,
      tokenDoc.sessionId
    );

    // Outside the transaction: a location lookup may load the GeoIP file.
    const device = await this.refreshTokenService.rotatedDevice(
      tokenDoc,
      ipAddress
    );

    // Revoke old token and create new one atomically to prevent concurrent
    // requests from producing multiple valid sessions: under READ COMMITTED
    // both racers read the token as live, so only `affected === 0` separates
    // the loser, whose throw stays inside the transaction so its replacement
    // token rolls back with it.
    await withTransaction(this.dataSource, async (manager) => {
      const revoked = await manager.update(
        RefreshToken,
        { id: tokenDoc.id, revoked: false },
        { revoked: true }
      );

      if (revoked.affected === 0) {
        throw this.refreshRefusal('concurrent_rotation', {
          actorId: user.id,
          actorEmail: user.email,
          context
        });
      }

      await manager.save(
        RefreshToken,
        this.refreshTokenService.buildRow(
          {
            userId: user.id,
            sessionId: tokenDoc.sessionId,
            // Carried over, never re-stamped: re-stamping here restores the
            // sliding expiry the absolute cap above exists to end.
            sessionStartedAt: tokenDoc.sessionStartedAt,
            ...device
          },
          tokens.refresh_token
        )
      );
    });

    this.metricsService.recordAuthEvent('token_refresh_success');

    // Entity, not a spread: a plain object carries no class-transformer
    // metadata, so ClassSerializerInterceptor could not strip @Exclude() fields.
    return {
      tokens,
      user
    };
  }

  /**
   * Step 1 of self-service email change. Verifies the user's current password,
   * stores the requested new address + a hashed confirmation token on the user
   * row, sends a confirmation link to the new address and an alert to the old
   * one. The user's `email` is NOT changed until step 2 (confirmEmailChange).
   *
   * Returns the same response shape regardless of whether the new address is
   * available — never leaks uniqueness state.
   */
  async initiateEmailChange(
    userId: string,
    dto: InitiateEmailChangeDto,
    {
      reauthProof,
      auditContext
    }: { reauthProof?: string; auditContext?: AuditContext } = {}
  ): Promise<{ message: string }> {
    const user = await this.usersService.findOne(userId, SYSTEM_ABILITY);

    await this.assertStepUp(user, {
      currentPassword: dto.currentPassword,
      reauthProof,
      operation: STEP_UP_OPERATION.EMAIL_CHANGE,
      totpCode: dto.code,
      auditContext
    });

    if (dto.newEmail === user.email) {
      throw new ApiError(
        ErrorKeys.AUTH.SAME_EMAIL,
        'New email is the same as the current email'
      );
    }

    const { rawToken, hashedToken, expiresAt } = issueMailedToken(
      EMAIL_CHANGE_TOKEN_EXPIRY_MS
    );

    let conflict: boolean;

    try {
      conflict = await withTransaction(this.dataSource, async (manager) => {
        // Conflict if any OTHER user already holds this address as their
        // primary email OR as a pending email change in flight.
        const existing = await manager
          .createQueryBuilder(User, 'u')
          .where('(u.email = :email OR u.pendingEmail = :email)', {
            email: dto.newEmail
          })
          .andWhere('u.id != :userId', { userId })
          .getOne();

        if (existing) return true;

        // Keyed on the credential and the address that the step-up read: a
        // reset, a password change, an administrator email change or a
        // deactivation in between voids the change, and it also ended the
        // session that sent this request.
        const { affected } = await manager.update(
          User,
          {
            id: userId,
            email: user.email,
            password: user.password ?? IsNull(),
            isActive: true
          },
          {
            pendingEmail: dto.newEmail,
            pendingEmailToken: hashedToken,
            pendingEmailExpiresAt: expiresAt
          }
        );

        if (affected === 0) {
          throw new ApiError(
            ErrorKeys.AUTH.TOKEN_REVOKED,
            'Token has been revoked'
          );
        }

        return false;
      });
    } catch (error: unknown) {
      // The unique index on pending_email is the last line of defence when two
      // requests claim the same address at once. The loser takes the same
      // enumeration-safe path as a detected conflict - surfacing the violation
      // would reveal that someone else holds the address.
      if (!isUniqueViolation(error)) throw error;

      conflict = true;
    }

    const domain = dto.newEmail.slice(dto.newEmail.indexOf('@') + 1);

    this.auditService.logFireAndForget({
      action: AuditAction.USER_EMAIL_CHANGE_REQUEST,
      actorId: userId,
      actorEmail: user.email,
      targetId: userId,
      targetType: 'User',
      details: { newEmailDomain: domain, conflict },
      context: auditContext
    });

    if (conflict) {
      // Enumeration-safe: same response shape as success. No email is sent —
      // we must not reveal whether the address is taken, and we must not
      // notify a third party that someone tried to claim their address.
      return ENUMERATION_SAFE_INITIATE_RESPONSE;
    }

    this.mailService
      .sendEmailChangeConfirmation(dto.newEmail, rawToken, user.locale)
      .catch((err) =>
        this.logger.error('Failed to send email change confirmation', err)
      );
    this.mailService
      .sendEmailChangeNotificationOld(user.email, dto.newEmail, user.locale)
      .catch((err) =>
        this.logger.error('Failed to send email change OLD-address alert', err)
      );

    return ENUMERATION_SAFE_INITIATE_RESPONSE;
  }

  /**
   * Step 2 of self-service email change. Looks up the user by the hashed
   * token, re-checks uniqueness (concurrency: another account may have
   * claimed the address since step 1), applies the change, revokes all
   * sessions, and notifies the old address.
   */
  async confirmEmailChange(
    rawToken: string,
    auditContext?: AuditContext
  ): Promise<{ message: string }> {
    const hashedToken = hashToken(rawToken);

    // Set inside the transaction, read after it: the unique index can reject
    // the write below, and the loser still has to be cleaned up by id.
    let tokenHolderId: string | null = null;

    let outcome: ConfirmEmailChangeOutcome;

    try {
      outcome = await withTransaction(
        this.dataSource,
        async (manager): Promise<ConfirmEmailChangeOutcome> => {
          const user = await manager.findOne(User, {
            where: { pendingEmailToken: hashedToken }
          });

          // Deactivation must also void an email-change token issued while the
          // account was still active, matching the isActive gate in
          // resetPassword. The response stays identical to the not-found case
          // so it reveals no account state.
          if (!user || !user.pendingEmail || !user.isActive) {
            throw new ApiError(
              ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
              'Invalid or expired email-change token'
            );
          }

          tokenHolderId = user.id;

          if (
            user.pendingEmailExpiresAt &&
            user.pendingEmailExpiresAt.getTime() < Date.now()
          ) {
            return { kind: 'expired', userId: user.id };
          }

          const newEmail = user.pendingEmail;
          const oldEmail = user.email;

          const conflicting = await manager
            .createQueryBuilder(User, 'u')
            .where('u.email = :email', { email: newEmail })
            .andWhere('u.id != :userId', { userId: user.id })
            .getOne();

          if (conflicting) {
            return { kind: 'conflict', userId: user.id };
          }

          // Keyed on the token too: an administrator email change that lands
          // between the read above and this write clears the token, and this
          // confirmation must then lose instead of overwriting that address.
          const consumed = await manager.update(
            User,
            { id: user.id, pendingEmailToken: hashedToken },
            {
              email: newEmail,
              pendingEmail: null,
              pendingEmailToken: null,
              pendingEmailExpiresAt: null,
              // A reset link mailed to the old address must not take the account
              // once that address is no longer the one on the row.
              passwordResetToken: null,
              passwordResetExpiresAt: null,
              tokenRevokedAt: new Date()
            }
          );

          if (consumed.affected === 0) {
            throw new ApiError(
              ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
              'Invalid or expired email-change token'
            );
          }

          // The confirmation link went to the new address, so following it
          // proves control of that mailbox.
          const flipped = await manager.update(
            User,
            { id: user.id, isEmailVerified: false },
            { isEmailVerified: true }
          );

          await manager.delete(RefreshToken, { userId: user.id });

          return {
            kind: 'applied',
            userId: user.id,
            previous: user,
            oldEmail,
            newEmail,
            locale: user.locale,
            verified: flipped.affected === 1
          };
        }
      );
    } catch (error: unknown) {
      const racedUserId: string | null = tokenHolderId;

      if (!isUniqueViolation(error) || racedUserId === null) throw error;

      outcome = { kind: 'conflict', userId: racedUserId };
    }

    if (outcome.kind !== 'applied') {
      // Outside the transaction on purpose: dropping the pending change and
      // then throwing inside it would roll the cleanup back, leaving the dead
      // token in place forever.
      await this.usersService.clearPendingEmailChange(
        outcome.userId,
        hashedToken
      );

      throw outcome.kind === 'expired'
        ? new ApiError(
            ErrorKeys.AUTH.PENDING_EMAIL_TOKEN_EXPIRED,
            'Email-change token has expired. Please request a new one.'
          )
        : emailExistsConflict();
    }

    const result = outcome;

    this.auditService.logFireAndForget({
      action: AuditAction.USER_EMAIL_CHANGE_COMPLETE,
      actorId: result.userId,
      actorEmail: result.newEmail,
      targetId: result.userId,
      targetType: 'User',
      details: { oldEmail: result.oldEmail, newEmail: result.newEmail },
      context: auditContext
    });

    if (result.verified) {
      this.auditService.logFireAndForget({
        action: AuditAction.EMAIL_VERIFIED,
        actorId: result.userId,
        actorEmail: result.newEmail,
        targetId: result.userId,
        targetType: 'User',
        details: { source: 'email_change' },
        context: auditContext
      });
    }

    this.eventEmitter.emit(
      UserUpdatedEvent.name,
      new UserUpdatedEvent(result.userId, result.previous)
    );

    this.mailService
      .sendEmailChangeCompletedNotification(
        result.oldEmail,
        result.newEmail,
        result.locale
      )
      .catch((err) =>
        this.logger.error(
          'Failed to send email change completed notification',
          err
        )
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(result.userId, {
        kind: 'email_changed',
        payload: { source: 'self' }
      })
    );

    return {
      message:
        'Email has been updated. Please sign in again with your new email.'
    };
  }

  /**
   * Demands a fresh proof of identity before a sensitive change, using whatever
   * factor the account actually holds. An account with a password proves it
   * with that password. An account created through a provider holds none, so it
   * proves itself by completing a provider round trip, which mints the
   * `reauth_proof` token this reads.
   *
   * The proof is bounded by its own 300 second expiry, by the last session
   * revocation, by the operation it was minted for, and it is single use: the
   * first presentation that passes every other check records the token id as
   * spent, so one round trip authorises one change.
   *
   * An account that carries a second factor may present a code instead of
   * either of the two. That is the only factor an OAuth-only holder of an
   * authenticator can present without a provider round trip.
   */
  async assertStepUp(user: User, request: StepUpRequest): Promise<void> {
    const { operation, totpCode, auditContext } = request;
    const { factor, lockedMs } = await this.stepUpFailure(user, request);

    if (factor === null) {
      return;
    }

    // A refused step-up authorises nothing, so no other row carries the
    // attempt. The value that was tried never enters the record.
    this.auditService.logFireAndForget({
      action: AuditAction.STEP_UP_FAILURE,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { operation, factor, codeOffered: totpCode !== undefined },
      context: auditContext
    });

    if (lockedMs !== undefined) {
      throw factor === 'code'
        ? this.mfaService.stepUpLockedException(lockedMs)
        : this.stepUpPasswordLockedException(lockedMs);
    }

    const refusal = STEP_UP_REFUSALS[factor];

    throw new ApiError(refusal.key, refusal.message);
  }

  /**
   * The factor that refused the caller, or null when the caller proved itself.
   * Returning the verdict instead of throwing keeps the audit row and the
   * response in one place, including the attempt that spends the last of the
   * per-account budget.
   */
  private async stepUpFailure(
    user: User,
    {
      currentPassword,
      reauthProof,
      operation,
      totpCode,
      auditContext
    }: StepUpRequest
  ): Promise<StepUpVerdict> {
    // ASVS 6.2.3: an account that holds a password changes it only against
    // the current one. The code stands in for it only on an account that
    // holds none.
    const code =
      operation === STEP_UP_OPERATION.PASSWORD_SET && user.password !== null
        ? undefined
        : totpCode;
    const codeVerdict = await this.mfaService.isValidStepUpCode(
      user,
      code,
      auditContext
    );

    if (codeVerdict.kind === 'accepted') {
      return { factor: null };
    }

    // The code that bars the authenticator ends the step-up: no other factor
    // is checked after it, as on the attempt that bars the password.
    if (codeVerdict.kind === 'refused' && codeVerdict.lockedMs !== undefined) {
      return { factor: 'code', lockedMs: codeVerdict.lockedMs };
    }

    // A wrong code still falls through to the other factor. When that factor
    // also fails without a password check, the refusal names the code that
    // the caller typed, not a factor the caller never offered.
    const refusal = (factor: 'password' | 'reauth_proof'): StepUpVerdict => ({
      factor: codeVerdict.kind === 'refused' ? 'code' : factor
    });

    if (user.password === null) {
      return (await this.isValidReauthProof(user, reauthProof, operation))
        ? { factor: null }
        : refusal('reauth_proof');
    }

    // Every step-up runs through here, including the ones that carry no
    // password at all. Counting those would let a route that presents another
    // factor burn the budget of an account that never offered a password.
    if (!currentPassword) {
      return refusal('password');
    }

    // The attempt takes its slot before the password is checked, so a
    // concurrent burst cannot all read the same open budget and all be checked.
    const { count, remainingMs } = await this.stepUpPasswordFailures.record(
      user.id,
      LOCKOUT_DURATION_MS
    );

    // Returned, not thrown, so assertStepUp writes the row for this attempt.
    if (count > MAX_FAILED_ATTEMPTS) {
      return { factor: 'password', lockedMs: remainingMs };
    }

    const valid = await verifyPassword(
      currentPassword,
      user.password,
      user.passwordHashVersion
    );

    if (!valid) {
      return count >= MAX_FAILED_ATTEMPTS
        ? { factor: 'password', lockedMs: remainingMs }
        : { factor: 'password' };
    }

    await this.stepUpPasswordFailures.clear(user.id);

    return { factor: null };
  }

  /**
   * The password factor of the step-up is shut for the rest of the window. The
   * key is not `ACCOUNT_LOCKED`: the sign-in card keys its countdown off that
   * one, and no step-up route has a sign-in to count down to.
   */
  private stepUpPasswordLockedException(remainingMs: number): ApiError {
    return lockedException(
      'Too many incorrect passwords. Try again later',
      ErrorKeys.AUTH.STEP_UP_LOCKED,
      new Date(Date.now() + remainingMs)
    );
  }

  /**
   * The proof is spent on the first presentation that passes every other
   * check. Clearing the cookie only ends the credential in the caller's own
   * browser, so a script on the origin can otherwise send the same value again
   * for the rest of the 300 second window and repeat the operation it opens.
   *
   * The claim runs last on purpose: a proof offered for the wrong operation,
   * or after a session revocation, must be refused without burning the one the
   * user still holds.
   */
  private async isValidReauthProof(
    user: User,
    proof: string | undefined,
    operation: StepUpOperation
  ): Promise<boolean> {
    if (!proof) {
      return false;
    }

    const payload = this.purposeTokens.verify<{
      sub?: string;
      operation?: string;
      jti?: string;
    }>(proof, TOKEN_PURPOSE.REAUTH_PROOF);

    const isIntact =
      payload !== null &&
      payload.sub === user.id &&
      payload.operation === operation &&
      !stampedBeforeRevocation(payload.issuedAtMs, user.tokenRevokedAt);

    // A proof minted before the ledger existed carries no id and cannot be
    // recorded as spent, so it is refused rather than trusted.
    if (!isIntact || !payload.jti) {
      return false;
    }

    try {
      return await this.reauthProofLedger.claim(
        payload.jti,
        REAUTH_PROOF_MAX_AGE_SECONDS * 1000
      );
    } catch {
      return false;
    }
  }

  /**
   * Step-up for a caller known only by id. Loads the row and applies the same
   * rule as `assertStepUp`, so a self-service route that already holds a user
   * id does not have to fetch the user only to pass it straight back.
   * Returns the row that the step-up verified, so that the caller can key its
   * write on it.
   */
  async assertStepUpForUser(
    userId: string,
    request: StepUpRequest
  ): Promise<User> {
    const user = await this.usersService.findOne(userId, SYSTEM_ABILITY);

    await this.assertStepUp(user, request);

    return user;
  }

  /**
   * Ends the one session the presented refresh token belongs to. A device that
   * signs out must not evict the other devices the plan pays for, so this
   * writes no `tokenRevokedAt`: the access token of this device dies with its
   * session row, and the others are untouched.
   *
   * Returns whether a session was actually ended, so the caller can audit the
   * absent-cookie case apart from the ordinary one.
   */
  async logoutSession(userId: string, refreshToken?: string): Promise<boolean> {
    if (!refreshToken) return false;

    const tokenDoc = await this.refreshTokenService.findByToken(refreshToken);

    // A token belonging to somebody else ends nothing: the cookie is cleared
    // either way, so a mismatched value cannot be used to sign another account
    // out of one of its devices.
    if (!tokenDoc || tokenDoc.userId !== userId) return false;

    const deleted = await this.refreshTokenService.deleteBySessionId(
      tokenDoc.sessionId
    );

    return deleted > 0;
  }

  /**
   * Ends the session whose refresh cookie a sign-in request carried. The
   * browser overwrites that cookie with the new one, so the old session would
   * have no owner here and yet stay usable by anyone who copied the value.
   *
   * Unlike `logoutSession` there is no owner check: presenting the cookie
   * proves possession of it, and the browser replaces it whichever account
   * signs in. Call it only after the credentials were accepted, so a failed
   * sign-in ends nothing.
   */
  async endPresentedSession(refreshToken?: string): Promise<void> {
    if (!refreshToken) return;

    const tokenDoc = await this.refreshTokenService.findByToken(refreshToken);

    if (!tokenDoc) return;

    await this.refreshTokenService.deleteBySessionId(tokenDoc.sessionId);
  }

  /**
   * Ends every session of the account. This is the teardown for a new
   * credential, a changed role or a detected token reuse, not the sign-out
   * button. The stamp is the rule: a session that started before it is not
   * live and cannot refresh, which also ends a row that a sign-in commits after
   * the delete. The delete removes the rows that are never presented again.
   */
  async revokeAllUserSessions(userId: string): Promise<void> {
    await Promise.all([
      this.refreshTokenService.deleteByUserId(userId),
      this.dataSource
        .getRepository(User)
        .update(userId, { tokenRevokedAt: new Date() })
    ]);
  }

  /**
   * Every refused refresh goes through here, so no branch can write its audit
   * row and skip the metric. Reuse detection is not one of them: it records
   * `token_reuse_detected` instead.
   */
  private refreshRefusal(
    reason: SignInRefusalReason,
    actor: Pick<AuditLogParams, 'actorId' | 'actorEmail'> & {
      context: AuditContext;
    },
    {
      refusal = INVALID_REFRESH_TOKEN,
      extraDetails = {}
    }: { refusal?: Refusal; extraDetails?: Record<string, unknown> } = {}
  ): ApiError {
    this.auditService.logFireAndForget({
      action: AuditAction.TOKEN_REFRESH_FAILURE,
      ...actor,
      details: { reason, ...extraDetails }
    });
    this.metricsService.recordAuthEvent('token_refresh_failure');

    return new ApiError(refusal.key, refusal.message);
  }

  private invalidCredentials(
    email: string,
    {
      failedLoginAttempts,
      context
    }: { failedLoginAttempts: number | null; context: AuditContext }
  ): ApiError {
    this.auditService.logFireAndForget({
      action: AuditAction.USER_LOGIN_FAILURE,
      actorEmail: email,
      details: {
        reason: 'invalid_credentials' satisfies SignInRefusalReason,
        ...(failedLoginAttempts !== null ? { failedLoginAttempts } : {})
      },
      context
    });
    this.metricsService.recordAuthEvent('login_failure');

    return new ApiError(
      ErrorKeys.AUTH.INVALID_CREDENTIALS,
      'Invalid credentials'
    );
  }

  private lockedLogin(
    {
      email,
      userId,
      lockedUntil,
      context
    }: {
      email: string;
      userId: string;
      lockedUntil: Date;
      context: AuditContext;
    },
    details: { reason: SignInRefusalReason; failedLoginAttempts?: number }
  ): ApiError {
    this.auditService.logFireAndForget({
      action: AuditAction.USER_LOGIN_FAILURE,
      actorEmail: email,
      targetId: userId,
      targetType: 'User',
      details,
      context
    });
    this.metricsService.recordAuthEvent('login_failure');

    return lockedException(
      'Account is temporarily locked due to too many failed login attempts',
      ErrorKeys.AUTH.ACCOUNT_LOCKED,
      lockedUntil
    );
  }
}
