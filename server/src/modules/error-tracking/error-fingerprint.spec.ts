import { normalizeMessage } from '@app/shared/utils/error-grouping';
import {
  applicationFrames,
  culpritOf,
  fingerprintOf,
  normalizeStateMessage
} from './error-fingerprint';
import type { CapturedError } from './error-tracking.types';

const STACK = [
  'TypeError: Cannot read properties of undefined',
  '    at UsersService.findOne (/app/server/dist/modules/users/users.service.js:42:17)',
  '    at async UsersController.get (/app/server/dist/modules/users/controllers/users.controller.js:20:5)',
  '    at /app/server/node_modules/@nestjs/core/router/router-execution-context.js:46:28',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)'
].join('\n');

function captured(overrides: Partial<CapturedError> = {}): CapturedError {
  return {
    source: 'server_http',
    level: 'error',
    type: 'TypeError',
    message: 'Cannot read properties of undefined',
    stack: STACK,
    requestId: null,
    userId: null,
    context: {},
    ...overrides
  };
}

describe('normalizeMessage', () => {
  it('replaces the ids, the emails and the numbers', () => {
    expect(
      normalizeMessage(
        'User 3f2b1c4d-1a2b-4c3d-8e9f-001122334455 (ann@example.com) has 12 rows'
      )
    ).toBe('User <uuid> (<email>) has <n> rows');
  });
});

describe('normalizeStateMessage', () => {
  it('gives one text for two provider ids of one site', () => {
    const texts = [
      'Subscription sub_01h9bx4kv2vbqa: no plan has the paddle price [pri_01gsz7x]',
      'Subscription sub_01j3kq8mv5xy7r: no plan has the paddle price [pri_01gsz7x]'
    ].map(normalizeStateMessage);

    expect(texts[0]).toBe(
      'Subscription <id>: no plan has the paddle price [<id>]'
    );
    expect(texts[1]).toBe(texts[0]);
  });

  it('keeps the words, and replaces a UUID, an email and a number as normalizeMessage does', () => {
    expect(
      normalizeStateMessage(
        'Invoice 42 of ann@example.com for 3f2b1c4d-1a2b-4c3d-8e9f-001122334455 settled'
      )
    ).toBe('Invoice <n> of <email> for <uuid> settled');
  });
});

describe('applicationFrames', () => {
  it('keeps the application frames without the line and the root path', () => {
    expect(applicationFrames(STACK)).toEqual([
      { fn: 'UsersService.findOne', file: 'modules/users/users.service' },
      {
        fn: 'UsersController.get',
        file: 'modules/users/controllers/users.controller'
      }
    ]);
  });

  it('reads a Windows path of the source tree as the same file', () => {
    const stack =
      'Error: x\n    at UsersService.findOne (C:\\projects\\app\\server\\src\\modules\\users\\users.service.ts:40:11)';

    expect(applicationFrames(stack)).toEqual([
      { fn: 'UsersService.findOne', file: 'modules/users/users.service' }
    ]);
  });

  it('gives no frame for no stack', () => {
    expect(applicationFrames(null)).toEqual([]);
  });
});

describe('culpritOf', () => {
  it('names the top application frame', () => {
    expect(culpritOf(STACK)).toBe(
      'UsersService.findOne (modules/users/users.service)'
    );
  });
});

describe('fingerprintOf', () => {
  it('groups two events that differ only in an id and a line', () => {
    const first = captured({ message: 'Row 41 of 9f0e not found' });
    const second = captured({
      message: 'Row 7 of 9f0e not found',
      stack: STACK.replace(':42:17', ':44:3')
    });

    expect(fingerprintOf(first)).toBe(fingerprintOf(second));
  });

  it('separates two errors of another top frame', () => {
    const other = captured({
      stack: STACK.replace('UsersService.findOne', 'UsersService.update')
    });

    expect(fingerprintOf(other)).not.toBe(fingerprintOf(captured()));
  });

  it('groups a refusal by its own fields, not by its message', () => {
    const refusal = captured({
      level: 'warning',
      stack: null,
      groupBy: ['422', 'POST', '/api/v1/users']
    });

    expect(fingerprintOf({ ...refusal, message: 'email must be set' })).toBe(
      fingerprintOf({ ...refusal, message: 'name must be set' })
    );
    expect(
      fingerprintOf({ ...refusal, groupBy: ['422', 'PUT', '/api/v1/users'] })
    ).not.toBe(fingerprintOf(refusal));
  });
});
