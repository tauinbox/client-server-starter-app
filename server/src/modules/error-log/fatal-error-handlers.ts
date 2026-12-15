import { Logger } from '@nestjs/common';
import type { ErrorCaptureService } from './error-capture.service';

/** The time that the last flush of a failing process may take. */
export const FATAL_FLUSH_TIMEOUT_MS = 5000;

type FatalKind = 'unhandledRejection' | 'uncaughtException';

const logger = new Logger('Process');

/**
 * Logs a fatal error of the process at the fatal level, which the error log
 * hook captures, writes the buffer and exits with code 1, as Node does with
 * no handler.
 */
export function fatalErrorHandler(
  kind: FatalKind,
  capture: Pick<ErrorCaptureService, 'flush'>
): (reason: unknown) => void {
  return (reason) => {
    const error =
      reason instanceof Error
        ? reason
        : new Error(`${kind}: ${String(reason)}`);

    logger.fatal(`${kind}, the process exits`, error);

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FATAL_FLUSH_TIMEOUT_MS);
    });

    void Promise.race([capture.flush(), timeout]).finally(() => {
      clearTimeout(timer);
      process.exit(1);
    });
  };
}

export function installFatalErrorHandlers(
  capture: Pick<ErrorCaptureService, 'flush'>
): void {
  process.on(
    'unhandledRejection',
    fatalErrorHandler('unhandledRejection', capture)
  );
  process.on(
    'uncaughtException',
    fatalErrorHandler('uncaughtException', capture)
  );
}
