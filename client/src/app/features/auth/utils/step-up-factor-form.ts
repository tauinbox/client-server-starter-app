import { computed, signal } from '@angular/core';
import type { Signal, WritableSignal } from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { form, required, submit, validate } from '@angular/forms/signals';
import type { FieldTree } from '@angular/forms/signals';
import { ErrorKeys } from '@app/shared/constants';
import type { UserResponse } from '@app/shared/types';
import { HeldRefusal } from '@shared/forms/held-refusal';
import type { StepUpFactorsRequest } from '../models/auth.types';

/**
 * The factor an account proves itself with before a sensitive change. `none`
 * is an account with neither a password nor an authenticator: only a provider
 * round trip can prove it, and no form field does.
 */
export type StepUpFactor = 'password' | 'code' | 'none';

export function stepUpFactorOf(
  user: Pick<UserResponse, 'hasPassword' | 'mfaEnabled'> | null | undefined
): StepUpFactor {
  if (user?.hasPassword !== false) return 'password';

  return user.mfaEnabled ? 'code' : 'none';
}

export type StepUpFactorMessages = {
  passwordRequired: string;
  codeRequired: string;
};

export type StepUpFactorForm = {
  passwordModel: WritableSignal<{ currentPassword: string }>;
  passwordForm: FieldTree<{ currentPassword: string }>;
  codeModel: WritableSignal<{ code: string }>;
  codeForm: FieldTree<{ code: string }>;
  /** True while the field of the current factor has no value, and always for `none`. */
  invalid: Signal<boolean>;
  /** True while a submission of the field of the current factor runs. */
  submitting: Signal<boolean>;
  /**
   * Submits the field of the current factor with `action`. A second call while
   * one runs, or a call for `none`, runs nothing and resolves to false.
   */
  submit(action: () => Promise<undefined>): Promise<boolean>;
  /** Exactly one of the two fields, because the server DTO rejects unknown ones. */
  request(): StepUpFactorsRequest;
  /**
   * Shows a refusal of the factor that `request()` sent on its field, until
   * the user changes the value. False for any other error, and for a value that
   * changed while the request ran: the caller then reports the error itself.
   */
  hold(err: HttpErrorResponse): boolean;
  /** Clears both values and the touched state, so a reopened prompt shows no stale error. */
  reset(): void;
};

/** Must run in an injection context, as `form()` does. */
export function createStepUpFactorForm(
  factor: Signal<StepUpFactor>,
  messages: StepUpFactorMessages
): StepUpFactorForm {
  const passwordModel = signal({ currentPassword: '' });
  const refusedPassword = new HeldRefusal<{ currentPassword: string }>(
    [ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD],
    ['currentPassword']
  );
  const passwordForm = form(passwordModel, (path) => {
    required(path.currentPassword, { message: messages.passwordRequired });
    validate(path.currentPassword, () =>
      refusedPassword.error(passwordModel())
    );
  });

  const codeModel = signal({ code: '' });
  const refusedCode = new HeldRefusal<{ code: string }>(
    [ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE],
    ['code']
  );
  const codeForm = form(codeModel, (path) => {
    required(path.code, { message: messages.codeRequired });
    validate(path.code, () => refusedCode.error(codeModel()));
  });

  let sent = { ...passwordModel(), ...codeModel() };

  const holdPassword = (err: HttpErrorResponse): boolean => {
    const field = passwordForm.currentPassword;

    if (
      sent.currentPassword !== passwordModel().currentPassword ||
      !refusedPassword.hold(err, field, sent)
    )
      return false;

    // A host that submits its own form does not touch this field.
    field().markAsTouched();

    return true;
  };

  const holdCode = (err: HttpErrorResponse): boolean => {
    const field = codeForm.code;

    if (sent.code !== codeModel().code || !refusedCode.hold(err, field, sent))
      return false;

    field().markAsTouched();

    return true;
  };

  const fieldOfFactor = (): FieldTree<unknown> | null => {
    switch (factor()) {
      case 'password':
        return passwordForm;
      case 'code':
        return codeForm;
      default:
        return null;
    }
  };

  const invalid = computed(() => fieldOfFactor()?.().invalid() ?? true);
  const submitting = computed(() => fieldOfFactor()?.().submitting() ?? false);

  return {
    passwordModel,
    passwordForm,
    codeModel,
    codeForm,
    invalid,
    submitting,
    submit: (action) => {
      const field = fieldOfFactor();

      return field ? submit(field, action) : Promise.resolve(false);
    },
    request: () => {
      sent = { ...passwordModel(), ...codeModel() };

      return factor() === 'code'
        ? { code: sent.code.trim() }
        : { currentPassword: sent.currentPassword };
    },
    hold: (err) => {
      switch (factor()) {
        case 'password':
          return holdPassword(err);
        case 'code':
          return holdCode(err);
        default:
          return false;
      }
    },
    reset: () => {
      passwordForm().reset({ currentPassword: '' });
      codeForm().reset({ code: '' });
    }
  };
}
