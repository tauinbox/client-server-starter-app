import {
  ErrorHandler,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  type EnvironmentProviders
} from '@angular/core';
import { ErrorReporterService } from './error-reporter.service';
import { ErrorReportingHandler } from './error-reporting.handler';

/**
 * Reports the uncaught errors and the unhandled rejections of the window and
 * of Angular. The HTTP calls go through `errorReportingInterceptor`.
 */
export function provideErrorReporting(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: ErrorReportingHandler },
    provideAppInitializer(() => {
      inject(ErrorReporterService).start();
    })
  ]);
}
