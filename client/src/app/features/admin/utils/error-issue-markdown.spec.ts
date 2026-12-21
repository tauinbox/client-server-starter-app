import { describe, expect, it } from 'vitest';
import type { ErrorEventResponse, ErrorIssueResponse } from '@app/shared/types';
import { issueMarkdown } from './error-issue-markdown';

const ISSUE: ErrorIssueResponse = {
  id: '11111111-1111-4111-8111-111111111111',
  fingerprint: 'a91f3c0d',
  source: 'client',
  level: 'error',
  type: 'TypeError',
  message: "Cannot read properties of undefined (reading 'roles')",
  culprit: 'user-permissions.component.ts in buildMatrix',
  status: 'unresolved',
  eventCount: 214,
  createdAt: '2026-12-09T14:05:00.000Z',
  lastSeen: '2026-12-15T10:27:41.000Z',
  firstRelease: 'b41c9d0',
  lastRelease: '7ed4e7a',
  regressedAt: null,
  regressedRelease: null
};

const EVENT: ErrorEventResponse = {
  id: '22222222-2222-4222-8222-222222222222',
  issueId: ISSUE.id,
  createdAt: '2026-12-15T10:27:41.000Z',
  release: '7ed4e7a',
  requestId: 'req-1',
  userId: null,
  payload: {
    message: ISSUE.message,
    frames: [
      {
        function: 'buildMatrix',
        file: 'src/app/user-permissions.component.ts',
        line: 142,
        column: 31,
        inApp: true
      },
      {
        function: 'invokeTask',
        file: '/node_modules/zone.js/fesm2015/zone.js',
        line: 1,
        column: 2,
        inApp: false
      }
    ],
    breadcrumbs: [
      {
        kind: 'http',
        at: '2026-12-15T10:27:40.000Z',
        message: 'GET /api/v1/users/1',
        status: 200,
        requestId: 'req-0'
      }
    ],
    page: '/admin/users/1/permissions'
  }
};

describe('issueMarkdown', () => {
  it('writes the issue with no event', () => {
    expect(issueMarkdown(ISSUE, null)).toBe(
      [
        "# TypeError: Cannot read properties of undefined (reading 'roles')",
        '',
        '- Level: error; status: unresolved; source: client',
        '- Events: 214; first seen: 2026-12-09T14:05:00.000Z; last seen: 2026-12-15T10:27:41.000Z',
        '- First release: b41c9d0; last release: 7ed4e7a; regressed at: - in release -',
        '- Culprit: user-permissions.component.ts in buildMatrix',
        `- Issue ID: ${ISSUE.id}`
      ].join('\n')
    );
  });

  it('adds the stack, the actions and the context of the event', () => {
    const markdown = issueMarkdown(ISSUE, EVENT);

    expect(markdown).toContain(
      [
        '## Stack',
        '',
        '```',
        'at buildMatrix (src/app/user-permissions.component.ts:142:31)',
        '[lib] at invokeTask (/node_modules/zone.js/fesm2015/zone.js:1:2)',
        '```'
      ].join('\n')
    );
    expect(markdown).toContain(
      '- 2026-12-15T10:27:40.000Z http: GET /api/v1/users/1 -> 200 (request req-0)'
    );
    expect(markdown).toContain(
      [
        '## Context: page',
        '',
        '- page: /admin/users/1/permissions',
        '- lastCall: GET /api/v1/users/1 · 200',
        '- requestId: req-0'
      ].join('\n')
    );
    expect(markdown).toContain('- Request ID: req-1; user ID: -');
  });
});
