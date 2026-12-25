import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuditService } from '../../audit/audit.service';
import { MailService } from '../../mail/mail.service';
import { UsersService } from '../../users/services/users.service';
import { AuthService } from './auth.service';
import { ProfileService } from './profile.service';

const actor = {
  actorId: 'user-1',
  actorEmail: 'user@example.com',
  context: { ip: '127.0.0.1' }
};

describe('ProfileService', () => {
  let service: ProfileService;
  // The steps of a flow in the order in which they ran.
  let steps: string[];
  let assertStepUpForUser: jest.Mock;
  let onSessionsEnded: jest.Mock;

  function step(name: string, result?: unknown): jest.Mock {
    return jest.fn(() => {
      steps.push(name);

      return Promise.resolve(result);
    });
  }

  beforeEach(async () => {
    steps = [];
    assertStepUpForUser = step('step-up', { password: 'verified-hash' });
    onSessionsEnded = jest.fn(() => {
      steps.push('caller told');
    });

    const module = await Test.createTestingModule({
      providers: [
        ProfileService,
        {
          provide: AuthService,
          useValue: {
            assertStepUpForUser,
            revokeAllUserSessions: step('session end'),
            removeLinkedProviders: step('provider removal'),
            linkedProviders: step('provider read', [])
          }
        },
        {
          provide: UsersService,
          useValue: { update: step('write', { email: 'user@example.com' }) }
        },
        {
          provide: AuditService,
          useValue: { logFireAndForget: step('audit row') }
        },
        {
          provide: MailService,
          useValue: { sendPasswordChangedNotification: step('notice') }
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } }
      ]
    }).compile();

    service = module.get(ProfileService);
  });

  it('runs a password change in its security order', async () => {
    await service.update(
      {
        password: 'NewPassword1',
        currentPassword: 'old',
        removeLinkedProviders: true
      },
      { actor, onSessionsEnded }
    );

    expect(steps).toEqual([
      'step-up',
      'write',
      'session end',
      'caller told',
      'audit row',
      'provider removal',
      'provider read',
      'notice'
    ]);
  });

  it('writes nothing when the step-up refuses', async () => {
    assertStepUpForUser.mockRejectedValue(new Error('refused'));

    await expect(
      service.update({ password: 'NewPassword1' }, { actor, onSessionsEnded })
    ).rejects.toThrow('refused');

    expect(steps).toEqual([]);
  });

  it('ends no session for a change without a password', async () => {
    await service.update({ locale: 'ru' }, { actor, onSessionsEnded });

    expect(steps).toEqual(['write']);
  });
});
