import { ErrorHandler, inject, Injectable, Injector } from '@angular/core';
import { ErrorReporterService } from './error-reporter.service';

/**
 * Writes the error to the console, as the default handler does, and reports
 * it. The reporter is read at the first error, so the handler does not build
 * the router and the auth store while the app starts.
 */
@Injectable()
export class ErrorReportingHandler extends ErrorHandler {
  readonly #injector = inject(Injector);

  override handleError(error: unknown): void {
    super.handleError(error);

    try {
      this.#injector.get(ErrorReporterService).report(error);
    } catch {
      // A failed report must not hide the error that the console shows.
    }
  }
}
