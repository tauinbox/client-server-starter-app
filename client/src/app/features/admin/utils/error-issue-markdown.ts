import type { ErrorEventResponse, ErrorIssueResponse } from '@app/shared/types';
import {
  contextGroups,
  frameLocation,
  readEventPayload
} from './error-event-view';

// The copy is input for an analysis (a ticket, a chat), not a screen, so its
// headings stay in English in each language of the UI.

function frameLine(
  frame: {
    function: string | null;
    inApp: boolean;
  },
  location: string
): string {
  const name = frame.function ?? '<anonymous>';
  const where = location === '' ? '' : ` (${location})`;

  return `${frame.inApp ? '' : '[lib] '}at ${name}${where}`;
}

/** The issue and one of its events as Markdown. */
export function issueMarkdown(
  issue: ErrorIssueResponse,
  event: ErrorEventResponse | null
): string {
  const lines = [
    `# ${issue.type}: ${issue.message}`,
    '',
    `- Level: ${issue.level}; status: ${issue.status}; source: ${issue.source}`,
    `- Events: ${issue.eventCount}; first seen: ${issue.createdAt}; last seen: ${issue.lastSeen}`,
    `- First release: ${issue.firstRelease ?? '-'}; last release: ${issue.lastRelease ?? '-'}; regressed at: ${issue.regressedAt ?? '-'} in release ${issue.regressedRelease ?? '-'}`,
    `- Culprit: ${issue.culprit ?? '-'}`,
    `- Issue ID: ${issue.id}`
  ];

  if (event === null) return lines.join('\n');

  const { frames, breadcrumbs } = readEventPayload(event.payload);

  lines.push(
    '',
    `## Event ${event.id}`,
    '',
    `- Time: ${event.createdAt}; release: ${event.release ?? '-'}`,
    `- Request ID: ${event.requestId ?? '-'}; user ID: ${event.userId ?? '-'}`
  );

  if (frames.length > 0) {
    lines.push(
      '',
      '## Stack',
      '',
      '```',
      ...frames.map((frame) => frameLine(frame, frameLocation(frame))),
      '```'
    );
  }

  if (breadcrumbs.length > 0) {
    lines.push(
      '',
      '## Actions before the error',
      '',
      ...breadcrumbs.map(
        ({ at, kind, message, status, requestId }) =>
          `- ${at} ${kind}: ${message}` +
          (status === undefined ? '' : ` -> ${status}`) +
          (requestId === undefined ? '' : ` (request ${requestId})`)
      )
    );
  }

  for (const { key, fields } of contextGroups(event.payload)) {
    lines.push(
      '',
      `## Context: ${key}`,
      '',
      ...fields.map(({ name, value }) => `- ${name}: ${value}`)
    );
  }

  return lines.join('\n');
}
