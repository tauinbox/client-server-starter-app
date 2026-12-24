import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { provideRouter } from '@angular/router';
import type { CreditBalanceResponse } from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { CreditsCardComponent } from './credits-card.component';

function makeBalance(balanceUnits: number): CreditBalanceResponse {
  return {
    customerId: 'cust-1',
    balanceUnits,
    updatedAt: '2026-06-01T00:00:00.000Z'
  };
}

describe('CreditsCardComponent', () => {
  let fixture: ComponentFixture<CreditsCardComponent>;

  async function setup(
    credits: CreditBalanceResponse | null,
    subscribed = false
  ): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [CreditsCardComponent, TranslocoTestingModuleWithLangs],
      providers: [provideNoopMaterialAnimations(), provideRouter([])]
    }).compileComponents();

    fixture = TestBed.createComponent(CreditsCardComponent);
    fixture.componentRef.setInput('credits', credits);
    fixture.componentRef.setInput('subscribed', subscribed);
    fixture.detectChanges();
  }

  function el(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  it('renders a positive balance as pay as you go on, with locale grouping and a buy action', async () => {
    await setup(makeBalance(1240));

    expect(el().querySelector('.credits-units')?.textContent).toContain(
      '1,240'
    );
    expect(el().querySelector('.credits-hint.active')?.textContent).toContain(
      'Pay as you go is on'
    );
    expect(el().querySelector('.credits-readout.negative')).toBeNull();
    expect(el().querySelector('.buy-credits-btn')?.textContent).toContain(
      'Buy credits'
    );
  });

  it('says that the credits wait while a plan is active', async () => {
    await setup(makeBalance(1240), true);

    expect(el().querySelector('.credits-hint.active')).toBeNull();
    expect(el().querySelector('.credits-hint')?.textContent).toContain(
      'Your credits wait while your plan is active'
    );
  });

  it('renders a never-bought (null) balance as zero with the top-up state', async () => {
    await setup(null);

    expect(el().querySelector('.credits-units')?.textContent?.trim()).toBe('0');
    expect(el().querySelector('.credits-hint')).not.toBeNull();
    expect(el().querySelector('.buy-credits-btn')?.textContent).toContain(
      'Top up'
    );
  });

  it.each([
    { subscribed: true, button: 'mat-mdc-unelevated-button' },
    { subscribed: false, button: 'mat-mdc-outlined-button' }
  ])(
    'shows the top-up as $button when subscribed is $subscribed',
    async ({ subscribed, button }) => {
      await setup(makeBalance(0), subscribed);

      expect(el().querySelector('.buy-credits-btn')?.classList).toContain(
        button
      );
    }
  );

  it('flags an overdrawn balance and explains that usage is paused', async () => {
    await setup(makeBalance(-200));

    expect(el().querySelector('.credits-units')?.textContent).toContain('-200');
    expect(el().querySelector('.credits-readout.negative')).not.toBeNull();
    expect(el().querySelector('.credits-hint.negative')).not.toBeNull();
    expect(el().querySelector('.buy-credits-btn')?.textContent).toContain(
      'Top up'
    );
  });
});
