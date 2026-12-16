import { inject } from '@angular/core';
import type {
  HttpEvent,
  HttpHandlerFn,
  HttpInterceptorFn,
  HttpRequest
} from '@angular/common/http';
import { HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { tap } from 'rxjs';
import { ErrorReporterService } from './error-reporter.service';

/**
 * Records each API call as a breadcrumb with its status and request id, and
 * reports a call that got no answer (status 0). A 5xx is not reported: the
 * server captured it. It runs first, so it sees the answer after the retries
 * of the other interceptors.
 */
export const errorReportingInterceptor: HttpInterceptorFn = (
  request: HttpRequest<unknown>,
  next: HttpHandlerFn
) => {
  const reporter = inject(ErrorReporterService);
  const label = `${request.method} ${request.url}`;

  return next(request).pipe(
    tap({
      next: (event: HttpEvent<unknown>) => {
        if (event instanceof HttpResponse) {
          reporter.addBreadcrumb('http', label, {
            status: event.status,
            ...answerRequestId(event)
          });
        }
      },
      error: (error: unknown) => {
        if (!(error instanceof HttpErrorResponse)) return;

        reporter.addBreadcrumb('http', label, {
          status: error.status,
          ...answerRequestId(error)
        });

        if (error.status === 0) {
          reporter.report(
            Object.assign(new Error(`${label} got no answer`), {
              name: 'NetworkError'
            })
          );
        }
      }
    })
  );
};

function answerRequestId(answer: HttpResponse<unknown> | HttpErrorResponse): {
  requestId?: string;
} {
  const requestId = answer.headers.get('X-Request-Id');

  return requestId === null ? {} : { requestId };
}
