import { TestBed } from '@angular/core/testing';
import {
  HttpClient,
  HttpHeaders,
  provideHttpClient,
  withInterceptors
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { ErrorReporterService } from './error-reporter.service';
import { errorReportingInterceptor } from './error-reporting.interceptor';

describe('errorReportingInterceptor', () => {
  let http: HttpClient;
  let httpMock: HttpTestingController;
  let reporter: {
    addBreadcrumb: ReturnType<typeof vi.fn>;
    report: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    reporter = { addBreadcrumb: vi.fn(), report: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([errorReportingInterceptor])),
        provideHttpClientTesting(),
        { provide: ErrorReporterService, useValue: reporter }
      ]
    });
    http = TestBed.inject(HttpClient);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('records an answer with its status and request id', () => {
    http.get('/api/v1/users/cursor').subscribe();
    httpMock
      .expectOne('/api/v1/users/cursor')
      .flush({}, { headers: new HttpHeaders({ 'X-Request-Id': 'req-1' }) });

    expect(reporter.addBreadcrumb).toHaveBeenCalledWith(
      'http',
      'GET /api/v1/users/cursor',
      { status: 200, requestId: 'req-1' }
    );
    expect(reporter.report).not.toHaveBeenCalled();
  });

  it('records a 5xx and does not report it', () => {
    http.post('/api/v1/x', {}).subscribe({ error: () => undefined });
    httpMock
      .expectOne('/api/v1/x')
      .flush({}, { status: 503, statusText: 'Service Unavailable' });

    expect(reporter.addBreadcrumb).toHaveBeenCalledWith(
      'http',
      'POST /api/v1/x',
      { status: 503 }
    );
    expect(reporter.report).not.toHaveBeenCalled();
  });

  it('reports a call that got no answer as a network error', () => {
    http.get('/api/v1/y').subscribe({ error: () => undefined });
    httpMock.expectOne('/api/v1/y').error(new ProgressEvent('error'));

    const [[error]] = reporter.report.mock.calls as [[Error]];

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'NetworkError',
      message: 'GET /api/v1/y got no answer'
    });
  });
});
