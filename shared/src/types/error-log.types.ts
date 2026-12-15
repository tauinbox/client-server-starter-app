import type {
  ErrorIssueStatus,
  ErrorLevel,
  ErrorSource
} from '../constants/error-log.constants';

/** The events of one fingerprint, as the admin list shows them. */
export interface ErrorIssueResponse {
  id: string;
  fingerprint: string;
  source: ErrorSource;
  level: ErrorLevel;
  /** The class of the error, or the error key of a refusal. */
  type: string;
  message: string;
  culprit: string | null;
  status: ErrorIssueStatus;
  eventCount: number;
  /** The time of the first event. */
  createdAt: string;
  lastSeen: string;
  lastRelease: string | null;
  /** The last time that an event reopened a resolved issue. */
  regressedAt: string | null;
}

/** One occurrence of an issue, with the context of its source. */
export interface ErrorEventResponse {
  id: string;
  issueId: string;
  createdAt: string;
  release: string | null;
  requestId: string | null;
  userId: string | null;
  /** The stack and the context; never a body, a cookie or a credential. */
  payload: Record<string, unknown>;
}

export interface UpdateErrorIssueRequest {
  status: ErrorIssueStatus;
}
