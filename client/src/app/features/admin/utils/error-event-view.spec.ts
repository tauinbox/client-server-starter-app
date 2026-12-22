import { describe, expect, it } from 'vitest';
import type { ErrorStackFrame } from '@app/shared/types';
import { MAX_USER_AGENT_LENGTH } from '@app/shared/utils/user-agent';
import { auditLogLink } from './audit-log-link';
import {
  contextGroups,
  eventBrowser,
  foldFrames,
  frameLocation,
  issueTags,
  libraryNames,
  parseStack,
  readEventPayload,
  shortId
} from './error-event-view';

const NODE_STACK = [
  "TypeError: Cannot read properties of undefined (reading 'roles')",
  '    at UsersService.buildMatrix (/app/server/dist/src/modules/users/users.service.js:142:31)',
  '    at /app/server/dist/src/modules/users/users.controller.js:40:12',
  '    at async Promise.all (index 0)',
  '    at RouterExplorer.handler (/app/server/node_modules/@nestjs/core/router/router-explorer.js:46:30)',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)'
].join('\n');

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function frame(overrides: Partial<ErrorStackFrame>): ErrorStackFrame {
  return {
    function: 'fn',
    file: 'src/app/x.ts',
    line: 1,
    column: 1,
    inApp: true,
    ...overrides
  };
}

describe('parseStack', () => {
  it('parses each V8 frame and skips the message line', () => {
    expect(parseStack(NODE_STACK)).toEqual([
      {
        function: 'UsersService.buildMatrix',
        file: '/app/server/dist/src/modules/users/users.service.js',
        line: 142,
        column: 31,
        inApp: true
      },
      {
        function: null,
        file: '/app/server/dist/src/modules/users/users.controller.js',
        line: 40,
        column: 12,
        inApp: true
      },
      {
        function: 'async Promise.all',
        file: 'index 0',
        line: null,
        column: null,
        inApp: false
      },
      {
        function: 'RouterExplorer.handler',
        file: '/app/server/node_modules/@nestjs/core/router/router-explorer.js',
        line: 46,
        column: 30,
        inApp: false
      },
      {
        function: 'process.processTicksAndRejections',
        file: 'node:internal/process/task_queues',
        line: 105,
        column: 5,
        inApp: false
      }
    ]);
  });

  it('parses a Firefox frame', () => {
    expect(
      parseStack('buildMatrix@https://app.test/chunk-ABC.js:1:2345')
    ).toEqual([
      {
        function: 'buildMatrix',
        file: 'https://app.test/chunk-ABC.js',
        line: 1,
        column: 2345,
        inApp: true
      }
    ]);
  });
});

describe('foldFrames', () => {
  it('keeps application frames open and folds each run of library frames', () => {
    const app1 = frame({ function: 'a' });
    const lib1 = frame({ function: 'b', inApp: false });
    const lib2 = frame({ function: 'c', inApp: false });
    const app2 = frame({ function: 'd' });

    expect(foldFrames([app1, lib1, lib2, app2])).toEqual([
      { kind: 'app', frame: app1 },
      { kind: 'library', frames: [lib1, lib2] },
      { kind: 'app', frame: app2 }
    ]);
  });
});

describe('libraryNames', () => {
  it('names each package once, scoped packages and node included', () => {
    expect(
      libraryNames([
        frame({ file: '/app/node_modules/@angular/core/fesm2022/core.mjs' }),
        frame({ file: '/app/node_modules/rxjs/dist/esm/index.js' }),
        frame({ file: 'C:\\app\\node_modules\\@angular\\core\\x.mjs' }),
        frame({ file: 'node:internal/timers' }),
        frame({ file: null })
      ])
    ).toEqual(['@angular/core', 'rxjs', 'node']);
  });
});

describe('frameLocation', () => {
  it('drops the parts that the frame does not know', () => {
    expect(frameLocation(frame({ file: 'a.ts', line: 3, column: 4 }))).toBe(
      'a.ts:3:4'
    );
    expect(frameLocation(frame({ file: 'a.ts', line: 3, column: null }))).toBe(
      'a.ts:3'
    );
    expect(frameLocation(frame({ file: 'a.ts', line: null }))).toBe('a.ts');
    expect(frameLocation(frame({ file: null }))).toBe('');
  });
});

describe('readEventPayload', () => {
  it('parses the stack text of a server event', () => {
    const view = readEventPayload({ message: 'boom', stack: NODE_STACK });

    expect(view.message).toBe('boom');
    expect(view.stack).toBe(NODE_STACK);
    expect(view.frames).toHaveLength(5);
    expect(view.breadcrumbs).toEqual([]);
  });

  it('uses the parsed frames and the breadcrumbs of a client event', () => {
    const frames = [frame({ function: 'click' })];
    const breadcrumbs = [
      {
        kind: 'http',
        at: '2026-12-15T10:27:40.000Z',
        message: 'GET /api/v1/users',
        status: 500,
        requestId: 'req-1'
      }
    ];

    expect(
      readEventPayload({ message: 'x', frames, breadcrumbs })
    ).toMatchObject({ stack: null, frames, breadcrumbs });
  });

  it('leaves out a field of a wrong shape', () => {
    const view = readEventPayload({
      message: 42,
      stack: '',
      frames: [{ function: 'a' }],
      breadcrumbs: [
        { kind: 'scroll', at: 'x', message: 'y' },
        { kind: 'click', at: '2026-12-15T10:27:40.000Z', message: 'button' },
        'text'
      ]
    });

    expect(view).toEqual({
      message: '',
      stack: null,
      frames: [],
      breadcrumbs: [
        { kind: 'click', at: '2026-12-15T10:27:40.000Z', message: 'button' }
      ]
    });
  });
});

describe('contextGroups', () => {
  it('groups the known fields, keeps the rest, and skips what other tabs show', () => {
    expect(
      contextGroups({
        message: 'boom',
        stack: 'x',
        method: 'GET',
        route: '/api/v1/users/:id',
        status: 500,
        errorKey: null,
        headers: { 'user-agent': 'test' },
        node: 'node-1',
        browser: { name: 'Chrome' }
      })
    ).toEqual([
      {
        key: 'request',
        fields: [
          { name: 'method', value: 'GET' },
          { name: 'route', value: '/api/v1/users/:id' },
          { name: 'status', value: '500' }
        ]
      },
      { key: 'headers', fields: [{ name: 'user-agent', value: 'test' }] },
      { key: 'server', fields: [{ name: 'node', value: 'node-1' }] },
      {
        key: 'other',
        fields: [{ name: 'browser', value: '{"name":"Chrome"}' }]
      }
    ]);
  });

  it('shows the page and the last HTTP call of a client event first', () => {
    const at = '2026-12-15T10:27:40.000Z';

    expect(
      contextGroups({
        message: 'boom',
        page: '/admin/users',
        node: 'node-1',
        breadcrumbs: [
          { kind: 'http', at, message: 'GET /api/v1/users', status: 500 },
          {
            kind: 'http',
            at,
            message: 'GET /api/v1/auth/permissions',
            status: 200,
            requestId: 'req-2'
          },
          { kind: 'click', at, message: 'button' }
        ]
      })
    ).toEqual([
      {
        key: 'page',
        fields: [
          { name: 'page', value: '/admin/users' },
          { name: 'lastCall', value: 'GET /api/v1/auth/permissions · 200' },
          { name: 'requestId', value: 'req-2', link: auditLogLink('req-2') }
        ]
      },
      { key: 'server', fields: [{ name: 'node', value: 'node-1' }] }
    ]);
  });

  it('shows a last call that got no request id with no link', () => {
    expect(
      contextGroups({
        breadcrumbs: [
          {
            kind: 'http',
            at: '2026-12-15T10:27:40.000Z',
            message: 'GET /api/v1/users',
            status: 0
          }
        ]
      })
    ).toEqual([
      {
        key: 'page',
        fields: [{ name: 'lastCall', value: 'GET /api/v1/users · 0' }]
      }
    ]);
  });

  it('names the browser and the window of a client event', () => {
    expect(
      contextGroups({
        userAgent: CHROME,
        windowWidth: 1440,
        windowHeight: 900,
        language: 'ru-RU',
        online: false,
        occurredAt: '2026-12-15T10:27:41.000Z'
      })
    ).toEqual([
      {
        key: 'browser',
        fields: [
          { name: 'browser', value: 'Chrome 131 · Windows' },
          { name: 'window', value: '1440 × 900' },
          { name: 'language', value: 'ru-RU' },
          { name: 'online', value: 'false' },
          { name: 'occurredAt', value: '2026-12-15T10:27:41.000Z' },
          { name: 'userAgent', value: CHROME }
        ]
      }
    ]);
  });

  it('shows only the raw header of a browser that it does not know', () => {
    expect(contextGroups({ userAgent: 'curl/8.9.1' })).toEqual([
      { key: 'browser', fields: [{ name: 'userAgent', value: 'curl/8.9.1' }] }
    ]);
  });

  it('returns no group for an empty context', () => {
    expect(contextGroups({ message: 'x', stack: null })).toEqual([]);
  });
});

describe('eventBrowser', () => {
  it('reads the report of a client event and the headers of a request', () => {
    expect(eventBrowser({ userAgent: CHROME })).toBe('Chrome 131 · Windows');
    expect(eventBrowser({ headers: { 'user-agent': CHROME } })).toBe(
      'Chrome 131 · Windows'
    );
  });

  it('falls back to the raw header, and to null when there is none', () => {
    expect(eventBrowser({ userAgent: 'curl/8.9.1' })).toBe('curl/8.9.1');
    expect(eventBrowser({ userAgent: null })).toBeNull();
    expect(eventBrowser({ headers: 'x' })).toBeNull();
  });

  it('shows the raw header of an unknown browser on a known system', () => {
    const userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Trident/7.0; rv:11.0) like Gecko';

    expect(eventBrowser({ userAgent })).toBe(userAgent);
    expect(contextGroups({ userAgent })).toEqual([
      { key: 'browser', fields: [{ name: 'userAgent', value: userAgent }] }
    ]);
  });

  it('cuts a long header of a failed request', () => {
    const headers = { 'user-agent': 'x'.repeat(MAX_USER_AGENT_LENGTH + 1) };

    expect(eventBrowser({ headers })).toHaveLength(MAX_USER_AGENT_LENGTH);
  });
});

describe('issueTags', () => {
  const NOW = Date.parse('2026-12-16T12:00:00.000Z');

  it('marks an open issue that an event reopened', () => {
    expect(
      issueTags(
        {
          status: 'unresolved',
          regressedAt: '2026-12-15T10:00:00.000Z',
          createdAt: '2026-12-01T00:00:00.000Z'
        },
        NOW
      )
    ).toEqual({ regressed: true, isNew: false });
  });

  it('does not mark a regression that the admin resolved again', () => {
    expect(
      issueTags(
        {
          status: 'resolved',
          regressedAt: '2026-12-15T10:00:00.000Z',
          createdAt: '2026-12-01T00:00:00.000Z'
        },
        NOW
      ).regressed
    ).toBe(false);
  });

  it('marks an issue whose first event is less than a day old', () => {
    const tags = (createdAt: string) =>
      issueTags({ status: 'unresolved', regressedAt: null, createdAt }, NOW);

    expect(tags('2026-12-15T12:00:01.000Z').isNew).toBe(true);
    expect(tags('2026-12-15T12:00:00.000Z').isNew).toBe(false);
  });
});

describe('shortId', () => {
  it('keeps the ends of a long id', () => {
    expect(shortId('a91f0000000000000000000000003c0d')).toBe('a91f...3c0d');
    expect(shortId('short')).toBe('short');
  });
});
