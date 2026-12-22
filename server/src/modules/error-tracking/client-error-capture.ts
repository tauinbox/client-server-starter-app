import { hostname } from 'node:os';
import type { ClientErrorReport } from '@app/shared/types';
import {
  clientErrorCulprit,
  clientErrorGroupBy,
  type ClientReporter,
  storedClientReport
} from '@app/shared/utils/error-grouping';
import type { CapturedError } from './error-tracking.types';

/** The captured error of one browser report. */
export function clientCapturedError(
  report: ClientErrorReport,
  reporter: ClientReporter
): CapturedError {
  const stored = storedClientReport(report, reporter);

  return {
    source: 'client',
    level: 'error',
    type: report.type,
    message: report.message,
    stack: null,
    groupBy: clientErrorGroupBy({
      message: report.message,
      frames: stored.frames
    }),
    culprit: clientErrorCulprit(stored.frames),
    release: report.release,
    requestId: null,
    userId: reporter.userId,
    context: { ...stored, node: hostname() }
  };
}
