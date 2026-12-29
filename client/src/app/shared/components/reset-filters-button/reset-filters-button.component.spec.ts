import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LayoutService } from '@core/services/layout.service';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';
import { ResetFiltersButtonComponent } from './reset-filters-button.component';

describe('ResetFiltersButtonComponent', () => {
  function render({ active, handset }: { active: boolean; handset: boolean }): {
    button: HTMLButtonElement | null;
    pressed: ReturnType<typeof vi.fn>;
  } {
    TestBed.configureTestingModule({
      imports: [ResetFiltersButtonComponent, TranslocoTestingModuleWithLangs],
      providers: [
        { provide: LayoutService, useValue: { isHandset: signal(handset) } }
      ]
    });
    const fixture = TestBed.createComponent(ResetFiltersButtonComponent);
    const pressed = vi.fn();

    fixture.componentInstance.pressed.subscribe(pressed);
    fixture.componentRef.setInput('active', active);
    fixture.detectChanges();

    return {
      button: (fixture.nativeElement as HTMLElement).querySelector('button'),
      pressed
    };
  }

  it('is absent while no filter is active', () => {
    expect(render({ active: false, handset: false }).button).toBeNull();
  });

  it.each([
    { handset: false, text: 'filter_alt_off Reset' },
    { handset: true, text: 'filter_alt_off' }
  ])(
    'shows "$text" with its full name and reports a press (handset: $handset)',
    ({ handset, text }) => {
      const { button, pressed } = render({ active: true, handset });

      expect(button?.textContent?.trim()).toBe(text);
      expect(button?.getAttribute('aria-label')).toBe('Reset filters');
      button?.click();
      expect(pressed).toHaveBeenCalledOnce();
    }
  );
});
