import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AccountSecurityChangedEvent } from '../events/account-security-changed.event';
import { PurposeTokenService } from './purpose-token.service';
import type { Cache } from 'cache-manager';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Not } from 'typeorm';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import * as crypto from 'crypto';
import * as QRCode from 'qrcode';
import {
  ScureBase32Plugin,
  generateSecret,
  generateURI,
  verifySync
} from 'otplib';
import {
  ErrorKeys,
  LOCKOUT_DURATION_MS,
  MAX_FAILED_ATTEMPTS,
  MFA_PENDING_TOKEN_EXPIRY_SECONDS,
  MFA_RECOVERY_CODE_BYTES,
  MFA_RECOVERY_CODE_COUNT,
  TOKEN_PURPOSE,
  TOTP_DIGITS,
  TOTP_EPOCH_TOLERANCE_SECONDS,
  TOTP_ISSUER,
  TOTP_PERIOD_SECONDS,
  type SignInRefusalReason
} from '@app/shared/constants';
import type {
  MfaRecoveryCodesResponse,
  MfaSetupResponse
} from '@app/shared/types';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { normalizeOtpCode } from '@app/shared/utils/otp-code';
import { signedTokenAccount } from '@app/shared/utils/token-revocation';
import { User } from '../../users/entities/user.entity';
import { lockUserWithRoles } from '../../users/utils/lock-user';
import { findUserWithRoles } from '../../users/utils/user-roles';
import { userNotFound } from '../../users/utils/user-not-found';
import { AuditContext, AuditService } from '../../audit/audit.service';
import { MailService } from '../../mail/mail.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import {
  SecretEncryptionService,
  digestsMatch
} from '../../../common/crypto/secret-encryption.service';
import { hashToken } from '../../../common/utils/hash-token';
import { lockedException } from '../../../common/utils/locked-exception';
import { FailedAttemptCounter } from '../../../common/utils/failed-attempt-counter';
import { withTransaction } from '../../../common/utils/with-transaction.util';
import { ApiError } from '../../../common/errors/api-error';

const base32 = new ScureBase32Plugin();

function invalidPendingToken(): ApiError {
  return new ApiError(
    ErrorKeys.AUTH.MFA_INVALID_PENDING_TOKEN,
    'Two-factor sign-in is invalid or has expired'
  );
}

/** One group of a recovery code, as the user reads it: ABCDEFGH-IJKLMNOP-QRSTUVWX. */
const RECOVERY_CODE_GROUP = 8;

/** Namespace of the per-account counter of refused authenticator codes. */
const CHALLENGE_FAILURE_KEY_PREFIX = 'mfa:challenge-failures:';

/**
 * Namespace of the per-account counter of refused step-up codes. It is separate
 * from the challenge namespace on purpose: a caller who holds a stolen access
 * token must not be able to bar the owner out of the sign-in code step by
 * firing wrong codes at a step-up route.
 */
const STEP_UP_FAILURE_KEY_PREFIX = 'mfa:step-up-failures:';

/**
 * What the code of one step-up proved. A refused code is not the same as no
 * code: the refusal must name the factor the caller offered. `lockedMs` is set
 * only on the refusal that bars the account, so the caller can write its audit
 * row before it answers with the lock.
 */
export type StepUpCodeVerdict =
  | { kind: 'accepted' }
  | { kind: 'not_offered' }
  | { kind: 'refused'; lockedMs?: number };

/**
 * The account a second-factor step signs in, and the provider of the round
 * trip that started it. A password sign-in has no provider.
 */
export interface PendingSignIn {
  user: User;
  provider?: string;
}

@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  /**
   * Bars the account, not the caller. The route throttles are keyed by client
   * address, so an attacker who already holds the password buys a fresh budget
   * of guesses with every address they add. The second factor needs one brake
   * that the source address cannot move.
   */
  readonly #challengeFailures: FailedAttemptCounter;

  /**
   * The same brake for the step-up code. Every step-up route that accepts a
   * code spends one from this budget, so a caller who already holds a session
   * must not get a fresh budget of guesses with every address they add either.
   */
  readonly #stepUpFailures: FailedAttemptCounter;

  constructor(
    private readonly dataSource: DataSource,
    @InjectDataSource(SETTINGS_DATA_SOURCE)
    private readonly settingsDataSource: DataSource,
    private readonly purposeTokens: PurposeTokenService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2,
    private readonly encryption: SecretEncryptionService,
    private readonly metricsService: MetricsService,
    @Inject(CACHE_MANAGER) cache: Cache
  ) {
    this.#challengeFailures = new FailedAttemptCounter(
      cache,
      CHALLENGE_FAILURE_KEY_PREFIX,
      this.logger
    );
    this.#stepUpFailures = new FailedAttemptCounter(
      cache,
      STEP_UP_FAILURE_KEY_PREFIX,
      this.logger
    );
  }

  /**
   * Starts an enrolment. The secret is stored encrypted straight away but the
   * factor stays off until a code proves the authenticator was set up
   * correctly, so an abandoned enrolment cannot lock anybody out.
   */
  async beginEnrolment(user: User): Promise<MfaSetupResponse> {
    this.assertAvailable();
    this.assertNotEnabled(user);

    const secret = generateSecret();
    const otpauthUri = generateURI({
      issuer: TOTP_ISSUER,
      label: user.email,
      secret,
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD_SECONDS
    });

    // Conditional on the factor still being off: the caller's copy of the row
    // can predate an enable, and this write would turn the factor off again.
    const { affected } = await this.dataSource.getRepository(User).update(
      { id: user.id, totpEnabledAt: IsNull() },
      {
        totpSecret: this.encryption.encrypt(secret),
        totpEnabledAt: null,
        totpRecoveryCodes: null,
        // The floor belongs to the secret it was recorded against. A fresh
        // enrolment must not inherit it, or the first code of a new
        // authenticator is refused for as long as the old floor is ahead.
        totpLastUsedStep: null
      }
    );

    if (!affected) {
      throw this.alreadyEnabledException();
    }

    return {
      secret,
      otpauthUri,
      qrDataUrl: await QRCode.toDataURL(otpauthUri)
    };
  }

  /**
   * Turns the factor on, but only against a code the pending secret produces.
   * Enrolling without that proof is how a user ends up with a factor no device
   * of theirs can satisfy.
   */
  async completeEnrolment(
    user: User,
    code: string,
    context?: AuditContext
  ): Promise<MfaRecoveryCodesResponse> {
    this.assertAvailable();
    this.assertNotEnabled(user);

    if (user.totpSecret === null) {
      throw new ApiError(
        ErrorKeys.AUTH.MFA_SETUP_REQUIRED,
        'Start the two-factor setup before you confirm a code'
      );
    }

    const recoveryCodes = this.generateRecoveryCodes();

    // The factor goes on under the lock of the code check, against the secret
    // the code was checked with. A setup that lands after the check replaces
    // the secret, and the factor must not go on with a secret no code proved.
    const accepted = await this.consumeTotp(
      user,
      code,
      async (manager, checkedSecret) => {
        const { affected } = await manager.update(
          User,
          { id: user.id, totpEnabledAt: IsNull(), totpSecret: checkedSecret },
          {
            totpEnabledAt: new Date(),
            totpRecoveryCodes: recoveryCodes.map((code) =>
              hashToken(normalizeOtpCode(code))
            )
          }
        );

        if (!affected) {
          throw this.invalidEnrolmentCodeException();
        }
      }
    );

    if (!accepted) {
      this.recordChallengeFailure(user, 'enrolment', { context });
      throw this.invalidEnrolmentCodeException();
    }

    this.auditService.logFireAndForget({
      action: AuditAction.MFA_ENABLE,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      context
    });

    this.mailService
      .sendMfaEnabledNotification(user.email, user.locale, context?.ip)
      .catch((err) =>
        this.logger.error('Failed to send MFA enabled notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(user.id, {
        kind: 'mfa_enabled',
        payload: {}
      })
    );

    return { recoveryCodes };
  }

  /**
   * Replaces the recovery set with a fresh one. The caller has already proved
   * itself through AuthService.assertStepUp. Enrolment is the only other
   * writer of this column, and it refuses an account that carries the factor,
   * so without this an account that spent its ten codes never gets more.
   */
  async regenerateRecoveryCodes(
    user: User,
    context?: AuditContext
  ): Promise<MfaRecoveryCodesResponse> {
    this.assertEnabled(user);

    const recoveryCodes = this.generateRecoveryCodes();

    // Conditional on the factor still being on, so a set never lands on an
    // account that a concurrent disable or reset has just cleared.
    const { affected } = await this.dataSource.getRepository(User).update(
      { id: user.id, totpEnabledAt: Not(IsNull()) },
      {
        totpRecoveryCodes: recoveryCodes.map((code) =>
          hashToken(normalizeOtpCode(code))
        )
      }
    );

    if (!affected) {
      throw this.notEnabledException();
    }

    this.auditService.logFireAndForget({
      action: AuditAction.MFA_RECOVERY_CODES_REGENERATED,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      context
    });

    // The replacement silently retires the codes the owner saved, so the mail
    // and the stored notice are all that tells them it happened.
    this.mailService
      .sendMfaRecoveryCodesReplacedNotification(
        user.email,
        user.locale,
        context?.ip
      )
      .catch((err) =>
        this.logger.error(
          'Failed to send MFA recovery codes replaced notification',
          err
        )
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(user.id, {
        kind: 'mfa_recovery_codes_replaced',
        payload: {}
      })
    );

    return { recoveryCodes };
  }

  /**
   * Turns the factor off. The caller has already proved itself through
   * AuthService.assertStepUp; this clears every trace of the enrolment so a
   * later setup starts from a fresh secret.
   */
  async disable(user: User, context?: AuditContext): Promise<void> {
    this.assertEnabled(user);

    // Conditional for the reason given in resetByAdmin: of a disable and a
    // concurrent reset, only one audits and mails.
    const { affected } = await this.dataSource.getRepository(User).update(
      { id: user.id, totpEnabledAt: Not(IsNull()) },
      {
        totpSecret: null,
        totpEnabledAt: null,
        totpRecoveryCodes: null,
        totpLastUsedStep: null
      }
    );

    if (!affected) {
      throw this.notEnabledException();
    }

    this.auditService.logFireAndForget({
      action: AuditAction.MFA_DISABLE,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      context
    });

    this.mailService
      .sendMfaDisabledNotification(user.email, user.locale, context?.ip)
      .catch((err) =>
        this.logger.error('Failed to send MFA disabled notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(user.id, {
        kind: 'mfa_disabled',
        payload: { source: 'self' }
      })
    );
  }

  /**
   * The way back for an owner who lost the authenticator and the recovery codes
   * too. The administrator has already proved itself through
   * AuthService.assertStepUp and has proved the owner's identity outside the
   * system. The owner is never the caller here: that path is `disable`, which
   * demands the owner's own factor. `check` is the instance check of the
   * caller; it runs on the row locked in the transaction of the reset.
   */
  async resetByAdmin(
    target: User,
    {
      actor,
      context,
      check
    }: {
      actor: { id: string; email: string };
      context?: AuditContext;
      check: (locked: User) => void;
    }
  ): Promise<void> {
    this.assertEnabled(target);

    // Conditional on the factor still being on, so of two concurrent resets
    // only one audits and mails; the other is told there is nothing to reset.
    // The row shares the transaction: a reset never commits without it.
    await withTransaction(this.dataSource, async (manager) => {
      const locked = await lockUserWithRoles(
        { regional: manager, settings: this.settingsDataSource.manager },
        { id: target.id }
      );

      if (!locked) throw userNotFound(target.id);

      check(locked);
      const { affected } = await manager.update(
        User,
        { id: target.id, totpEnabledAt: Not(IsNull()) },
        {
          totpSecret: null,
          totpEnabledAt: null,
          totpRecoveryCodes: null,
          totpLastUsedStep: null
        }
      );

      if (!affected) {
        throw this.notEnabledException();
      }

      await this.auditService.log(
        {
          action: AuditAction.MFA_RESET_BY_ADMIN,
          actorId: actor.id,
          actorEmail: actor.email,
          targetId: target.id,
          targetType: 'User',
          context
        },
        manager
      );
    });

    this.mailService
      .sendMfaResetByAdminNotification(target.email, target.locale, context?.ip)
      .catch((err) =>
        this.logger.error('Failed to send MFA reset notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(target.id, {
        kind: 'mfa_disabled',
        payload: { source: 'admin' }
      })
    );
  }

  /**
   * What a correct password buys on an account that carries the factor. The
   * `mfa_pending` purpose is what stops it being usable as a bearer token:
   * JwtStrategy accepts the access purpose only. A provider round trip signs
   * its provider in, so the audit row of the finished sign-in can name it.
   */
  issuePendingToken(
    user: User,
    { provider }: { provider?: string } = {}
  ): { mfaToken: string; expiresIn: number } {
    return {
      mfaToken: this.purposeTokens.sign(
        { sub: user.id, email: user.email, ...(provider && { provider }) },
        {
          purpose: TOKEN_PURPOSE.MFA_PENDING,
          expiresIn: MFA_PENDING_TOKEN_EXPIRY_SECONDS
        }
      ),
      expiresIn: MFA_PENDING_TOKEN_EXPIRY_SECONDS
    };
  }

  /** Exchanges a pending token plus a code for the sign-in behind it. */
  async verifyChallenge(
    mfaToken: string,
    code: string,
    context?: AuditContext
  ): Promise<PendingSignIn> {
    const pending = await this.signInFromPendingToken(mfaToken, { context });
    const { user } = pending;

    // The attempt takes its slot before the code is checked. Reading the count
    // first lets every request of a concurrent burst see the same open budget,
    // so all of them would be checked; the atomic increment hands each one a
    // distinct slot, and only MAX_FAILED_ATTEMPTS of them fall inside it.
    const { count, remainingMs } = await this.#challengeFailures.record(
      user.id,
      LOCKOUT_DURATION_MS
    );

    if (count > MAX_FAILED_ATTEMPTS) {
      // The code is not checked, but the attempt is still a refused one.
      this.recordChallengeFailure(user, 'challenge', {
        context,
        attempt: count
      });
      throw this.challengeLockedException(remainingMs);
    }

    if (!(await this.consumeTotp(user, code))) {
      this.recordChallengeFailure(user, 'challenge', {
        context,
        attempt: count
      });

      if (count >= MAX_FAILED_ATTEMPTS) {
        throw this.challengeLockedException(remainingMs);
      }

      throw this.invalidCodeException();
    }

    await this.#challengeFailures.clear(user.id);

    return pending;
  }

  /**
   * Spends one recovery code. The hash is removed rather than flagged, so a
   * second use of the same code cannot match anything.
   */
  async consumeRecoveryCode(
    mfaToken: string,
    recoveryCode: string,
    context?: AuditContext
  ): Promise<PendingSignIn> {
    const pending = await this.signInFromPendingToken(mfaToken, { context });
    const { user } = pending;
    const digest = hashToken(normalizeOtpCode(recoveryCode));

    // Read and write under one lock. A plain read-then-write lets two requests
    // presenting the same code both see it unspent, which is the one property
    // this whole path rests on.
    const remaining = await withTransaction(
      this.dataSource,
      async (manager) => {
        const locked = await manager.findOne(User, {
          where: { id: user.id },
          lock: { mode: 'pessimistic_write' }
        });
        const stored = locked?.totpRecoveryCodes ?? [];
        const left = stored.filter((entry) => !digestsMatch(entry, digest));

        if (left.length === stored.length) return null;

        await manager.update(User, user.id, { totpRecoveryCodes: left });

        return left;
      }
    );

    if (remaining === null) {
      this.recordChallengeFailure(user, 'recovery_code', { context });
      throw new ApiError(
        ErrorKeys.AUTH.MFA_INVALID_RECOVERY_CODE,
        'Recovery code is invalid or was already used'
      );
    }

    this.auditService.logFireAndForget({
      action: AuditAction.MFA_RECOVERY_CODE_USED,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: { remaining: remaining.length },
      context
    });

    // The owner proved possession, so the brake on the authenticator has done
    // its job and must not keep them out of it for the rest of the window.
    await this.#challengeFailures.clear(user.id);

    return pending;
  }

  /**
   * The step-up branch for an account that carries the factor: a code proves
   * the holder as well as a password does, which is what an OAuth-only account
   * with an authenticator needs.
   */
  async isValidStepUpCode(
    user: User,
    code: string | undefined,
    context?: AuditContext
  ): Promise<StepUpCodeVerdict> {
    // Every step-up runs through here, including the ones that carry no code
    // at all. Counting those would let an ordinary password step-up burn the
    // budget of an account that never offered a code.
    if (user.totpEnabledAt === null || !code) {
      return { kind: 'not_offered' };
    }

    // Reserve before checking, for the reason given in verifyChallenge.
    const { count, remainingMs } = await this.#stepUpFailures.record(
      user.id,
      LOCKOUT_DURATION_MS
    );

    // A refusal is returned, not thrown, so the caller writes the step-up row
    // for an attempt on a barred account too.
    if (count > MAX_FAILED_ATTEMPTS) {
      this.recordChallengeFailure(user, 'step_up', { context, attempt: count });

      return { kind: 'refused', lockedMs: remainingMs };
    }

    if (!(await this.consumeTotp(user, code))) {
      this.recordChallengeFailure(user, 'step_up', { context, attempt: count });

      if (count >= MAX_FAILED_ATTEMPTS) {
        return { kind: 'refused', lockedMs: remainingMs };
      }

      // The caller may still hold a password, so a wrong code is a refusal of
      // this factor rather than of the whole step-up.
      return { kind: 'refused' };
    }

    await this.#stepUpFailures.clear(user.id);

    return { kind: 'accepted' };
  }

  private async signInFromPendingToken(
    mfaToken: string,
    { context }: { context?: AuditContext }
  ): Promise<PendingSignIn> {
    const payload = this.purposeTokens.verify<{
      sub?: string;
      provider?: unknown;
    }>(mfaToken, TOKEN_PURPOSE.MFA_PENDING);

    // A token that does not verify names no account, so it writes no row.
    if (
      payload === null ||
      typeof payload.sub !== 'string' ||
      payload.sub === ''
    ) {
      throw invalidPendingToken();
    }

    const { sub, issuedAtMs } = payload;
    const provider =
      typeof payload.provider === 'string' && payload.provider !== ''
        ? payload.provider
        : undefined;
    const refused = { userId: sub, provider, context };

    const found = await findUserWithRoles(
      {
        regional: this.dataSource.manager,
        settings: this.settingsDataSource.manager
      },
      { where: { id: sub } }
    );

    // Anything that ended the account's sessions since the password check
    // must end this attempt too.
    const verdict = signedTokenAccount(found, issuedAtMs);

    if ('refusal' in verdict) {
      throw this.refusedPendingSignIn(verdict.refusal, refused);
    }

    const { user } = verdict;

    if (user.totpEnabledAt === null) {
      throw this.refusedPendingSignIn('mfa_not_enabled', refused);
    }

    return provider ? { user, provider } : { user };
  }

  /**
   * The signed token names the account, so the row names it as the target.
   * The answer is the same for every reason, so it tells nothing about the
   * account.
   */
  private refusedPendingSignIn(
    reason: SignInRefusalReason,
    {
      userId,
      provider,
      context
    }: { userId: string; provider?: string; context?: AuditContext }
  ): ApiError {
    this.auditService.logFireAndForget({
      action: AuditAction.USER_LOGIN_FAILURE,
      targetId: userId,
      targetType: 'User',
      details: {
        factor: 'mfa',
        reason,
        ...(provider && { method: 'oauth', provider })
      },
      context
    });
    this.metricsService.recordAuthEvent('login_failure');

    return invalidPendingToken();
  }

  /**
   * Verifies a code and spends it. A code that already opened something is
   * refused for the rest of its window, which is what RFC 6238 section 5.2
   * asks of a verifier: the tolerance keeps three codes live at any instant,
   * and without a ledger every one of them is replayable.
   *
   * Read and write are one atomic step, the way `consumeRecoveryCode` does it:
   * a plain read-then-write lets two requests carrying the same code both see
   * it unspent, which is the one property this buys.
   *
   * `onAccepted` runs after the code is spent, in the same transaction and
   * under the same lock, with the stored (encrypted) secret the code was
   * checked against. If it throws, the spend rolls back with it.
   */
  private async consumeTotp(
    user: User,
    code: string,
    onAccepted?: (
      manager: EntityManager,
      checkedSecret: string
    ) => Promise<void>
  ): Promise<boolean> {
    if (user.totpSecret === null) {
      return false;
    }

    const token = normalizeOtpCode(code);

    return withTransaction(this.dataSource, async (manager) => {
      // The locked row carries the secret as well as the floor. Verifying
      // against it rather than against the caller's copy keeps a re-enrolment
      // that landed in between from being judged by the secret it replaced.
      const locked = await manager.findOne(User, {
        where: { id: user.id },
        lock: { mode: 'pessimistic_write' }
      });

      if (!locked || locked.totpSecret === null) {
        return false;
      }

      let secret: string;

      try {
        secret = this.encryption.decrypt(locked.totpSecret);
      } catch (err) {
        // A secret that will not decrypt is a key problem, not a wrong code.
        // It must be loud in the log and must still refuse the sign-in.
        this.logger.error('Failed to decrypt a stored TOTP secret', err);

        return false;
      }

      const result = verifySync({
        secret,
        token,
        digits: TOTP_DIGITS,
        period: TOTP_PERIOD_SECONDS,
        epochTolerance: TOTP_EPOCH_TOLERANCE_SECONDS,
        // Refuses a match at or below the floor. Passing the step back is what
        // the library documents for replay protection, and it beats comparing
        // against the clock: a code accepted one step in the past would
        // otherwise be recorded as the current step.
        afterTimeStep: locked.totpLastUsedStep ?? undefined
      });

      // `verifySync` covers the HOTP strategy too, and that branch carries no
      // step. This call never selects it: the strategy defaults to TOTP.
      if (!result.valid || !('timeStep' in result)) {
        return false;
      }

      await manager.update(User, user.id, {
        totpLastUsedStep: result.timeStep
      });
      await onAccepted?.(manager, locked.totpSecret);

      return true;
    });
  }

  private generateRecoveryCodes(): string[] {
    return Array.from({ length: MFA_RECOVERY_CODE_COUNT }, () => {
      const encoded = base32
        .encode(crypto.randomBytes(MFA_RECOVERY_CODE_BYTES), {
          padding: false
        })
        .toUpperCase();
      const groups: string[] = [];

      for (let i = 0; i < encoded.length; i += RECOVERY_CODE_GROUP) {
        groups.push(encoded.slice(i, i + RECOVERY_CODE_GROUP));
      }

      return groups.join('-');
    });
  }

  private assertAvailable(): void {
    if (!this.encryption.isConfigured) {
      throw new ApiError(
        ErrorKeys.AUTH.MFA_UNAVAILABLE,
        'Two-factor authentication is not available on this server'
      );
    }
  }

  private assertEnabled(user: User): void {
    if (user.totpEnabledAt === null) {
      throw this.notEnabledException();
    }
  }

  private notEnabledException(): ApiError {
    return new ApiError(
      ErrorKeys.AUTH.MFA_NOT_ENABLED,
      'Two-factor authentication is not enabled'
    );
  }

  private assertNotEnabled(user: User): void {
    if (user.totpEnabledAt !== null) {
      throw this.alreadyEnabledException();
    }
  }

  private alreadyEnabledException(): ApiError {
    return new ApiError(
      ErrorKeys.AUTH.MFA_ALREADY_ENABLED,
      'Two-factor authentication is already enabled'
    );
  }

  private recordChallengeFailure(
    user: User,
    stage: 'enrolment' | 'challenge' | 'recovery_code' | 'step_up',
    { context, attempt }: { context?: AuditContext; attempt?: number } = {}
  ): void {
    this.auditService.logFireAndForget({
      action: AuditAction.MFA_CHALLENGE_FAILURE,
      actorId: user.id,
      actorEmail: user.email,
      targetId: user.id,
      targetType: 'User',
      details: attempt === undefined ? { stage } : { stage, attempt },
      context
    });
  }

  /**
   * The authenticator is shut for the rest of the window. The recovery route
   * stays open on purpose: a brake that closes every door lets a caller who
   * holds only the password deny the owner their own account.
   */
  private challengeLockedException(remainingMs: number): ApiError {
    return lockedException(
      'Too many incorrect verification codes. Use a recovery code or try again later',
      ErrorKeys.AUTH.MFA_CHALLENGE_LOCKED,
      new Date(Date.now() + remainingMs)
    );
  }

  /**
   * The step-up code is shut for the rest of the window. The message names no
   * recovery code: that route answers a sign-in challenge, and it opens no
   * step-up.
   */
  stepUpLockedException(remainingMs: number): ApiError {
    return lockedException(
      'Too many incorrect verification codes. Try again later',
      ErrorKeys.AUTH.MFA_STEP_UP_LOCKED,
      new Date(Date.now() + remainingMs)
    );
  }

  /** A wrong code at the sign-in challenge, where no session exists yet. */
  private invalidCodeException(): ApiError {
    return new ApiError(
      ErrorKeys.AUTH.MFA_INVALID_CODE,
      'Verification code is incorrect'
    );
  }

  /** A wrong code that confirms a setup: a field of a signed-in request. */
  private invalidEnrolmentCodeException(): ApiError {
    return new ApiError(
      ErrorKeys.AUTH.MFA_ENROLMENT_INVALID_CODE,
      'Verification code is incorrect'
    );
  }
}
