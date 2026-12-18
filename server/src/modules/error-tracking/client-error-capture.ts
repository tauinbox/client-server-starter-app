import { hostname } from 'node:os';
import type { ClientErrorReport } from '@app/shared/types';
import {
  clientErrorCulprit,
  clientErrorGroupBy,
  storedClientReport
} from '@app/shared/utils/error-grouping';
import type { CapturedError } from './error-tracking.types';

/**
 * The captured error of one browser report. The user id is the one of the
 * verified session, never a field of the report.
 */
export function clientCapturedError(
  report: ClientErrorReport,
  userId: string | null
): CapturedError {
  const stored = storedClientReport(report);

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
    userId,
    context: { ...stored, node: hostname() }
  };
}
