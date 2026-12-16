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

export const ERROR_ISSUE_STATUSES = [
  'unresolved',
  'resolved',
  'ignored'
] as const;

export type ErrorIssueStatus = (typeof ERROR_ISSUE_STATUSES)[number];
