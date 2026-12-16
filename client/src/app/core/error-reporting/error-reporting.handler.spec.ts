import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ClientErrorReportRequest } from '@app/shared/types';
import { AuthStore } from '@features/auth/store/auth.store';
import { ErrorReporterService } from './error-reporter.service';
import { provideErrorReporting } from './provide-error-reporting';

@Component({
  selector: 'nxs-throwing-probe',
  template: `<button
    data-testid="fail"
    aria-label="fail"
    (click)="fail()"
  ></button>`,
  changeDetection: ChangeDetectionStrategy.OnPush
})
class ThrowingComponent {
  fail(): never {
    throw new TypeError('click failure');
  }
}

describe('provideErrorReporting', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [ThrowingComponent],
      providers: [
        provideRouter([]),
        provideErrorReporting(),
        {
          provide: AuthStore,
          useValue: { region: () => 'intl', getAccessToken: () => null }
        }
      ]
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports an error of a handler once, with the click before it, and keeps the console line', () => {
    const fixture = TestBed.createComponent(ThrowingComponent);
    const button = (fixture.nativeElement as HTMLElement).querySelector(
      'button'
    );

    button?.click();
    TestBed.inject(ErrorReporterService).flush();

    const reports = fetchMock.mock.calls.flatMap(
      ([, init]) =>
        (
          JSON.parse(
            (init as RequestInit).body as string
          ) as ClientErrorReportRequest
        ).reports
    );

    expect(reports).toEqual([
      expect.objectContaining({
        type: 'TypeError',
        message: 'click failure',
        breadcrumbs: [
          expect.objectContaining({ message: 'button [data-testid=fail]' })
        ]
      })
    ]);
    expect(console.error).toHaveBeenCalled();
  });
});
