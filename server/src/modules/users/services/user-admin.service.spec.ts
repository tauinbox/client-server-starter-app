import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ErrorKeys } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { ApiError } from '../../../common/errors/api-error';
import type { OwnRecordRefusal } from '../../audit/access-refusal.service';
import { AuditService } from '../../audit/audit.service';
import type { AppAbility } from '../../auth/casl/app-ability';
import { AuthService } from '../../auth/services/auth.service';
import { MfaService } from '../../auth/services/mfa.service';
import { MailService } from '../../mail/mail.service';
import { UserSessionRevocationRequiredEvent } from '../events/user-session-revocation-required.event';
import { UserAdminService } from './user-admin.service';
import { UsersService } from './users.service';

const actor = {
  actorId: 'admin-1',
  actorEmail: 'admin@example.com',
  context: { ip: '127.0.0.1' }
};
const stepUp = { currentPassword: 'secret' };

// @ts-expect-error partial mock: the instance check itself is a mock here
const ability: AppAbility = {};

const target = {
  id: 'user-1',
  email: 'user@example.com',
  locale: 'en',
  mfaEnabled: true,
  failedLoginAttempts: 0,
  lockedUntil: null
};

describe('UserAdminService', () => {
  let service: UserAdminService;
  // The steps of a flow in the order in which they ran.
  let steps: string[];
  let assertCanWrite: jest.Mock;
  let assertStepUp: jest.Mock;

  function step(name: string, result?: unknown): jest.Mock {
    return jest.fn(() => {
      steps.push(name);

      return Promise.resolve(result);
    });
  }

  beforeEach(async () => {
    steps = [];
    assertCanWrite = jest.fn(() => {
      steps.push('instance check');
    });
    assertStepUp = step('step-up');

    const module = await Test.createTestingModule({
      providers: [
        UserAdminService,
        {
          provide: UsersService,
          useValue: {
            findOne: jest.fn().mockResolvedValue(target),
            update: step('write', target),
            assertCanWrite,
            refuseOwnRecord: jest.fn(
              (_ability: AppAbility, { key, message }: OwnRecordRefusal) => {
                throw new ApiError(key, message);
              }
            )
          }
        },
        {
          provide: AuthService,
          useValue: {
            assertStepUp,
            removeLinkedProviders: step('provider removal')
          }
        },
        {
          provide: MfaService,
          useValue: { resetByAdmin: step('factor reset') }
        },
        {
          provide: AuditService,
          useValue: {
            log: jest.fn(({ action }: { action: AuditAction }) => {
              steps.push(action);

              return Promise.resolve();
            })
          }
        },
        {
          provide: MailService,
          useValue: { sendPasswordChangedNotification: step('notice') }
        },
        {
          provide: EventEmitter2,
          useValue: {
            emit: jest.fn(),
            emitAsync: jest.fn((name: string) => {
              if (name === UserSessionRevocationRequiredEvent.name) {
                steps.push('session end');
              }

              return Promise.resolve([]);
            })
          }
        }
      ]
    }).compile();

    service = module.get(UserAdminService);
  });

  it('runs a credential change in its security order', async () => {
    await service.update(
      'user-1',
      { password: 'NewPassword1' },
      { ability, actor, stepUp }
    );

    expect(steps).toEqual([
      'instance check',
      'step-up',
      'write',
      'notice',
      'session end',
      'provider removal'
    ]);
  });

  it('asks for no factor and ends no session when only the name changes', async () => {
    await service.update('user-1', { name: 'New' }, { ability, actor, stepUp });

    expect(steps).toEqual(['write']);
  });

  it('refuses the own record before the step-up', async () => {
    const options = { ability, actor, stepUp };

    await expect(
      service.update(actor.actorId, { isActive: false }, options)
    ).rejects.toMatchObject({ errorKey: ErrorKeys.USERS.MODERATION_SELF });
    await expect(
      service.update(actor.actorId, { password: 'NewPassword1' }, options)
    ).rejects.toMatchObject({ errorKey: ErrorKeys.USERS.CREDENTIAL_SELF });
    await expect(
      service.resetMfa(actor.actorId, options)
    ).rejects.toMatchObject({ errorKey: ErrorKeys.USERS.MFA_RESET_SELF });
    await expect(
      service.revokeSessions(actor.actorId, options)
    ).rejects.toMatchObject({ errorKey: ErrorKeys.USERS.SESSION_REVOKE_SELF });

    expect(steps).toEqual([]);
  });

  it('spends no factor when the instance check refuses', async () => {
    assertCanWrite.mockImplementation(() => {
      throw new Error('forbidden');
    });

    await expect(
      service.update(
        'user-1',
        { password: 'NewPassword1' },
        { ability, actor, stepUp }
      )
    ).rejects.toThrow('forbidden');
    await expect(
      service.resetMfa('user-1', { ability, actor, stepUp })
    ).rejects.toThrow('forbidden');

    expect(steps).toEqual([]);
  });

  it('changes nothing when the step-up refuses', async () => {
    assertStepUp.mockRejectedValue(new Error('refused'));

    await expect(
      service.resetMfa('user-1', { ability, actor, stepUp })
    ).rejects.toThrow('refused');

    expect(steps).not.toContain('factor reset');
    expect(steps).not.toContain('session end');
  });

  it('writes the audit row of a session revocation before it ends them', async () => {
    await service.revokeSessions('user-1', { ability, actor });

    expect(steps).toEqual([
      'instance check',
      AuditAction.SESSION_REVOKE,
      'session end'
    ]);
  });
});
