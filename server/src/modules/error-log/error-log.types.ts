import type { ErrorLevel, ErrorSource } from '@app/shared/constants';

/**
 * `buffer_full`: the buffer held its limit, so the event was not kept.
 * `flush_failed`: the write of a batch failed, so its events were lost.
 * `sampled`: a client report that the sampling of a full buffer left out.
 * `map_budget`: a client report that needs a source map past the parse limits
 * of the node, so its frames cannot be mapped now.
 */
export const ERROR_DROP_REASONS = [
  'buffer_full',
  'flush_failed',
  'sampled',
  'map_budget'
] as const;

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
  /** Set by a source with no stack text (the browser sends parsed frames). */
  culprit?: string | null;
  /** The build that reported it, when it is not the build of this server. */
  release?: string;
  requestId: string | null;
  userId: string | null;
  context: Record<string, unknown>;
}
