import { Injectable } from '@nestjs/common';
import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { ApiError } from '../../../common/errors/api-error';
import { AuditService, type SignedInActor } from '../../audit/audit.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { UsersService } from '../../users/services/users.service';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import { AuthService, type StepUpFactors } from './auth.service';
import { RefreshTokenService } from './refresh-token.service';

interface SessionEndOptions {
  actor: SignedInActor;
  /** The session of the calling device. */
  currentSessionId: string;
  stepUp: StepUpFactors;
}

/** The flows that end the sessions of the caller, each with its audit row. */
@Injectable()
export class OwnSessionsService {
  constructor(
    private readonly authService: AuthService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly usersService: UsersService,
    private readonly auditService: AuditService,
    private readonly metricsService: MetricsService
  ) {}

  /**
   * Per device, not per account. A refresh token that never arrived ends
   * nothing: the caller asked to sign this device out, and evicting the rest
   * on a trigger it cannot see is a behaviour it did not ask for.
   */
  async logout(actor: SignedInActor, refreshToken?: string): Promise<void> {
    const endedSession = await this.authService.logoutSession(
      actor.actorId,
      refreshToken
    );

    this.auditService.logFireAndForget({
      action: AuditAction.USER_LOGOUT,
      ...actor,
      details: { scope: endedSession ? 'session' : 'none' }
    });
    this.metricsService.recordAuthEvent('logout');
  }

  /**
   * The session of the calling device is refused: ending it here would leave
   * the refresh cookie in the browser, and the sign-out route already ends it
   * and clears the cookie.
   */
  async revokeOne(
    sessionId: string,
    { actor, currentSessionId, stepUp }: SessionEndOptions
  ): Promise<void> {
    // Ahead of the step-up: the caller already knows its own session id, and a
    // request refused anyway must not spend a single-use provider proof.
    if (sessionId === currentSessionId) {
      throw new ApiError(
        ErrorKeys.AUTH.SESSION_IS_CURRENT,
        'Use sign out to end the session of this device'
      );
    }

    await this.assertStepUp(actor, stepUp);

    const ended = await this.refreshTokenService.deleteUserSession(
      actor.actorId,
      sessionId
    );

    if (!ended) {
      throw new ApiError(ErrorKeys.AUTH.SESSION_NOT_FOUND, 'Session not found');
    }

    this.logRevoke(actor, { scope: 'one', count: 1 });
  }

  /** Returns how many sessions ended. */
  async revokeOthers({
    actor,
    currentSessionId,
    stepUp
  }: SessionEndOptions): Promise<number> {
    await this.assertStepUp(actor, stepUp);

    const count = await this.refreshTokenService.deleteOtherSessions(
      actor.actorId,
      currentSessionId
    );

    this.logRevoke(actor, { scope: 'others', count });

    return count;
  }

  /**
   * Runs before the session lookup, so a caller without a fresh proof learns
   * nothing about which session ids exist.
   */
  private async assertStepUp(
    actor: SignedInActor,
    { currentPassword, code, reauthProof }: StepUpFactors
  ): Promise<void> {
    const user = await this.usersService.findOne(actor.actorId, SYSTEM_ABILITY);

    await this.authService.assertStepUp(user, {
      currentPassword,
      reauthProof,
      operation: STEP_UP_OPERATION.SESSION_REVOKE,
      totpCode: code,
      auditContext: actor.context
    });
  }

  /** The device label is client data, so it never enters the audit row. */
  private logRevoke(
    actor: SignedInActor,
    details: { scope: 'one' | 'others'; count: number }
  ): void {
    this.auditService.logFireAndForget({
      action: AuditAction.SESSION_REVOKE,
      ...actor,
      targetId: actor.actorId,
      targetType: 'User',
      details
    });
  }
}
