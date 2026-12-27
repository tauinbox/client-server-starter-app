import { HttpErrorResponse } from '@angular/common/http';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { of, Subject, throwError } from 'rxjs';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import type {
  PlanResponse,
  ProrationPreviewResponse,
  SubscriptionResponse
} from '@app/shared/types';
import { ErrorKeys } from '@app/shared/constants';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { BillingService } from '../../services/billing.service';
import type { ChangePlanDialogData } from './change-plan-dialog.component';
import { ChangePlanDialogComponent } from './change-plan-dialog.component';

function makePlan(overrides: Partial<PlanResponse>): PlanResponse {
  return {
    id: `plan-${overrides.key}`,
    key: 'pro',
    name: 'Pro',
    description: null,
    billingMode: 'fixed',
    interval: 'month',
    entitlements: [],
    limits: null,
    trialDays: 0,
    active: true,
    prices: {
      yookassa: { currency: 'RUB', amountMinor: 99000 },
      paddle: { currency: 'USD', amountMinor: 1200 }
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

const plans: PlanResponse[] = [
  makePlan({ key: 'free', name: 'Free' }),
  makePlan({ key: 'pro', name: 'Pro' }),
  makePlan({ key: 'business', name: 'Business' }),
  makePlan({
    key: 'usage',
    name: 'Pay as you go',
    billingMode: 'usage',
    prices: {
      yookassa: { currency: 'RUB', amountMinor: 0 },
      paddle: { currency: 'USD', amountMinor: 0 }
    }
  })
];

const subscription: SubscriptionResponse = {
  id: 'sub-1',
  customerId: 'cust-1',
  planKey: 'pro',
  provider: 'yookassa',
  billingMode: 'fixed',
  status: 'active',
  lifecycleOwner: 'self',
  currentPeriodStart: '2026-06-01T00:00:00.000Z',
  currentPeriodEnd: '2026-07-01T00:00:00.000Z',
  cancelAtPeriodEnd: false,
  trialEnd: null,
  paymentMethodId: 'pm-1',
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z'
};

const splitPreview: ProrationPreviewResponse = {
  provider: 'yookassa',
  fromPlanKey: 'pro',
  toPlanKey: 'business',
  currency: 'RUB',
  creditMinor: 43000,
  chargeMinor: 129000,
  dueNowMinor: 86000
};

describe('ChangePlanDialogComponent', () => {
  let fixture: ComponentFixture<ChangePlanDialogComponent>;
  let dialogRefMock: { close: ReturnType<typeof vi.fn> };
  let billingMock: { previewChange: ReturnType<typeof vi.fn> };

  function createComponent(data?: Partial<ChangePlanDialogData>): void {
    dialogRefMock = { close: vi.fn() };

    TestBed.configureTestingModule({
      imports: [ChangePlanDialogComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: MatDialogRef, useValue: dialogRefMock },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            plans,
            subscription,
            currentPlan: plans[1],
            ...data
          } satisfies ChangePlanDialogData
        },
        { provide: BillingService, useValue: billingMock }
      ]
    });

    fixture = TestBed.createComponent(ChangePlanDialogComponent);
    fixture.detectChanges();
  }

  function nativeEl(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function optionButtons(): HTMLInputElement[] {
    return Array.from(
      nativeEl().querySelectorAll<HTMLInputElement>(
        '.plan-option input[type="radio"]'
      )
    );
  }

  async function pickOption(index: number): Promise<void> {
    optionButtons()[index].click();
    await fixture.whenStable();
  }

  function optionNames(): (string | undefined)[] {
    return Array.from(
      nativeEl().querySelectorAll('.plan-option .option-name'),
      (name) => name.textContent?.trim()
    );
  }

  function retryButton(): HTMLButtonElement | null {
    return nativeEl().querySelector<HTMLButtonElement>('.proration-retry');
  }

  function confirmButton(): HTMLButtonElement {
    const buttons = Array.from(
      nativeEl().querySelectorAll<HTMLButtonElement>(
        'mat-dialog-actions button'
      )
    );

    return buttons.at(-1)!;
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    billingMock = { previewChange: vi.fn().mockReturnValue(of(splitPreview)) };
  });

  it('lists targets excluding the current plan, Free and pay as you go', () => {
    createComponent();

    expect(optionNames()).toEqual(['Business']);
    expect(billingMock.previewChange).not.toHaveBeenCalled();
    expect(confirmButton().disabled).toBe(true);
  });

  it('renders the split proration ledger after selecting a target', async () => {
    createComponent();

    await pickOption(0);

    expect(billingMock.previewChange).toHaveBeenCalledWith('business');
    const ledger = fixture.nativeElement.querySelector('.ledger');
    const credit = ledger.querySelector('.credit').textContent;
    const charge = ledger.querySelector('.charge').textContent;
    const dueNow = ledger.querySelector('.due-now dd').textContent;

    expect(credit).toContain('−');
    expect(credit).toContain('430');
    expect(charge).toContain('+');
    expect(charge).toContain('1,290');
    expect(dueNow).toContain('860');
    expect(confirmButton().disabled).toBe(false);
  });

  it('renders only the net amount for a delegated-provider preview', async () => {
    billingMock.previewChange.mockReturnValue(
      of({
        ...splitPreview,
        provider: 'paddle',
        currency: 'USD',
        creditMinor: null,
        chargeMinor: null,
        dueNowMinor: 1700
      } satisfies ProrationPreviewResponse)
    );
    createComponent();

    await pickOption(0);

    const ledger = fixture.nativeElement.querySelector('.ledger');

    expect(ledger.querySelector('.credit')).toBeNull();
    expect(ledger.querySelector('.charge')).toBeNull();
    expect(ledger.querySelector('.due-now dd').textContent).toContain('17');
    expect(
      fixture.nativeElement.querySelector('.proration-note')
    ).not.toBeNull();
  });

  it('presents a negative net as a refund of the absolute amount', async () => {
    billingMock.previewChange.mockReturnValue(
      of({
        ...splitPreview,
        toPlanKey: 'business',
        creditMinor: 43000,
        chargeMinor: 0,
        dueNowMinor: -43000
      } satisfies ProrationPreviewResponse)
    );
    createComponent();

    await pickOption(0);

    const dueNow = fixture.nativeElement.querySelector('.due-now dd');

    expect(dueNow.textContent).not.toContain('−');
    expect(dueNow.textContent).toContain('430');
  });

  it('never offers pay as you go, which starts with a credit pack', () => {
    createComponent();

    expect(nativeEl().querySelector('mat-button-toggle-group')).toBeNull();
    expect(optionNames()).not.toContain('Pay as you go');
  });

  it('disables confirm and shows an error when the preview fails', async () => {
    billingMock.previewChange.mockReturnValue(
      throwError(() => new Error('500'))
    );
    createComponent();

    await pickOption(0);

    expect(
      fixture.nativeElement.querySelector('.proration-error').textContent
    ).toContain('Could not calculate the proration');
    expect(confirmButton().disabled).toBe(true);
  });

  it('asks for the preview again when the failed preview is retried', async () => {
    billingMock.previewChange
      .mockReturnValueOnce(throwError(() => new Error('500')))
      .mockReturnValue(of(splitPreview));
    createComponent();

    await pickOption(0);
    retryButton()!.click();
    await fixture.whenStable();

    expect(billingMock.previewChange).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.querySelector('.proration-error')).toBeNull();
    expect(fixture.nativeElement.querySelector('.ledger')).not.toBeNull();
    expect(confirmButton().disabled).toBe(false);
  });

  it('drops the preview of a plan that is no longer selected', async () => {
    const business = new Subject<ProrationPreviewResponse>();
    const team = new Subject<ProrationPreviewResponse>();

    billingMock.previewChange.mockImplementation((planKey: string) =>
      planKey === 'team' ? team : business
    );
    createComponent({
      plans: [...plans, makePlan({ key: 'team', name: 'Team' })]
    });

    // A held request keeps the fixture unstable, so `whenStable()` never ends.
    optionButtons()[0].click();
    fixture.detectChanges();
    optionButtons()[1].click();
    fixture.detectChanges();

    expect(team.observed).toBe(true);
    expect(business.observed).toBe(false);

    business.next(splitPreview);
    fixture.detectChanges();

    expect(nativeEl().querySelector('.ledger')).toBeNull();
    expect(nativeEl().querySelector('.proration-loading')).not.toBeNull();
    expect(confirmButton().disabled).toBe(true);

    team.next({ ...splitPreview, toPlanKey: 'team', dueNowMinor: 51000 });
    await fixture.whenStable();

    expect(nativeEl().querySelector('.due-now dd')?.textContent).toContain(
      '510'
    );
    expect(confirmButton().disabled).toBe(false);
  });

  it('does not ask again when the plan on screen is picked again', async () => {
    createComponent();

    await pickOption(0);
    await pickOption(0);

    expect(billingMock.previewChange).toHaveBeenCalledTimes(1);
  });

  it('shows the reason of a refused preview in place of the generic text', async () => {
    billingMock.previewChange.mockReturnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: {
              message: 'Cancellation is scheduled',
              errorKey: ErrorKeys.BILLING.CANCELLATION_SCHEDULED,
              statusCode: 409
            }
          })
      )
    );
    createComponent();

    await pickOption(0);

    expect(
      fixture.nativeElement.querySelector('.proration-error').textContent.trim()
    ).toBe(
      'A cancellation is scheduled for this subscription, so its plan can no longer be changed'
    );
    expect(confirmButton().disabled).toBe(true);
  });

  it('shows the trial note for a trialing subscription', async () => {
    createComponent({
      subscription: { ...subscription, status: 'trialing' }
    });

    await pickOption(0);

    expect(
      fixture.nativeElement.querySelector('.proration-note')
    ).not.toBeNull();
  });

  it('dates the charge row of a trial at the trial end, not the period end', async () => {
    billingMock.previewChange.mockReturnValue(
      of({ ...splitPreview, creditMinor: 0, chargeMinor: 0, dueNowMinor: 0 })
    );
    createComponent({
      subscription: {
        ...subscription,
        status: 'trialing',
        trialEnd: '2026-06-15T00:00:00.000Z'
      }
    });

    await pickOption(0);

    const [, chargeRow] =
      fixture.nativeElement.querySelectorAll('.ledger-row dt');

    expect(chargeRow.textContent).toContain('Jun 15, 2026');
    expect(chargeRow.textContent).not.toContain('Jul 1, 2026');
  });

  it('confirm closes the dialog with the selected plan key', async () => {
    createComponent();

    await pickOption(0);
    confirmButton().click();

    expect(dialogRefMock.close).toHaveBeenCalledWith({ planKey: 'business' });
  });
});
