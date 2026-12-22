import type {
  ClientErrorReport,
  ErrorStackFrame
} from '../types/error-tracking.types';
import { CLIENT_ERROR_LIMITS } from '../constants/error-tracking.constants';
import { EMAIL_IN_TEXT, maskEmailsInText } from './email';
import { normalizeUserAgent } from './user-agent';

const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const DIGITS = /\d+/g;

/** The frames of the stack that group an error: deeper frames vary by caller. */
export const FINGERPRINT_FRAMES = 5;

/** Replaces the values that differ between two events of one error. */
export function normalizeMessage(message: string): string {
  return message
    .replaceAll(EMAIL_IN_TEXT, '<email>')
    .replaceAll(UUID, '<uuid>')
    .replaceAll(DIGITS, '<n>');
}

const ORIGIN = /^[a-z][a-z\d+.-]*:\/\/[^/]+/i;
const QUERY_OR_HASH = /[?#].*$/;
// The content hash of a build file (`chunk-5xz5dHHN.js`, `chunk--A6UiIhg.js`:
// eight base64url characters) changes in each build.
const BUILD_HASH = /-[\w-]{8}(?=\.m?js$)/;

/** A path or URL with no query and no fragment: either can carry a token. */
export function withoutQuery(text: string): string {
  return text.replace(QUERY_OR_HASH, '');
}

/** The file of a client frame that is the same in each build and on each host. */
export function stableFrameFile(file: string | null): string {
  return withoutQuery(file ?? '')
    .replace(ORIGIN, '')
    .replace(BUILD_HASH, '');
}

function appFrames(frames: readonly ErrorStackFrame[]): ErrorStackFrame[] {
  return frames.filter(({ inApp }) => inApp);
}

/**
 * The fields that make two client errors one issue: the normalised message
 * and the top application frames, as `file#function`.
 */
export function clientErrorGroupBy({
  message,
  frames
}: Pick<ClientErrorReport, 'message' | 'frames'>): string[] {
  return [
    normalizeMessage(message),
    ...appFrames(frames)
      .slice(0, FINGERPRINT_FRAMES)
      .map((frame) => `${stableFrameFile(frame.file)}#${frame.function ?? ''}`)
  ];
}

// The browser drops the query too; a report that a caller built by hand may
// still carry a token there.
function storedText(text: string): string {
  return maskEmailsInText(withoutQuery(text));
}

/** The caller of a client report, as the request that carries it names it. */
export interface ClientReporter {
  /** The user of the verified session, never a field of the report. */
  userId: string | null;
  /** The `User-Agent` header as the request carries it. */
  userAgent: string | undefined;
}

/** The fields of a client report as error tracking stores them. */
export interface StoredClientReport extends Omit<
  ClientErrorReport,
  'type' | 'message' | 'release'
> {
  userAgent: string | null;
}

/**
 * The context of a client report and the browser that sent it, with no query
 * in a path and no email address. Only the known fields of each item are kept.
 */
export function storedClientReport(
  {
    frames,
    breadcrumbs,
    page,
    occurredAt,
    windowWidth,
    windowHeight,
    language,
    online
  }: Omit<ClientErrorReport, 'type' | 'message' | 'release'>,
  { userAgent }: Pick<ClientReporter, 'userAgent'>
): StoredClientReport {
  return {
    frames: frames.map((frame) => ({
      function: frame.function,
      file: frame.file === null ? null : storedText(frame.file),
      line: frame.line,
      column: frame.column,
      inApp: frame.inApp,
      // Set by the source map lookup of the server, never by the browser.
      ...(frame.source ? { source: frame.source } : {})
    })),
    breadcrumbs: breadcrumbs.map(
      ({ kind, at, message, status, requestId }) => ({
        kind,
        at,
        message: storedText(message),
        ...(status === undefined ? {} : { status }),
        ...(requestId === undefined ? {} : { requestId })
      })
    ),
    page: storedText(page),
    occurredAt,
    windowWidth,
    windowHeight,
    language: maskEmailsInText(language),
    online,
    // The mask runs before the cut, which can split an address.
    userAgent: normalizeUserAgent(maskEmailsInText(userAgent ?? ''))
  };
}

/**
 * The top application frame of a client error, as `function (file)`, cut to
 * the text limit, as the server stores a culprit.
 */
export function clientErrorCulprit(
  frames: readonly ErrorStackFrame[]
): string | null {
  const [top] = appFrames(frames);

  return top
    ? `${top.function ?? '<anonymous>'} (${stableFrameFile(top.file)})`.slice(
        0,
        CLIENT_ERROR_LIMITS.text
      )
    : null;
}
