import { ERROR_BREADCRUMB_KINDS } from '@app/shared/constants';
import type {
  ErrorBreadcrumb,
  ErrorEventPayload,
  ErrorIssueResponse,
  ErrorStackFrame
} from '@app/shared/types';
import { normalizeUserAgent } from '@app/shared/utils/user-agent';
import { describeUserAgent } from '@shared/utils/user-agent.utils';
import { auditLogLink } from './audit-log-link';

/** A frame of the application, or a run of library frames shown folded. */
export type ErrorFrameGroup =
  | { kind: 'app'; frame: ErrorStackFrame }
  | { kind: 'library'; frames: ErrorStackFrame[] };

const DAY_MS = 24 * 3600 * 1000;

/** `a91f...3c0d`: the ends of a long id, for a line that has no room for it. */
export function shortId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 4)}...${id.slice(-4)}`;
}

/**
 * The tags of an issue in the list: an open issue that an event reopened,
 * and an issue whose first event is less than a day old.
 */
export function issueTags(
  {
    status,
    regressedAt,
    createdAt
  }: Pick<ErrorIssueResponse, 'status' | 'regressedAt' | 'createdAt'>,
  now: number
): { regressed: boolean; isNew: boolean } {
  return {
    regressed: status === 'unresolved' && regressedAt !== null,
    isNew: now - new Date(createdAt).getTime() < DAY_MS
  };
}

/** One field of the Context tab; `link` opens the page that explains the value. */
export type ErrorContextField = {
  name: string;
  value: string;
  link?: ReturnType<typeof auditLogLink>;
};

/** One group of the Context tab; each value is text. */
export type ErrorContextGroup = {
  key: 'page' | 'browser' | 'request' | 'headers' | 'server' | 'other';
  fields: ErrorContextField[];
};

// The payload keys that a tab other than Context shows.
const SHOWN_ELSEWHERE = new Set(['message', 'stack', 'frames', 'breadcrumbs']);

const GROUP_FIELDS = {
  page: ['page'],
  window: ['windowWidth', 'windowHeight'],
  browser: ['language', 'online', 'occurredAt', 'userAgent'],
  request: ['method', 'route', 'url', 'status', 'errorKey'],
  server: ['node', 'logger', 'logMessage']
} as const;

// `index 0` is the V8 location of a `Promise.all` or `Promise.any` element.
const LIBRARY_FILE =
  /(^|[/\\])node_modules[/\\]|^node:|^native$|^<anonymous>$|^index \d+$/;
// `at fn (file:1:2)`, `at file:1:2`, `at async fn (file:1:2)`.
const V8_FRAME = /^\s*at (.+)$/;
// `fn@file:1:2` (Firefox, Safari).
const GECKO_FRAME = /^(.*)@(.+)$/;
const LOCATION = /^(.*):(\d+):(\d+)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function frameAt(fn: string | null, location: string): ErrorStackFrame {
  const match = LOCATION.exec(location);
  const file = match ? match[1] : location;

  return {
    function: fn === null || fn === '' ? null : fn,
    file: file === '' ? null : file,
    line: match ? Number(match[2]) : null,
    column: match ? Number(match[3]) : null,
    inApp: file !== '' && !LIBRARY_FILE.test(file)
  };
}

function parseLine(line: string): ErrorStackFrame | null {
  const v8 = V8_FRAME.exec(line);

  if (v8) {
    const [, body] = v8;
    const open = body.lastIndexOf(' (');

    return body.endsWith(')') && open > 0
      ? frameAt(body.slice(0, open), body.slice(open + 2, -1))
      : frameAt(null, body);
  }

  const gecko = GECKO_FRAME.exec(line.trim());

  return gecko && LOCATION.test(gecko[2]) ? frameAt(gecko[1], gecko[2]) : null;
}

/** The frames of a stack text, the first call first; the message lines are skipped. */
export function parseStack(stack: string): ErrorStackFrame[] {
  return stack
    .split('\n')
    .map(parseLine)
    .filter((frame) => frame !== null);
}

function isFrame(value: unknown): value is ErrorStackFrame {
  return (
    isRecord(value) &&
    typeof value['inApp'] === 'boolean' &&
    ['function', 'file'].every(
      (key) => value[key] === null || typeof value[key] === 'string'
    ) &&
    ['line', 'column'].every(
      (key) => value[key] === null || typeof value[key] === 'number'
    )
  );
}

function isBreadcrumb(value: unknown): value is ErrorBreadcrumb {
  return (
    isRecord(value) &&
    ERROR_BREADCRUMB_KINDS.some((kind) => kind === value['kind']) &&
    typeof value['at'] === 'string' &&
    typeof value['message'] === 'string'
  );
}

/**
 * The known fields of a stored payload. A field of a wrong shape is left out,
 * so one malformed event cannot break the page.
 */
export function readEventPayload(
  payload: Record<string, unknown>
): Required<ErrorEventPayload> {
  const { message, stack, frames, breadcrumbs } = payload;
  const stackText = typeof stack === 'string' && stack !== '' ? stack : null;

  return {
    message: typeof message === 'string' ? message : '',
    stack: stackText,
    frames:
      Array.isArray(frames) && frames.every(isFrame)
        ? frames
        : stackText === null
          ? []
          : parseStack(stackText),
    breadcrumbs: Array.isArray(breadcrumbs)
      ? breadcrumbs.filter(isBreadcrumb)
      : []
  };
}

/** Folds each run of library frames into one group; application frames stay open. */
export function foldFrames(
  frames: readonly ErrorStackFrame[]
): ErrorFrameGroup[] {
  const groups: ErrorFrameGroup[] = [];

  for (const frame of frames) {
    const last = groups.at(-1);

    if (frame.inApp) {
      groups.push({ kind: 'app', frame });
    } else if (last?.kind === 'library') {
      last.frames.push(frame);
    } else {
      groups.push({ kind: 'library', frames: [frame] });
    }
  }

  return groups;
}

const PACKAGE = /node_modules[/\\]((?:@[^/\\]+[/\\])?[^/\\]+)/;

/** The packages of library frames in first-seen order: `@angular/core`, `rxjs`, `node`. */
export function libraryNames(frames: readonly ErrorStackFrame[]): string[] {
  const names = frames.flatMap(({ file }) => {
    if (file === null) return [];

    const match = PACKAGE.exec(file);

    if (match) return [match[1].replaceAll('\\', '/')];

    return file.startsWith('node:') ? ['node'] : [];
  });

  return [...new Set(names)];
}

/** `file:line:column`, or the file alone when the line is unknown. */
export function frameLocation({ file, line, column }: ErrorStackFrame): string {
  if (file === null) return '';

  if (line === null) return file;

  return column === null ? `${file}:${line}` : `${file}:${line}:${column}`;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** The last HTTP call before a client error, as fields of the page group. */
function lastCallFields(payload: Record<string, unknown>): ErrorContextField[] {
  const call = readEventPayload(payload).breadcrumbs.findLast(
    ({ kind }) => kind === 'http'
  );

  if (!call) return [];

  const { message, status, requestId } = call;

  return [
    {
      name: 'lastCall',
      value: status === undefined ? message : `${message} · ${status}`
    },
    ...(requestId
      ? [{ name: 'requestId', value: requestId, link: auditLogLink(requestId) }]
      : [])
  ];
}

/** The browser with its major version and the system, or null for an unknown browser. */
function deviceLabel(userAgent: string): string | null {
  const { browser, browserVersion, os } = describeUserAgent(userAgent);

  if (browser === null) return null;

  const name = [browser, browserVersion].filter(Boolean).join(' ');

  return [name, os].filter(Boolean).join(' · ');
}

/**
 * The browser of an event: of the report of a client error, or of the request
 * that failed on the server. An unknown one is the raw `User-Agent`.
 */
export function eventBrowser(payload: Record<string, unknown>): string | null {
  const { userAgent, headers } = payload;
  const value = userAgent ?? (isRecord(headers) ? headers['user-agent'] : null);
  // The headers of a failed request are stored with no length limit.
  const raw = typeof value === 'string' ? normalizeUserAgent(value) : null;

  return raw === null ? null : (deviceLabel(raw) ?? raw);
}

/** The browser and the window of a client event, before its raw fields. */
function deviceFields(
  { userAgent }: Record<string, unknown>,
  windowSize: readonly ErrorContextField[]
): ErrorContextField[] {
  const label = typeof userAgent === 'string' ? deviceLabel(userAgent) : null;

  return [
    ...(label === null ? [] : [{ name: 'browser', value: label }]),
    ...(windowSize.length === 0
      ? []
      : [
          {
            name: 'window',
            value: windowSize.map(({ value }) => value).join(' × ')
          }
        ])
  ];
}

/**
 * The payload fields that the Stack and Actions tabs do not show, in groups,
 * with the last HTTP call of a client event beside its page.
 */
export function contextGroups(
  payload: Record<string, unknown>
): ErrorContextGroup[] {
  const rest = new Map(
    Object.entries(payload).filter(
      ([name, value]) =>
        !SHOWN_ELSEWHERE.has(name) && value !== null && value !== undefined
    )
  );
  const take = (names: readonly string[]) =>
    names.flatMap((name) => {
      if (!rest.has(name)) return [];

      const value = rest.get(name);

      rest.delete(name);

      return [{ name, value: text(value) }];
    });
  const headers = rest.get('headers');

  rest.delete('headers');

  const groups: ErrorContextGroup[] = [
    {
      key: 'page',
      fields: [...take(GROUP_FIELDS.page), ...lastCallFields(payload)]
    },
    {
      key: 'browser',
      fields: [
        ...deviceFields(payload, take(GROUP_FIELDS.window)),
        ...take(GROUP_FIELDS.browser)
      ]
    },
    { key: 'request', fields: take(GROUP_FIELDS.request) },
    {
      key: 'headers',
      fields: isRecord(headers)
        ? Object.entries(headers).map(([name, value]) => ({
            name,
            value: text(value)
          }))
        : []
    },
    { key: 'server', fields: take(GROUP_FIELDS.server) },
    {
      key: 'other',
      fields: [...rest].map(([name, value]) => ({ name, value: text(value) }))
    }
  ];

  return groups.filter(({ fields }) => fields.length > 0);
}
