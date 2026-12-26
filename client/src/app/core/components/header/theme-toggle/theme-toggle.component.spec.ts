import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';

import { ThemeToggleComponent } from './theme-toggle.component';

describe('ThemeToggleComponent', () => {
  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [ThemeToggleComponent, TranslocoTestingModuleWithLangs]
    }).compileComponents();
  });

  it('switches the theme and offers the way back', () => {
    const fixture = TestBed.createComponent(ThemeToggleComponent);

    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const button = host.querySelector('button');

    expect(button?.getAttribute('aria-label')).toBe('Switch to dark theme');

    button?.click();
    fixture.detectChanges();

    expect(button?.getAttribute('aria-label')).toBe('Switch to light theme');
  });
});
