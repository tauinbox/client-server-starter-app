/** The part of the application that reported an error. */
export const ERROR_SOURCES = [
  'client',
  'server_http',
  'server_background'
] as const;

export type ErrorSource = (typeof ERROR_SOURCES)[number];

/** `warning`: a 4xx refusal, with no stack. */
export const ERROR_LEVELS = ['error', 'warning'] as const;

export type ErrorLevel = (typeof ERROR_LEVELS)[number];

/** What a breadcrumb of a client event records. */
export const ERROR_BREADCRUMB_KINDS = ['navigation', 'http', 'click'] as const;

export type ErrorBreadcrumbKind = (typeof ERROR_BREADCRUMB_KINDS)[number];

/** The route that takes the error reports of the browser. */
export const CLIENT_ERROR_REPORT_PATH = '/api/v1/error-tracking/client';

/** The caps of `POST /api/v1/error-tracking/client`, checked on both sides. */
export const CLIENT_ERROR_LIMITS = {
  /** The reports of one request. */
  reports: 20,
  frames: 50,
  breadcrumbs: 30,
  type: 200,
  message: 2000,
  /** A file, a function, a page path, a breadcrumb message. */
  text: 500,
  /** The length of the release columns of the server. */
  release: 64,
  requestId: 100,
  /** The line or the column of a frame. */
  position: 10_000_000,
  /** The status of an HTTP breadcrumb. */
  status: 599,
  /** The width or the height of the window. */
  windowSize: 100_000,
  /** A BCP 47 language tag. */
  language: 35,
  /** The JSON body of one request, in bytes. */
  bodyBytes: 32 * 1024
} as const;

/** The reports that one page load sends; later errors stay in the console. */
export const CLIENT_ERROR_REPORTS_PER_PAGE = 20;

/** A repeat of one error inside this time is not reported again. */
export const CLIENT_ERROR_REPEAT_MS = 60_000;

export const ERROR_ISSUE_STATUSES = [
  'unresolved',
  'resolved',
  'ignored'
] as const;

export type ErrorIssueStatus = (typeof ERROR_ISSUE_STATUSES)[number];

/** The newest events that the distribution of an issue counts. */
export const ERROR_ISSUE_DISTRIBUTION_EVENTS = 200;

/** The releases or the browsers that the distribution of an issue names. */
export const ERROR_ISSUE_TOP_VALUES = 5;

/** The newest status changes in the summary of an issue. */
export const ERROR_ISSUE_HISTORY_LIMIT = 20;
