/** The logger context of the line of each request. */
export const HTTP_LOG_CONTEXT = 'HTTP';
/** The logger context of the global exception filter. */
export const EXCEPTION_FILTER_LOG_CONTEXT = 'GlobalExceptionFilter';

/** A log line at the error level or above, with the Error that it carries. */
export type LoggedError =
  | {
      error: Error;
      /** The message of the log line. */
      message: string | null;
      /** The context name of the logger. */
      context: string | null;
    }
  | {
      /** A line with no Error reports a state, not a thrown failure. */
      error: null;
      message: string;
      context: string | null;
    };

export type LoggedErrorSink = (logged: LoggedError) => void;

// nestjs-pino keeps one pino instance in the process, so the logger hook
// reaches the sink through the module, not through a service instance.
let sink: LoggedErrorSink | null = null;

/**
 * Sends each error log line to `next`. The returned function
 * removes `next`, unless another sink replaced it.
 */
export function setLoggedErrorSink(next: LoggedErrorSink): () => void {
  sink = next;

  return () => {
    if (sink === next) sink = null;
  };
}

/** Reads the arguments of a pino call after `moveErrorArgToErrKey`. */
export function reportLoggedError(args: readonly unknown[]): void {
  const [bindings, message] = args;

  if (sink === null || typeof bindings !== 'object' || bindings === null) {
    return;
  }

  const { err, context } = bindings as { err?: unknown; context?: unknown };
  const text = typeof message === 'string' ? message : null;
  const name = typeof context === 'string' ? context : null;

  try {
    if (err instanceof Error) {
      sink({ error: err, message: text, context: name });
    } else if (text !== null) {
      sink({ error: null, message: text, context: name });
    }
  } catch {
    // A failed capture never fails the log line.
  }
}
