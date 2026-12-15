import type { ErrorLevel, ErrorSource } from '@app/shared/constants';

/**
 * `buffer_full`: the buffer held its limit, so the event was not kept.
 * `flush_failed`: the write of a batch failed, so its events were lost.
 */
export const ERROR_DROP_REASONS = ['buffer_full', 'flush_failed'] as const;

export type ErrorDropReason = (typeof ERROR_DROP_REASONS)[number];

/** One error as a source reports it, before the grouping into an issue. */
export interface CapturedError {
  source: ErrorSource;
  level: ErrorLevel;
  /** The class of the error, or the error key of a refusal. */
  type: string;
  message: string;
  stack: string | null;
  /**
   * Set by a source that groups by its own fields (a refusal has no stack),
   * in place of the frames of the stack.
   */
  groupBy?: readonly string[];
  requestId: string | null;
  userId: string | null;
  context: Record<string, unknown>;
}
