import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { UsersService } from '../../users/services/users.service';
import { User } from '../../users/entities/user.entity';
import { addUserRole } from '../../users/utils/user-roles';
import { UserCreatedEvent } from '../../users/events/user-created.event';
import {
  addressTakenWhere,
  emailExistsConflict
} from '../../users/utils/email-taken';
import { OAuthAccount } from '../entities/oauth-account.entity';
import { AccountSecurityChangedEvent } from '../events/account-security-changed.event';
import { OAuthAccountService } from './oauth-account.service';
import { RoleService } from './role.service';
import { MfaService } from './mfa.service';
import { OAuthUserProfile, ProviderIdentity } from '../types/oauth-profile';
import { AuditService, AuditContext } from '../../audit/audit.service';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { MailService } from '../../mail/mail.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { issueMailedToken } from '../../../common/utils/issue-mailed-token.util';
import { maskEmail } from '@app/shared/utils/email';
import { isUniqueViolation } from '../../../common/utils/is-unique-violation.util';
import { withTransaction } from '../../../common/utils/with-transaction.util';
import {
  SYSTEM_ROLES,
  ErrorKeys,
  OAUTH_ERROR,
  VERIFICATION_TOKEN_EXPIRY_MS,
  type CountryCode
} from '@app/shared/constants';
import {
  hasUnmailableCharacter,
  normalizeEmail
} from '@app/shared/utils/email';
import {
  accountRefusal,
  signedTokenAccount
} from '@app/shared/utils/token-revocation';
import { OAuthAuthenticationFailedException } from '../exceptions/oauth-authentication-failed.exception';
import { AccountRefusedException } from '../exceptions/account-refused.exception';
import type { MfaRequiredResponse } from '@app/shared/types';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import { ApiError } from '../../../common/errors/api-error';

/**
 * A provider identity that no account holds. No account exists yet: the
 * profile waits in a signed cookie until the user declares the country.
 */
export interface OAuthSignupRequired {
  signupProfile: OAuthUserProfile;
}

@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly usersService: UsersService,
    private readonly oauthAccountService: OAuthAccountService,
    private readonly roleService: RoleService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
    private readonly mfaService: MfaService,
    private readonly metricsService: MetricsService,
    private readonly eventEmitter: EventEmitter2
  ) {}

  /**
   * A provider proves one credential. An account that carries a second factor
   * is therefore not signed in yet, exactly as it is not signed in by a correct
   * password: it answers with a challenge and `POST /auth/mfa/verify` finishes
   * the sign-in.
   *
   * No session is created here on either branch. The provider redirect
   * carries no refresh cookie, so only `POST /auth/oauth/exchange` can end the
   * session the browser replaces before a new one is counted against the limit.
   */
  async loginWithOAuth(
    profile: OAuthUserProfile,
    auditContext?: AuditContext
  ): Promise<User | MfaRequiredResponse | OAuthSignupRequired> {
    const user = await this.findUserForOAuth(profile, auditContext);

    if (!user) {
      return { signupProfile: await this.signupProfile(profile) };
    }

    // The gate of the password sign-in. After the upgrade above, so a provider
    // that asserts this address clears it.
    if (!user.isEmailVerified) {
      throw new OAuthAuthenticationFailedException(
        OAUTH_ERROR.EMAIL_NOT_VERIFIED,
        { accountId: user.id }
      );
    }

    if (user.totpEnabledAt) {
      return {
        mfaRequired: true,
        ...this.mfaService.issuePendingToken(user, {
          provider: profile.provider
        })
      };
    }

    return user;
  }

  /** The account that the provider identity is linked to, else null. */
  private async findUserForOAuth(
    profile: OAuthUserProfile,
    auditContext?: AuditContext
  ): Promise<User | null> {
    const existingOAuth =
      await this.oauthAccountService.findByProviderAndProviderId(
        profile.provider,
        profile.providerId
      );

    if (!existingOAuth) {
      return null;
    }

    // `lockedUntil` counts password guesses; locking the provider path too
    // would let an attacker deny the owner every way in.
    // A soft delete keeps the links, so a deleted owner is refused here.
    const owner = accountRefusal(
      await this.usersService.findById(existingOAuth.userId)
    );

    if ('refusal' in owner) {
      throw new AccountRefusedException(existingOAuth.userId, owner.refusal);
    }

    const { user } = owner;

    // Verifying unconditionally would void the mail sent at creation for
    // providers that assert nothing (VK), opening password login on an
    // unproven address.
    if (
      !user.isEmailVerified &&
      profile.emailVerified &&
      this.assertsSameEmail(profile, user)
    ) {
      user.isEmailVerified = await this.usersService.markEmailVerified(
        user.id,
        { email: user.email }
      );

      if (user.isEmailVerified) {
        this.auditService.logFireAndForget({
          action: AuditAction.EMAIL_VERIFIED,
          actorId: user.id,
          actorEmail: user.email,
          targetId: user.id,
          targetType: 'User',
          details: { source: 'oauth', provider: profile.provider },
          context: auditContext
        });
      }
    }

    return user;
  }

  /**
   * The profile that a later `createOAuthUser` receives. The refusals that do
   * not depend on the country come here, so the user does not declare a
   * country for an account that cannot be created.
   */
  private async signupProfile(
    profile: OAuthUserProfile
  ): Promise<OAuthUserProfile> {
    // Canonicalized again here rather than trusted from the strategy: this is
    // the only writer of OAuth-created users, and a provider-cased address
    // would create a duplicate the conflict check can never see.
    const email = normalizeEmail(profile.email);

    // Only creation needs an address; a linked account signs in without one. An
    // address that no mail can reach is the same case for the user as none.
    if (!email || hasUnmailableCharacter(email)) {
      throw new OAuthAuthenticationFailedException(OAUTH_ERROR.NO_EMAIL);
    }

    if (
      await this.dataSource
        .getRepository(User)
        .exists({ where: addressTakenWhere(email) })
    ) {
      throw new OAuthAuthenticationFailedException(
        OAUTH_ERROR.EMAIL_ALREADY_REGISTERED
      );
    }

    return { ...profile, email };
  }

  /**
   * Creates the account of a provider identity after the user declared the
   * country of residence. The caller checked the region of the country.
   * `profile` comes from the signed cookie that `loginWithOAuth` produced, so
   * its address is canonical; the address check runs again, because the
   * address can be taken since the callback.
   */
  async createOAuthUser(
    profile: OAuthUserProfile,
    {
      residenceCountry,
      auditContext
    }: { residenceCountry: CountryCode; auditContext?: AuditContext }
  ): Promise<User> {
    const { email } = profile;

    // Email verification: trust the provider's `emailVerified` flag.
    // If the provider asserts the email is verified, mark verified;
    // otherwise issue a verification token and send the email.
    const isEmailVerified = profile.emailVerified;
    const verification = isEmailVerified
      ? null
      : issueMailedToken(VERIFICATION_TOKEN_EXPIRY_MS);

    // One transaction: a failure after the user insert would leave an account
    // with no provider link, and nobody could sign in to it.
    const createdUserId = await withTransaction(
      this.dataSource,
      async (manager) => {
        // Do NOT auto-link OAuth to a pre-existing local account: a provider
        // asserting an address is not consent to take over that account.
        // An address another account is changing to is reserved as well,
        // matching register; otherwise that owner's confirmation fails.
        const existing = await manager.findOne(User, {
          where: addressTakenWhere(email)
        });

        if (existing) {
          throw emailExistsConflict();
        }

        let newUser: User;

        try {
          newUser = await manager.save(User, {
            email,
            name: profile.name || email.split('@')[0],
            password: null,
            isEmailVerified,
            emailVerificationToken: verification?.hashedToken ?? null,
            emailVerificationExpiresAt: verification?.expiresAt ?? null,
            residenceCountry
          });

          await manager.insert(OAuthAccount, {
            userId: newUser.id,
            provider: profile.provider,
            providerId: profile.providerId
          });
        } catch (error: unknown) {
          // The address, or the provider identity, was taken by a concurrent
          // sign-up. Either way this account is not created.
          if (isUniqueViolation(error)) {
            throw emailExistsConflict();
          }

          throw error;
        }

        const userRole = await this.roleService.findRoleByName(
          SYSTEM_ROLES.USER
        );

        await addUserRole(manager, { userId: newUser.id, roleId: userRole.id });

        return newUser.id;
      }
    );

    // The account exists once the transaction commits, so an audit outage
    // must not turn this sign-in into a failure the user sees.
    this.auditService.logFireAndForget({
      action: AuditAction.USER_REGISTER,
      actorId: createdUserId,
      actorEmail: email,
      targetId: createdUserId,
      targetType: 'User',
      details: { provider: profile.provider },
      context: auditContext
    });
    this.metricsService.recordAuthEvent('register');
    this.eventEmitter.emit(
      UserCreatedEvent.name,
      new UserCreatedEvent(createdUserId)
    );

    if (verification) {
      this.mailService
        .sendEmailVerification(email, verification.rawToken)
        .catch((err) =>
          this.logger.error(
            `Failed to send OAuth verification email to ${maskEmail(email)}`,
            err
          )
        );
    }

    // Re-read with `roles` relation so the response includes the full
    // RoleResponse[] shape expected by UserResponseDto.
    return this.usersService.findOne(createdUserId, SYSTEM_ABILITY);
  }

  /** A provider vouching for a different mailbox says nothing about this one. */
  private assertsSameEmail(profile: OAuthUserProfile, user: User): boolean {
    const asserted = normalizeEmail(profile.email);

    return !!asserted && asserted === normalizeEmail(user.email);
  }

  /**
   * Inserts the link in one transaction with the intent check. The user row is
   * read `FOR SHARE`, and a password reset or an administrator recovery updates
   * that row: if the recovery comes first, this check sees its revocation time;
   * if this link comes first, the recovery waits and then deletes the new row.
   * `created` is false when the identity was already linked to this user.
   */
  private async insertLink(
    userId: string,
    { provider, providerId }: ProviderIdentity,
    linkTokenIssuedAtMs: number
  ): Promise<{ user: User; created: boolean }> {
    try {
      const user = await withTransaction(this.dataSource, async (manager) => {
        const user = await manager.findOne(User, {
          where: { id: userId },
          lock: { mode: 'pessimistic_read' }
        });

        const holder = this.validIntentHolder(user, {
          userId,
          intentIssuedAtMs: linkTokenIssuedAtMs
        });

        await manager.insert(OAuthAccount, { userId, provider, providerId });

        return holder;
      });

      return { user, created: true };
    } catch (error: unknown) {
      if (!isUniqueViolation(error)) {
        throw error;
      }

      // Read after the rollback: the failed insert aborted the transaction.
      const existing =
        await this.oauthAccountService.findByProviderAndProviderId(
          provider,
          providerId
        );

      if (existing && existing.userId !== userId) {
        throw new ApiError(
          ErrorKeys.AUTH.OAUTH_ALREADY_LINKED,
          'This OAuth account is already linked to another user'
        );
      }

      if (existing) {
        const user = await this.intentHolder(userId, linkTokenIssuedAtMs);

        return { user, created: false };
      }

      // The identity is free, so the user already holds another identity of
      // this provider: the API addresses a linked provider by name only.
      throw new ApiError(
        ErrorKeys.AUTH.OAUTH_PROVIDER_ALREADY_LINKED,
        'A provider account of this kind is already linked'
      );
    }
  }

  /**
   * Confirms that a completed provider round trip re-authenticated the account
   * the intent names. Two things have to hold, and neither is implied by the
   * other: the account must still be usable, and the identity the provider just
   * vouched for must already belong to it. Without the second check any second
   * account at the same provider would satisfy the gate.
   */
  async assertReauthenticated(
    userId: string,
    { provider, providerId }: ProviderIdentity,
    reauthTokenIssuedAtMs: number
  ): Promise<void> {
    await this.intentHolder(userId, reauthTokenIssuedAtMs);

    const account = await this.oauthAccountService.findByProviderAndProviderId(
      provider,
      providerId
    );

    if (!account || account.userId !== userId) {
      throw new ApiError(
        ErrorKeys.AUTH.REAUTH_REQUIRED,
        'The provider identity does not belong to this account'
      );
    }
  }

  /**
   * A linked provider is an authentication factor, never an email assertion:
   * the provider's address is deliberately not passed in, because linking a
   * provider whose profile carries a different mailbox is legitimate - the
   * session already proves identity.
   *
   * `linkTokenIssuedAtMs` is the issue time of the link token in epoch
   * milliseconds. It is required, not optional: the caller must state when the
   * intent was proved.
   */
  async linkOAuthToUser(
    userId: string,
    { provider, providerId }: ProviderIdentity,
    {
      linkTokenIssuedAtMs,
      auditContext
    }: { linkTokenIssuedAtMs: number; auditContext?: AuditContext }
  ): Promise<void> {
    const { user, created } = await this.insertLink(
      userId,
      { provider, providerId },
      linkTokenIssuedAtMs
    );

    if (!created) {
      return;
    }

    this.auditService.logFireAndForget({
      action: AuditAction.OAUTH_LINK,
      actorId: userId,
      actorEmail: user.email,
      targetId: userId,
      targetType: 'User',
      details: { provider },
      context: auditContext
    });

    this.mailService
      .sendOAuthLinkedNotification(user.email, provider, {
        locale: user.locale,
        ip: auditContext?.ip
      })
      .catch((err) =>
        this.logger.error('Failed to send provider-linked notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(userId, {
        kind: 'provider_linked',
        payload: { provider }
      })
    );
  }

  /**
   * Loads the account that an intent cookie names. The cookie can outlive the
   * session that minted it - another tab, another device, a replayed request -
   * so the account must still be active and the intent must postdate the last
   * revocation. The callback turns each refusal into the same redirect.
   */
  private async intentHolder(
    userId: string,
    intentIssuedAtMs: number
  ): Promise<User> {
    return this.validIntentHolder(await this.usersService.findById(userId), {
      userId,
      intentIssuedAtMs
    });
  }

  private validIntentHolder(
    user: User | null,
    { userId, intentIssuedAtMs }: { userId: string; intentIssuedAtMs: number }
  ): User {
    const verdict = signedTokenAccount(user, intentIssuedAtMs);

    if ('refusal' in verdict) {
      throw new AccountRefusedException(userId, verdict.refusal);
    }

    return verdict.user;
  }
}
