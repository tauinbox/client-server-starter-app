/** An Error that a log line at the error level or above carries. */
export interface LoggedError {
  error: Error;
  /** The message of the log line. */
  message: string | null;
  /** The context name of the logger. */
  context: string | null;
}

export type LoggedErrorSink = (logged: LoggedError) => void;

// nestjs-pino keeps one pino instance in the process, so the logger hook
// reaches the sink through the module, not through a service instance.
let sink: LoggedErrorSink | null = null;

/**
 * Sends each Error of an error log line to `next`. The returned function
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

  if (!(err instanceof Error)) return;

  try {
    sink({
      error: err,
      message: typeof message === 'string' ? message : null,
      context: typeof context === 'string' ? context : null
    });
  } catch {
    // A failed capture never fails the log line.
  }
}
