import { Test } from '@nestjs/testing';
import { ErrorKeys } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { AuditService } from '../../audit/audit.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { UsersService } from '../../users/services/users.service';
import { AuthService } from './auth.service';
import { OwnSessionsService } from './own-sessions.service';
import { RefreshTokenService } from './refresh-token.service';

const actor = {
  actorId: 'user-1',
  actorEmail: 'user@example.com',
  context: { ip: '127.0.0.1' }
};
const options = {
  actor,
  currentSessionId: 'current',
  stepUp: { reauthProof: 'proof' }
};

describe('OwnSessionsService', () => {
  let service: OwnSessionsService;
  let authService: { assertStepUp: jest.Mock; logoutSession: jest.Mock };
  let refreshTokens: {
    deleteUserSession: jest.Mock;
    deleteOtherSessions: jest.Mock;
  };
  let logFireAndForget: jest.Mock;

  beforeEach(async () => {
    authService = {
      assertStepUp: jest.fn().mockResolvedValue(undefined),
      logoutSession: jest.fn().mockResolvedValue(true)
    };
    refreshTokens = {
      deleteUserSession: jest.fn().mockResolvedValue(true),
      deleteOtherSessions: jest.fn().mockResolvedValue(3)
    };
    logFireAndForget = jest.fn();

    const module = await Test.createTestingModule({
      providers: [
        OwnSessionsService,
        { provide: AuthService, useValue: authService },
        { provide: RefreshTokenService, useValue: refreshTokens },
        {
          provide: UsersService,
          useValue: { findOne: jest.fn().mockResolvedValue({ id: 'user-1' }) }
        },
        { provide: AuditService, useValue: { logFireAndForget } },
        { provide: MetricsService, useValue: { recordAuthEvent: jest.fn() } }
      ]
    }).compile();

    service = module.get(OwnSessionsService);
  });

  it.each([
    [true, 'session'],
    [false, 'none']
  ])('audits a sign-out that ended a session: %s', async (ended, scope) => {
    authService.logoutSession.mockResolvedValue(ended);

    await service.logout(actor, { currentSessionId: 'current' });

    expect(logFireAndForget).toHaveBeenCalledWith({
      ...actor,
      action: AuditAction.USER_LOGOUT,
      details: { scope }
    });
  });

  it('refuses the session of the calling device before the step-up', async () => {
    await expect(service.revokeOne('current', options)).rejects.toMatchObject({
      errorKey: ErrorKeys.AUTH.SESSION_IS_CURRENT
    });

    expect(authService.assertStepUp).not.toHaveBeenCalled();
  });

  it('ends nothing and audits nothing when the step-up refuses', async () => {
    authService.assertStepUp.mockRejectedValue(new Error('refused'));

    await expect(service.revokeOne('other', options)).rejects.toThrow(
      'refused'
    );
    await expect(service.revokeOthers(options)).rejects.toThrow('refused');

    expect(refreshTokens.deleteUserSession).not.toHaveBeenCalled();
    expect(refreshTokens.deleteOtherSessions).not.toHaveBeenCalled();
    expect(logFireAndForget).not.toHaveBeenCalled();
  });

  it('keeps the calling device and returns the count of the others', async () => {
    await expect(service.revokeOthers(options)).resolves.toBe(3);

    expect(refreshTokens.deleteOtherSessions).toHaveBeenCalledWith(
      'user-1',
      'current'
    );
  });
});
