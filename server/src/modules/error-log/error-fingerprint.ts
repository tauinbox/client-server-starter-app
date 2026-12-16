import { createHash } from 'node:crypto';
import { EMAIL_IN_TEXT } from '../core/logger-options';
import type { CapturedError } from './error-log.types';

/** The frames of the stack that group an error: deeper frames vary by caller. */
export const FINGERPRINT_FRAMES = 5;

export interface StackFrame {
  fn: string;
  file: string;
}

const FRAME_LINE = /^\s*at (?:async )?(?:(.+?) \((.+)\)|(.+))$/;
const LINE_AND_COLUMN = /(?::\d+){1,2}$/;
// The part of a path that is the same in the source tree, in the build and
// on each machine.
const ROOT_PREFIX = /^.*\/(?:src|dist)\//;
const SCRIPT_EXTENSION = /\.(?:[cm]?js|ts)$/;

const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const DIGITS = /\d+/g;

/** Replaces the values that differ between two events of one error. */
export function normalizeMessage(message: string): string {
  return message
    .replaceAll(EMAIL_IN_TEXT, '<email>')
    .replaceAll(UUID, '<uuid>')
    .replaceAll(DIGITS, '<n>');
}

// A provider id such as `sub_01h9...`: six or more word characters with a
// letter and a digit.
const MIXED_ID = /\b(?=\w*\d)(?=\w*[A-Za-z_])\w{6,}\b/g;

/**
 * As `normalizeMessage`, and also replaces each id that mixes letters and
 * digits: the text of a line with no Error is the only key of its issue.
 */
export function normalizeStateMessage(message: string): string {
  return normalizeMessage(
    message
      .replaceAll(EMAIL_IN_TEXT, '<email>')
      .replaceAll(UUID, '<uuid>')
      .replaceAll(MIXED_ID, '<id>')
  );
}

function isApplicationFile(file: string): boolean {
  return (
    file.includes('/') &&
    !file.includes('/node_modules/') &&
    !file.startsWith('node:') &&
    !file.startsWith('internal/')
  );
}

/** The frames of the application code, from the top of the stack. */
export function applicationFrames(stack: string | null): StackFrame[] {
  if (!stack) return [];

  const frames: StackFrame[] = [];

  for (const line of stack.split('\n')) {
    const match = FRAME_LINE.exec(line);

    if (!match) continue;

    const [, fn, located, bare] = match;
    const file = (located ?? bare)
      .replaceAll('\\', '/')
      .replace(/^file:\/\//, '')
      .replace(LINE_AND_COLUMN, '');

    if (!isApplicationFile(file)) continue;

    frames.push({
      fn: fn ?? '<anonymous>',
      file: file.replace(ROOT_PREFIX, '').replace(SCRIPT_EXTENSION, '')
    });
  }

  return frames;
}

/** The top frame of the application code, as `function (file)`. */
export function culpritOf(stack: string | null): string | null {
  const [top] = applicationFrames(stack);

  return top ? `${top.fn} (${top.file})` : null;
}

/** The SHA-256 of the fields that make two events one issue. */
export function fingerprintOf(error: CapturedError): string {
  const parts = error.groupBy
    ? [error.source, error.type, ...error.groupBy]
    : [
        error.source,
        error.type,
        normalizeMessage(error.message),
        ...applicationFrames(error.stack)
          .slice(0, FINGERPRINT_FRAMES)
          .map(({ fn, file }) => `${file}#${fn}`)
      ];

  return createHash('sha256').update(parts.join('\n')).digest('hex');
}
