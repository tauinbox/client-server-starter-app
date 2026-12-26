import { HttpErrorResponse } from '@angular/common/http';
import { Injector, runInInjectionContext, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ErrorKeys, type ErrorKey } from '@app/shared/constants';
import type { StepUpFactor } from './step-up-factor-form';
import { createStepUpFactorForm, stepUpFactorOf } from './step-up-factor-form';

describe('stepUpFactorOf', () => {
  it('picks the password while the account has one or is not loaded', () => {
    expect(stepUpFactorOf(null)).toBe('password');
    expect(stepUpFactorOf({ hasPassword: true, mfaEnabled: true })).toBe(
      'password'
    );
  });

  it('picks the code for an account with no password and an authenticator', () => {
    expect(stepUpFactorOf({ hasPassword: false, mfaEnabled: true })).toBe(
      'code'
    );
  });

  it('picks none for an account with neither factor', () => {
    expect(stepUpFactorOf({ hasPassword: false, mfaEnabled: false })).toBe(
      'none'
    );
  });
});

describe('createStepUpFactorForm', () => {
  function create(initial: StepUpFactor) {
    const factor = signal<StepUpFactor>(initial);
    const stepUp = runInInjectionContext(TestBed.inject(Injector), () =>
      createStepUpFactorForm(factor, {
        passwordRequired: 'test.passwordRequired',
        codeRequired: 'test.codeRequired'
      })
    );

    return { factor, stepUp };
  }

  it('checks only the field of the current factor', () => {
    const { factor, stepUp } = create('password');

    expect(stepUp.invalid()).toBe(true);

    stepUp.passwordModel.set({ currentPassword: 'secret' });
    expect(stepUp.invalid()).toBe(false);

    factor.set('code');
    expect(stepUp.invalid()).toBe(true);

    stepUp.codeModel.set({ code: '123456' });
    expect(stepUp.invalid()).toBe(false);
  });

  it('is always invalid for none', () => {
    const { stepUp } = create('none');

    stepUp.passwordModel.set({ currentPassword: 'secret' });
    stepUp.codeModel.set({ code: '123456' });
    expect(stepUp.invalid()).toBe(true);
  });

  it('sends exactly one field, with the code trimmed', () => {
    const { factor, stepUp } = create('password');

    stepUp.passwordModel.set({ currentPassword: ' secret ' });
    stepUp.codeModel.set({ code: ' 123456 ' });
    expect(stepUp.request()).toEqual({ currentPassword: ' secret ' });

    factor.set('code');
    expect(stepUp.request()).toEqual({ code: '123456' });
  });

  it('runs one action at a time on the field of the current factor', async () => {
    const { factor, stepUp } = create('code');
    const pending = Promise.withResolvers<undefined>();
    const action = vi.fn(() => pending.promise);

    stepUp.codeModel.set({ code: '123456' });
    const first = stepUp.submit(action);

    expect(stepUp.submitting()).toBe(true);
    expect(stepUp.codeForm().submitting()).toBe(true);
    expect(await stepUp.submit(action)).toBe(false);
    expect(action).toHaveBeenCalledOnce();

    pending.resolve(undefined);
    expect(await first).toBe(true);
    expect(stepUp.submitting()).toBe(false);

    factor.set('password');
    expect(await stepUp.submit(action)).toBe(false);
    expect(action).toHaveBeenCalledOnce();
  });

  it('runs nothing for none', async () => {
    const { stepUp } = create('none');
    const action = vi.fn(() => Promise.resolve(undefined));

    expect(await stepUp.submit(action)).toBe(false);
    expect(action).not.toHaveBeenCalled();
    expect(stepUp.submitting()).toBe(false);
  });

  describe('a refused factor', () => {
    const refusal = (errorKey: ErrorKey) =>
      new HttpErrorResponse({ status: 403, error: { errorKey } });

    it('shows a wrong password on its field until the value changes', () => {
      const { stepUp } = create('password');
      const field = stepUp.passwordForm.currentPassword;

      stepUp.passwordModel.set({ currentPassword: 'wrong' });
      stepUp.request();

      expect(
        stepUp.hold(refusal(ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD))
      ).toBe(true);
      expect(field().errors()).toEqual([
        expect.objectContaining({
          message: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD
        })
      ]);
      // The form field shows an error of a touched field only.
      expect(field().touched()).toBe(true);
      expect(stepUp.invalid()).toBe(true);

      stepUp.passwordModel.set({ currentPassword: 'other' });
      expect(stepUp.invalid()).toBe(false);
    });

    it('shows a wrong code on its field, with the spaces of the user', () => {
      const { stepUp } = create('code');
      const field = stepUp.codeForm.code;

      stepUp.codeModel.set({ code: ' 000000 ' });
      stepUp.request();

      expect(
        stepUp.hold(refusal(ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE))
      ).toBe(true);
      expect(field().errors()).toEqual([
        expect.objectContaining({
          message: ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE
        })
      ]);
      expect(field().touched()).toBe(true);
    });

    it.each([
      ['password', ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE],
      ['code', ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD],
      ['none', ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD],
      ['password', ErrorKeys.AUTH.REAUTH_REQUIRED]
    ] as const)('leaves to the caller with %s: %s', (factor, errorKey) => {
      const { stepUp } = create(factor);

      stepUp.passwordModel.set({ currentPassword: 'secret' });
      stepUp.codeModel.set({ code: '123456' });
      stepUp.request();

      expect(stepUp.hold(refusal(errorKey))).toBe(false);
      expect(stepUp.passwordForm().valid()).toBe(true);
      expect(stepUp.codeForm().valid()).toBe(true);
    });

    it.each([
      ['password', ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD],
      ['code', ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE]
    ] as const)(
      'leaves a %s that changed during the request to the caller',
      (factor, errorKey) => {
        const { stepUp } = create(factor);

        stepUp.passwordModel.set({ currentPassword: 'wrong' });
        stepUp.codeModel.set({ code: '000000' });
        stepUp.request();
        stepUp.passwordModel.set({ currentPassword: 'other' });
        stepUp.codeModel.set({ code: '123456' });

        expect(stepUp.hold(refusal(errorKey))).toBe(false);
        expect(stepUp.invalid()).toBe(false);
      }
    );

    it.each([
      ['password', ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD],
      ['code', ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE]
    ] as const)(
      'accepts the same %s again after a reset',
      (factor, errorKey) => {
        const { stepUp } = create(factor);
        const fill = () => {
          stepUp.passwordModel.set({ currentPassword: 'refused' });
          stepUp.codeModel.set({ code: '000000' });
        };

        fill();
        stepUp.request();
        expect(stepUp.hold(refusal(errorKey))).toBe(true);

        stepUp.reset();
        fill();

        expect(stepUp.invalid()).toBe(false);
      }
    );
  });

  it('clears both values and the touched state on reset', () => {
    const { stepUp } = create('password');

    stepUp.passwordModel.set({ currentPassword: 'secret' });
    stepUp.codeModel.set({ code: '123456' });
    stepUp.passwordForm.currentPassword().markAsTouched();
    stepUp.codeForm.code().markAsTouched();

    stepUp.reset();

    expect(stepUp.passwordModel()).toEqual({ currentPassword: '' });
    expect(stepUp.codeModel()).toEqual({ code: '' });
    expect(stepUp.passwordForm.currentPassword().touched()).toBe(false);
    expect(stepUp.codeForm.code().touched()).toBe(false);
  });
});
