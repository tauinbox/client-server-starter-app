import { parse, type StackFrame } from 'error-stack-parser-es';
import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';
import type { ClientErrorReport, ErrorStackFrame } from '@app/shared/types';
import { withoutQuery } from '@app/shared/utils/error-grouping';

/** The text with no query and no fragment, cut to `max` characters. */
export function pathOnly(text: string, max: number): string {
  return withoutQuery(text).slice(0, max);
}

function cut(text: string | null | undefined, max: number): string | null {
  return text === null || text === undefined ? null : text.slice(0, max);
}

function position(value: number | undefined): number | null {
  return value === undefined || !Number.isInteger(value) || value < 0
    ? null
    : value;
}

/** The frames of an Error; a script of another origin is not of the app. */
function framesOf(error: Error, origin: string): ErrorStackFrame[] {
  let parsed: StackFrame[];

  try {
    parsed = parse(error);
  } catch {
    return [];
  }

  return parsed.slice(0, CLIENT_ERROR_LIMITS.frames).map((frame) => {
    const file =
      frame.fileName === undefined
        ? null
        : pathOnly(frame.fileName, CLIENT_ERROR_LIMITS.text);

    return {
      function: cut(frame.functionName, CLIENT_ERROR_LIMITS.text),
      file,
      line: position(frame.lineNumber),
      column: position(frame.columnNumber),
      inApp: file !== null && file.startsWith(`${origin}/`)
    };
  });
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;

  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export type ReportContext = Omit<
  ClientErrorReport,
  'type' | 'message' | 'frames'
> & {
  /** The origin of the SPA; its scripts are the frames of the app. */
  origin: string;
};

/**
 * The report of a thrown value. An Error keeps its class, message and parsed
 * frames; another value (a rejected string, an object) is reported by its
 * type, as the server reports a thrown value.
 */
export function clientErrorReport(
  error: unknown,
  context: ReportContext
): ClientErrorReport {
  const isError = error instanceof Error;

  return {
    type: (isError ? error.name || 'Error' : typeof error).slice(
      0,
      CLIENT_ERROR_LIMITS.type
    ),
    message: (isError ? error.message : textOf(error)).slice(
      0,
      CLIENT_ERROR_LIMITS.message
    ),
    frames: isError ? framesOf(error, context.origin) : [],
    breadcrumbs: context.breadcrumbs.slice(-CLIENT_ERROR_LIMITS.breadcrumbs),
    page: pathOnly(context.page, CLIENT_ERROR_LIMITS.text),
    release: context.release.slice(0, CLIENT_ERROR_LIMITS.release),
    occurredAt: context.occurredAt,
    windowWidth: context.windowWidth,
    windowHeight: context.windowHeight,
    language: context.language.slice(0, CLIENT_ERROR_LIMITS.language),
    online: context.online
  };
}

/** Two reports with one key are one error for the repeat window. */
export function repeatKey({
  type,
  message,
  frames
}: ClientErrorReport): string {
  const [top] = frames;

  return [type, message, top?.file, top?.line, top?.column].join('\n');
}

const encoder = new TextEncoder();

function bodyBytes(reports: ClientErrorReport[]): number {
  return encoder.encode(JSON.stringify({ reports })).length;
}

// Drops the breadcrumbs, then the deeper frames, until the report fits alone.
function fitted(report: ClientErrorReport, limit: number): ClientErrorReport {
  let current = report;

  if (bodyBytes([current]) > limit) current = { ...current, breadcrumbs: [] };

  while (bodyBytes([current]) > limit && current.frames.length > 0) {
    current = {
      ...current,
      frames: current.frames.slice(0, Math.floor(current.frames.length / 2))
    };
  }

  return current;
}

/**
 * The bodies that carry the reports, each under the body limit of the route
 * and the report limit of one request.
 */
export function reportBatches(
  reports: readonly ClientErrorReport[],
  limit: number = CLIENT_ERROR_LIMITS.bodyBytes
): ClientErrorReport[][] {
  const batches: ClientErrorReport[][] = [];
  let batch: ClientErrorReport[] = [];

  for (const report of reports.map((item) => fitted(item, limit))) {
    if (
      batch.length > 0 &&
      (batch.length >= CLIENT_ERROR_LIMITS.reports ||
        bodyBytes([...batch, report]) > limit)
    ) {
      batches.push(batch);
      batch = [];
    }

    batch.push(report);
  }

  if (batch.length > 0) batches.push(batch);

  return batches;
}
