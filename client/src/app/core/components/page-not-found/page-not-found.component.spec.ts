import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';

import { PageNotFoundComponent } from './page-not-found.component';

describe('PageNotFoundComponent', () => {
  it('names the error and leads to the home page', async () => {
    await TestBed.configureTestingModule({
      imports: [PageNotFoundComponent, TranslocoTestingModuleWithLangs],
      providers: [provideRouter([])]
    }).compileComponents();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    const fixture = TestBed.createComponent(PageNotFoundComponent);

    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('h1')?.textContent).toBe('404');

    host.querySelector('button')?.click();

    expect(String(navigate.mock.lastCall?.[0])).toBe('/');
  });
});
