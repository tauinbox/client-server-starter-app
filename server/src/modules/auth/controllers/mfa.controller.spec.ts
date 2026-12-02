import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { HttpException, HttpStatus } from '@nestjs/common';
import { Request as ExpressRequest, Response } from 'express';
import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { MfaController } from './mfa.controller';
import { AuthService } from '../services/auth.service';
import { MfaService } from '../services/mfa.service';
import { UsersService } from '../../users/services/users.service';
import { AuditService } from '../../audit/audit.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { User } from '../../users/entities/user.entity';
import { JwtAuthRequest } from '../types/auth.request';
import { createMockRequest } from '../../../common/testing/express.mock';
import { AuthCookies } from '../utils/auth-cookies';
import { SignInCompletionService } from '../services/sign-in-completion.service';
import { AccessRefusalService } from '../../audit/access-refusal.service';

type MockedResponse = { cookie: jest.Mock; clearCookie: jest.Mock };

function mockResponse(): MockedResponse & Response {
  return { cookie: jest.fn(), clearCookie: jest.fn() } as MockedResponse &
    Response;
}

const mockUser = { id: 'user-1', email: 'user@example.com' } as User;

// Every request the helpers below build carries this address and no request id.
const auditContext = { ip: '127.0.0.1', requestId: undefined };

function jwtRequest(cookies: Record<string, string> = {}): JwtAuthRequest {
  return createMockRequest({
    user: {
      userId: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      sessionId: 'session-1'
    },
    ip: '127.0.0.1',
    headers: {},
    cookies
  });
}

function publicRequest(cookies: Record<string, string> = {}): ExpressRequest {
  return createMockRequest({ ip: '127.0.0.1', headers: {}, cookies });
}

describe('MfaController', () => {
  let controller: MfaController;
  let authService: {
    assertStepUp: jest.Mock;
    login: jest.Mock;
    endPresentedSession: jest.Mock;
  };
  let mfaService: {
    beginEnrolment: jest.Mock;
    completeEnrolment: jest.Mock;
    disable: jest.Mock;
    regenerateRecoveryCodes: jest.Mock;
    verifyChallenge: jest.Mock;
    consumeRecoveryCode: jest.Mock;
  };
  let auditService: { logFireAndForget: jest.Mock };
  let metricsService: { recordAuthEvent: jest.Mock };
  let res: MockedResponse & Response;

  beforeEach(async () => {
    authService = {
      assertStepUp: jest.fn().mockResolvedValue(undefined),
      endPresentedSession: jest.fn().mockResolvedValue(undefined),
      login: jest.fn().mockResolvedValue({
        tokens: {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600
        },
        user: mockUser
      })
    };
    mfaService = {
      beginEnrolment: jest.fn().mockResolvedValue({
        secret: 'SECRET',
        otpauthUri: 'otpauth://totp/Nexus:user@example.com?secret=SECRET',
        qrDataUrl: 'data:image/png;base64,AAAA'
      }),
      completeEnrolment: jest
        .fn()
        .mockResolvedValue({ recoveryCodes: ['ABCDEFGH-IJKLMNOP-QRSTUVWX'] }),
      disable: jest.fn().mockResolvedValue(undefined),
      regenerateRecoveryCodes: jest
        .fn()
        .mockResolvedValue({ recoveryCodes: ['QRSTUVWX-YZ234567-ABCDEFGH'] }),
      verifyChallenge: jest.fn().mockResolvedValue({ user: mockUser }),
      consumeRecoveryCode: jest.fn().mockResolvedValue({ user: mockUser })
    };
    auditService = { logFireAndForget: jest.fn() };
    metricsService = { recordAuthEvent: jest.fn() };
    res = mockResponse();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [MfaController],
      providers: [
        AuthCookies,
        SignInCompletionService,
        { provide: AuthService, useValue: authService },
        { provide: MfaService, useValue: mfaService },
        {
          provide: UsersService,
          useValue: { findOne: jest.fn().mockResolvedValue(mockUser) }
        },
        { provide: AuditService, useValue: auditService },
        { provide: MetricsService, useValue: metricsService },
        AccessRefusalService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('development'),
            getOrThrow: jest.fn().mockReturnValue('604800')
          }
        }
      ]
    }).compile();

    controller = module.get<MfaController>(MfaController);
  });

  describe('setup', () => {
    it('demands a fresh proof of identity before it enrols a device', async () => {
      // A stolen session that could enrol its own authenticator would lock the
      // owner out of their own account.
      await controller.setup(
        jwtRequest(),
        { currentPassword: 'Password1' },
        res
      );

      expect(authService.assertStepUp).toHaveBeenCalledWith(mockUser, {
        currentPassword: 'Password1',
        operation: STEP_UP_OPERATION.MFA_SETUP,
        auditContext
      });
      expect(mfaService.beginEnrolment).toHaveBeenCalledWith(mockUser);
    });

    it('passes the re-authentication proof cookie through', async () => {
      await controller.setup(
        jwtRequest({ '__Host-reauth_proof': 'proof' }),
        {},
        res
      );

      expect(authService.assertStepUp).toHaveBeenCalledWith(mockUser, {
        reauthProof: 'proof',
        operation: STEP_UP_OPERATION.MFA_SETUP,
        auditContext
      });
    });

    it('does not enrol when the step-up fails', async () => {
      authService.assertStepUp.mockRejectedValue(
        new HttpException(
          { errorKey: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD },
          HttpStatus.BAD_REQUEST
        )
      );

      await expect(
        controller.setup(jwtRequest(), {}, res)
      ).rejects.toMatchObject({
        status: 400
      });
      expect(mfaService.beginEnrolment).not.toHaveBeenCalled();
    });
  });

  describe('enable', () => {
    it('returns the recovery codes for a correct code', async () => {
      const result = await controller.enable(jwtRequest(), { code: '123456' });

      expect(result).toEqual({ recoveryCodes: ['ABCDEFGH-IJKLMNOP-QRSTUVWX'] });
      expect(mfaService.completeEnrolment).toHaveBeenCalledWith(
        mockUser,
        '123456',
        expect.objectContaining({ ip: '127.0.0.1' })
      );
    });
  });

  describe('disable', () => {
    it('accepts an authenticator code in place of the password', async () => {
      await controller.disable(jwtRequest(), { code: '123456' }, res);

      expect(authService.assertStepUp).toHaveBeenCalledWith(mockUser, {
        operation: STEP_UP_OPERATION.MFA_DISABLE,
        totpCode: '123456',
        auditContext
      });
      expect(mfaService.disable).toHaveBeenCalled();
    });

    it('does not turn the factor off when the step-up fails', async () => {
      authService.assertStepUp.mockRejectedValue(
        new HttpException({}, HttpStatus.BAD_REQUEST)
      );

      await expect(
        controller.disable(jwtRequest(), {}, res)
      ).rejects.toBeDefined();
      expect(mfaService.disable).not.toHaveBeenCalled();
    });
  });

  describe('regenerateRecoveryCodes', () => {
    it('demands its own step-up operation, not the one disable uses', async () => {
      const result = await controller.regenerateRecoveryCodes(
        jwtRequest(),
        { currentPassword: 'Password1' },
        res
      );

      expect(authService.assertStepUp).toHaveBeenCalledWith(mockUser, {
        currentPassword: 'Password1',
        operation: STEP_UP_OPERATION.MFA_RECOVERY_CODES,
        auditContext
      });
      expect(result).toEqual({ recoveryCodes: ['QRSTUVWX-YZ234567-ABCDEFGH'] });
    });

    it('accepts an authenticator code in place of the password', async () => {
      await controller.regenerateRecoveryCodes(
        jwtRequest(),
        { code: '123456' },
        res
      );

      expect(authService.assertStepUp).toHaveBeenCalledWith(mockUser, {
        operation: STEP_UP_OPERATION.MFA_RECOVERY_CODES,
        totpCode: '123456',
        auditContext
      });
    });

    it('does not replace the codes when the step-up fails', async () => {
      authService.assertStepUp.mockRejectedValue(
        new HttpException({}, HttpStatus.BAD_REQUEST)
      );

      await expect(
        controller.regenerateRecoveryCodes(jwtRequest(), {}, res)
      ).rejects.toBeDefined();
      expect(mfaService.regenerateRecoveryCodes).not.toHaveBeenCalled();
    });
  });

  describe('the provider proof is cleared once the change is accepted', () => {
    const clearedProof: [string, { secure: boolean; path: string }] = [
      '__Host-reauth_proof',
      { secure: true, path: '/' }
    ];

    it('clears it after an enrolment starts', async () => {
      await controller.setup(
        jwtRequest({ '__Host-reauth_proof': 'proof' }),
        {},
        res
      );

      expect(res.clearCookie).toHaveBeenCalledWith(...clearedProof);
    });

    it('clears it after two-factor is turned off', async () => {
      await controller.disable(
        jwtRequest({ '__Host-reauth_proof': 'proof' }),
        { code: '123456' },
        res
      );

      expect(res.clearCookie).toHaveBeenCalledWith(...clearedProof);
    });

    it('clears it after the recovery codes are replaced', async () => {
      await controller.regenerateRecoveryCodes(
        jwtRequest({ '__Host-reauth_proof': 'proof' }),
        { code: '123456' },
        res
      );

      expect(res.clearCookie).toHaveBeenCalledWith(...clearedProof);
    });

    it('keeps it when the step-up refuses the caller', async () => {
      authService.assertStepUp.mockRejectedValue(
        new HttpException({}, HttpStatus.BAD_REQUEST)
      );

      await expect(
        controller.disable(
          jwtRequest({ '__Host-reauth_proof': 'proof' }),
          {},
          res
        )
      ).rejects.toBeDefined();

      expect(res.clearCookie).not.toHaveBeenCalled();
    });
  });

  describe('verify', () => {
    it('issues the session the password alone did not buy', async () => {
      const result = await controller.verify(
        publicRequest(),
        { mfaToken: 'pending', code: '123456' },
        res
      );

      expect(result).toEqual({
        tokens: { access_token: 'access-token', expires_in: 3600 },
        user: mockUser
      });
    });

    it('sets the refresh cookie only at this point', async () => {
      await controller.verify(
        publicRequest(),
        { mfaToken: 'pending', code: '123456' },
        res
      );

      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-refresh_token',
        'refresh-token',
        expect.objectContaining({ httpOnly: true, secure: true, path: '/' })
      );
    });

    it('records the sign-in as complete only after the second factor', async () => {
      await controller.verify(
        publicRequest(),
        { mfaToken: 'pending', code: '123456' },
        res
      );

      expect(auditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_SUCCESS,
          details: { factor: 'mfa' }
        })
      );
      expect(metricsService.recordAuthEvent).toHaveBeenCalledWith(
        'login_success'
      );
    });

    it('names the provider when a provider round trip started the sign-in', async () => {
      mfaService.verifyChallenge.mockResolvedValue({
        user: mockUser,
        provider: 'google'
      });

      await controller.verify(
        publicRequest(),
        { mfaToken: 'pending', code: '123456' },
        res
      );

      expect(auditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_SUCCESS,
          details: { factor: 'mfa', method: 'oauth', provider: 'google' }
        })
      );
    });

    it('issues no session when the code is refused', async () => {
      mfaService.verifyChallenge.mockRejectedValue(
        new HttpException(
          { errorKey: ErrorKeys.AUTH.MFA_INVALID_CODE },
          HttpStatus.UNAUTHORIZED
        )
      );

      await expect(
        controller.verify(
          publicRequest(),
          { mfaToken: 'pending', code: '000000' },
          res
        )
      ).rejects.toMatchObject({ status: 401 });
      expect(res.cookie).not.toHaveBeenCalled();
      expect(authService.login).not.toHaveBeenCalled();
      expect(authService.endPresentedSession).not.toHaveBeenCalled();
    });

    it('ends the session of the refresh cookie the browser presented, before the new one exists', async () => {
      await controller.verify(
        publicRequest({ '__Host-refresh_token': 'previous-refresh-token' }),
        { mfaToken: 'pending', code: '123456' },
        res
      );

      expect(authService.endPresentedSession).toHaveBeenCalledWith(
        'previous-refresh-token'
      );
      expect(
        authService.endPresentedSession.mock.invocationCallOrder[0]
      ).toBeLessThan(authService.login.mock.invocationCallOrder[0]);
    });
  });

  describe('recovery', () => {
    it('signs the account in with a recovery code', async () => {
      const result = await controller.recovery(
        publicRequest(),
        { mfaToken: 'pending', recoveryCode: 'ABCDEFGH-IJKLMNOP-QRSTUVWX' },
        res
      );

      expect(mfaService.consumeRecoveryCode).toHaveBeenCalledWith(
        'pending',
        'ABCDEFGH-IJKLMNOP-QRSTUVWX',
        expect.objectContaining({ ip: '127.0.0.1' })
      );
      expect(result.user).toBe(mockUser);
      expect(res.cookie).toHaveBeenCalled();
    });

    it('names the provider when a provider round trip started the sign-in', async () => {
      mfaService.consumeRecoveryCode.mockResolvedValue({
        user: mockUser,
        provider: 'github'
      });

      await controller.recovery(
        publicRequest(),
        { mfaToken: 'pending', recoveryCode: 'ABCDEFGH-IJKLMNOP-QRSTUVWX' },
        res
      );

      expect(auditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_SUCCESS,
          details: { factor: 'mfa', method: 'oauth', provider: 'github' }
        })
      );
    });

    it('ends the session of the refresh cookie the browser presented', async () => {
      await controller.recovery(
        publicRequest({ '__Host-refresh_token': 'previous-refresh-token' }),
        { mfaToken: 'pending', recoveryCode: 'ABCDEFGH-IJKLMNOP-QRSTUVWX' },
        res
      );

      expect(authService.endPresentedSession).toHaveBeenCalledWith(
        'previous-refresh-token'
      );
    });
  });
});
