import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import {
  CLIENT_ERROR_REPEAT_MS,
  CLIENT_ERROR_REPORT_PATH,
  CLIENT_ERROR_REPORTS_PER_PAGE,
  type DataRegion
} from '@app/shared/constants';
import type { ClientErrorReportRequest } from '@app/shared/types';
import { AuthStore } from '@features/auth/store/auth.store';
import {
  ErrorReporterService,
  KEEPALIVE_BUDGET_BYTES,
  REPORT_FLUSH_DELAY_MS
} from './error-reporter.service';

describe('ErrorReporterService', () => {
  let service: ErrorReporterService;
  let fetchMock: ReturnType<typeof vi.fn>;
  let token: string | null;
  let region: DataRegion;

  function bodies(): ClientErrorReportRequest[] {
    return fetchMock.mock.calls.map(
      ([, init]) =>
        JSON.parse(
          (init as RequestInit).body as string
        ) as ClientErrorReportRequest
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'));
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    token = null;
    region = 'intl';
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AuthStore,
          useValue: { region: () => region, getAccessToken: () => token }
        }
      ]
    });
    service = TestBed.inject(ErrorReporterService);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the errors of one burst in one request, after the delay', () => {
    service.report(new Error('first'));
    service.report(new Error('second'));

    expect(fetchMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(REPORT_FLUSH_DELAY_MS);

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [[url, init]] = fetchMock.mock.calls as [[string, RequestInit]];

    expect(url).toBe(CLIENT_ERROR_REPORT_PATH);
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect(bodies()[0].reports.map(({ message }) => message)).toEqual([
      'first',
      'second'
    ]);
  });

  it('sends the window, the language, the network state and the time of the error', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('ru-RU');
    service.report(new Error('offline'));
    vi.advanceTimersByTime(REPORT_FLUSH_DELAY_MS);

    expect(bodies()[0].reports[0]).toMatchObject({
      occurredAt: '2026-12-16T10:00:00.000Z',
      windowWidth: window.innerWidth,
      windowHeight: window.innerHeight,
      language: 'ru-RU',
      online: false
    });
  });

  it('sends the access token of the session', () => {
    token = 'access-1';
    service.report(new Error('signed in'));
    service.flush();

    const [[, init]] = fetchMock.mock.calls as [[string, RequestInit]];

    expect(init.headers).toMatchObject({ Authorization: 'Bearer access-1' });
  });

  it('sends to the API host of the region of the session', () => {
    region = 'ru';
    service.report(new Error('ru session'));
    service.flush();

    const [[url]] = fetchMock.mock.calls as [[string]];
    const { protocol, host } = window.location;

    expect(url).toBe(`${protocol}//ru-api.${host}${CLIENT_ERROR_REPORT_PATH}`);
  });

  it('reports one error object once, and a repeat of one site once in the window', () => {
    const fromOneSite = (): Error => new Error('again');
    const error = fromOneSite();

    service.report(error);
    service.report(error);
    service.report(fromOneSite());
    service.flush();
    vi.advanceTimersByTime(CLIENT_ERROR_REPEAT_MS);
    service.report(fromOneSite());
    service.flush();

    expect(bodies().map(({ reports }) => reports.length)).toEqual([1, 1]);
  });

  it('reports at most the cap of one page load', () => {
    for (let i = 0; i < CLIENT_ERROR_REPORTS_PER_PAGE + 5; i++) {
      service.report(new Error(`error ${i}`));
    }

    service.flush();

    expect(bodies().flatMap(({ reports }) => reports)).toHaveLength(
      CLIENT_ERROR_REPORTS_PER_PAGE
    );
  });

  it('keeps the keepalive bodies of one burst inside the budget of the browser, and still sends every report', () => {
    for (let i = 0; i < 30; i++) {
      service.addBreadcrumb('navigation', `/${'p'.repeat(498)}${i}`);
    }

    for (let i = 0; i < CLIENT_ERROR_REPORTS_PER_PAGE; i++) {
      service.report(new Error(`${i} ${'m'.repeat(1990)}`));
    }

    service.flush();

    const calls = fetchMock.mock.calls as [string, RequestInit][];
    const keepaliveBytes = calls
      .filter(([, init]) => init.keepalive)
      .reduce(
        (sum, [, init]) =>
          sum + new TextEncoder().encode(init.body as string).length,
        0
      );

    expect(keepaliveBytes).toBeGreaterThan(0);
    expect(keepaliveBytes).toBeLessThanOrEqual(KEEPALIVE_BUDGET_BYTES);
    expect(calls.some(([, init]) => init.keepalive === false)).toBe(true);
    expect(bodies().flatMap(({ reports }) => reports)).toHaveLength(
      CLIENT_ERROR_REPORTS_PER_PAGE
    );
  });

  it('does not report an answer of the server', () => {
    service.report(new HttpErrorResponse({ status: 500 }));
    service.flush();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the last breadcrumbs, with the path only', () => {
    for (let i = 0; i < 35; i++) {
      service.addBreadcrumb('navigation', `/page/${i}?token=secret`);
    }

    service.report(new Error('with steps'));
    service.flush();

    const [{ breadcrumbs }] = bodies()[0].reports;

    expect(breadcrumbs).toHaveLength(30);
    expect(breadcrumbs.at(-1)).toEqual({
      kind: 'navigation',
      at: '2026-12-16T10:00:00.000Z',
      message: '/page/34'
    });
  });

  it('records a click by the role and the test id, never the text', () => {
    TestBed.runInInjectionContext(() => service.start());

    const button = document.createElement('button');

    button.dataset['testid'] = 'save';
    button.textContent = 'Secret label';
    document.body.append(button);
    button.click();
    button.remove();
    service.report(new Error('after click'));
    service.flush();

    expect(bodies()[0].reports[0].breadcrumbs).toEqual([
      expect.objectContaining({
        kind: 'click',
        message: 'button [data-testid=save]'
      })
    ]);
  });

  it('names the type and the autocomplete of a clicked input, never its value', () => {
    TestBed.runInInjectionContext(() => service.start());

    const input = document.createElement('input');

    input.type = 'password';
    input.setAttribute('autocomplete', 'current-password');
    input.value = 'Secret value';
    document.body.append(input);
    input.click();
    input.remove();
    service.report(new Error('after click'));
    service.flush();

    expect(bodies()[0].reports[0].breadcrumbs).toEqual([
      expect.objectContaining({
        kind: 'click',
        message: 'input[type=password][autocomplete=current-password]'
      })
    ]);
  });

  it('drops a failed send without a new report', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    service.report(new Error('lost'));
    service.flush();
    await vi.runAllTimersAsync();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
