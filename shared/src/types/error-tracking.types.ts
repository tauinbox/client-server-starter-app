import type {
  ErrorBreadcrumbKind,
  ErrorIssueStatus,
  ErrorLevel,
  ErrorSource
} from '../constants/error-tracking.constants';

/** One parsed frame of a stack, the first call first. */
export interface ErrorStackFrame {
  function: string | null;
  file: string | null;
  line: number | null;
  column: number | null;
  /** False for a frame of a library, the runtime or the browser. */
  inApp: boolean;
  /** The source lines around the frame, when the build has a source map. */
  source?: { firstLine: number; lines: string[] };
}

/** One step of the user before a client error. */
export interface ErrorBreadcrumb {
  kind: ErrorBreadcrumbKind;
  /** ISO time. */
  at: string;
  /** The path of a navigation, `GET /api/v1/x` of a call, the role of a click. */
  message: string;
  /** The status of an HTTP call; 0 when no answer arrived. */
  status?: number;
  /** The `X-Request-Id` of the answer to an HTTP call. */
  requestId?: string;
}

/**
 * The known fields of `ErrorEventResponse.payload`. The payload is stored
 * JSON, so a reader checks each field before it uses it.
 */
export interface ErrorEventPayload {
  message?: string;
  /** The raw stack text of a server error. */
  stack?: string | null;
  /** The parsed frames of a client error. */
  frames?: ErrorStackFrame[];
  breadcrumbs?: ErrorBreadcrumb[];
}

/** One error that the browser reports. */
export interface ClientErrorReport {
  /** The class of the error: `TypeError`, `UnhandledRejection`, `NetworkError`. */
  type: string;
  message: string;
  /** The frames of the stack, with no `source`. */
  frames: ErrorStackFrame[];
  breadcrumbs: ErrorBreadcrumb[];
  /** The path of the page, with no query. */
  page: string;
  /** The commit of the client build. */
  release: string;
  /** The ISO time of the error, by the clock of the browser. */
  occurredAt: string;
  /** The inner size of the window, in CSS pixels. */
  windowWidth: number;
  windowHeight: number;
  /** The first language of the browser: `ru-RU`. */
  language: string;
  /** False when the browser had no network. */
  online: boolean;
}

/** The body of `POST /api/v1/error-tracking/client`. */
export interface ClientErrorReportRequest {
  reports: ClientErrorReport[];
}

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
  /** The release of the first event; null when it is not known. */
  firstRelease: string | null;
  lastRelease: string | null;
  /** The last time that an event reopened a resolved issue. */
  regressedAt: string | null;
  /** The release of the event that last reopened a resolved issue. */
  regressedRelease: string | null;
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

/** The events beside one event of an issue, in the order of `createdAt`, then `id`. */
export interface ErrorEventNeighborsResponse {
  /** The next older event; null for the oldest one. */
  previousId: string | null;
  /** The next newer event; null for the newest one. */
  nextId: string | null;
}

/** The events of one value; null counts the events with no known value. */
export interface ErrorIssueShare {
  value: string | null;
  count: number;
}

/** The newest `ERROR_ISSUE_DISTRIBUTION_EVENTS` stored events of an issue, counted. */
export interface ErrorIssueDistribution {
  /** The events that the counts cover. */
  eventCount: number;
  /** The distinct signed-in users of these events. */
  userCount: number;
  /** The `ERROR_ISSUE_TOP_VALUES` most frequent releases, the first one leads. */
  releases: ErrorIssueShare[];
  /** The most frequent browser families, with no version. */
  browsers: ErrorIssueShare[];
}

/** The `details` of an `ERROR_ISSUE_STATUS_UPDATE` audit row. */
export interface ErrorIssueStatusDetails {
  status: ErrorIssueStatus;
  previousStatus: ErrorIssueStatus;
  /** The last release of the issue then, or the release of the event of a regression. */
  release: string | null;
  /** True when a new event reopened the resolved issue, with no actor. */
  regression: boolean;
}

/** One status change of an issue. */
export interface ErrorIssueStatusChange {
  at: string;
  status: ErrorIssueStatus;
  regression: boolean;
  /** The account that made the change; null for a regression. */
  actorEmail: string | null;
  release: string | null;
}

/** The distribution of the events of an issue, and its status history. */
export interface ErrorIssueSummaryResponse {
  distribution: ErrorIssueDistribution;
  /** The newest `ERROR_ISSUE_HISTORY_LIMIT` changes that the audit log keeps. */
  history: ErrorIssueStatusChange[];
}

export interface UpdateErrorIssueRequest {
  status: ErrorIssueStatus;
}
