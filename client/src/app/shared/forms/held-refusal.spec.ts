import { HttpErrorResponse } from '@angular/common/http';
import { Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { form, validate } from '@angular/forms/signals';
import { ErrorKeys } from '@app/shared/constants';
import { HeldRefusal } from './held-refusal';

describe('HeldRefusal', () => {
  const SENT = { name: 'Jane', password: 'Jane-Kettle-19' };
  const REFUSED = new HttpErrorResponse({
    status: 400,
    error: { errorKey: ErrorKeys.AUTH.PASSWORD_TOO_COMMON }
  });

  function setup() {
    const model = signal(SENT);
    const refusal = new HeldRefusal(
      model,
      [ErrorKeys.AUTH.PASSWORD_TOO_COMMON],
      ['password', 'name']
    );
    const probeForm = form(
      model,
      (path) => validate(path.password, () => refusal.error()),
      { injector: TestBed.inject(Injector) }
    );

    return { model, refusal, probeForm };
  }

  it('leaves a refusal of values that changed while the request ran to the caller', () => {
    const { model, refusal, probeForm } = setup();

    model.set({ ...SENT, name: 'Ann' });

    expect(refusal.hold(REFUSED, probeForm.password, SENT)).toBe(false);
    expect(probeForm.password().errors()).toEqual([]);
  });

  it('holds the refusal on the field until one of the values changes', () => {
    const { model, refusal, probeForm } = setup();

    expect(refusal.hold(REFUSED, probeForm.password, SENT)).toBe(true);
    expect(probeForm.password().errors()).toMatchObject([
      { message: ErrorKeys.AUTH.PASSWORD_TOO_COMMON }
    ]);

    model.set({ ...SENT, name: 'Ann' });

    expect(probeForm.password().errors()).toEqual([]);
  });
});
