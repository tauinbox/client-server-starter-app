import { writeSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { maskEmailsInText } from '@app/shared/utils/email';
import type { ErrorCaptureService } from './error-capture.service';

/** The time that the last flush of a failing process may take. */
export const FATAL_FLUSH_TIMEOUT_MS = 5000;

type FatalKind = 'unhandledRejection' | 'uncaughtException';

export interface FatalErrorOptions {
  capture: Pick<ErrorCaptureService, 'drain'>;
  /**
   * Closes the HTTP server and its connections. After a fatal error the state
   * of the process is not known, so no request is served while the buffer is
   * written.
   */
  stopServing: () => void;
}

const logger = new Logger('Process');

/**
 * Logs a fatal error of the process at the fatal level, which the error tracking
 * hook captures, stops serving, writes the buffer and exits with code 1, as
 * Node does with no handler.
 */
export function fatalErrorHandler(
  kind: FatalKind,
  { capture, stopServing }: FatalErrorOptions
): (reason: unknown) => void {
  return (reason) => {
    const error =
      reason instanceof Error
        ? reason
        : new Error(`${kind}: ${String(reason)}`);

    // As Node with no handler: a failed boot exits before pino writes a line,
    // so only a synchronous write keeps the stack.
    writeSync(
      process.stderr.fd,
      `${kind}: ${maskEmailsInText(error.stack ?? error.message)}\n`
    );
    logger.fatal(`${kind}, the process exits`, error);

    try {
      stopServing();
    } catch {
      // The exit below still runs.
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FATAL_FLUSH_TIMEOUT_MS);
    });

    void Promise.race([capture.drain(), timeout]).finally(() => {
      clearTimeout(timer);
      process.exit(1);
    });
  };
}

export function installFatalErrorHandlers(options: FatalErrorOptions): void {
  process.on(
    'unhandledRejection',
    fatalErrorHandler('unhandledRejection', options)
  );
  process.on(
    'uncaughtException',
    fatalErrorHandler('uncaughtException', options)
  );
}
