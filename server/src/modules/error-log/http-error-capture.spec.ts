import type { Request } from 'express';
import { ErrorKeys } from '@app/shared/constants';
import { httpCapturedError, isNoiseRefusal } from './http-error-capture';

function request(overrides: Record<string, unknown> = {}): Request {
  const fields: Record<string, unknown> = {
    method: 'GET',
    originalUrl: '/api/v1/items/1?token=secret',
    route: { path: '/api/v1/items/:id' },
    headers: {
      authorization: 'Bearer abc',
      cookie: 'refresh=xyz',
      'user-agent': 'probe'
    },
    requestId: 'req-1',
    ...overrides
  };

  // @ts-expect-error partial mock: the capture reads only these fields
  return fields;
}

describe('isNoiseRefusal', () => {
  it.each([
    ['no token', { status: 401, route: '/api/v1/x' }, true],
    [
      'a refused token',
      {
        status: 401,
        errorKey: ErrorKeys.AUTH.INVALID_TOKEN,
        route: '/api/v1/x'
      },
      false
    ],
    ['a throttled request', { status: 429, route: '/api/v1/x' }, true],
    ['an unknown path', { status: 404, route: '*path' }, true],
    ['a failed check', { status: 422, route: '/api/v1/x' }, false],
    ['a middleware refusal', { status: 413, route: null }, false]
  ])('%s: %s', (_name, fields, noise) => {
    expect(isNoiseRefusal(fields)).toBe(noise);
  });
});

describe('httpCapturedError', () => {
  it('keeps the class, the stack and a safe context of a fault', () => {
    const error = new TypeError('boom');
    const captured = httpCapturedError(
      request({ user: { userId: 'user-1' } }),
      {
        fault: true,
        status: 500,
        errorKey: ErrorKeys.GENERAL.INTERNAL_SERVER_ERROR,
        message: 'Internal server error',
        error
      }
    );

    expect(captured).toMatchObject({
      source: 'server_http',
      level: 'error',
      type: 'TypeError',
      message: 'boom',
      stack: error.stack,
      requestId: 'req-1',
      userId: 'user-1'
    });
    expect(captured?.context).toMatchObject({
      method: 'GET',
      route: '/api/v1/items/:id',
      url: '/api/v1/items/1?token=REDACTED',
      headers: { 'user-agent': 'probe' }
    });
    expect(JSON.stringify(captured)).not.toMatch(/abc|xyz|secret/);
  });

  it('gives a refusal no stack and groups it by status, method and route', () => {
    const captured = httpCapturedError(request(), {
      fault: false,
      status: 400,
      errorKey: ErrorKeys.GENERAL.INVALID_CURSOR,
      message: 'Invalid cursor',
      error: new Error('Invalid cursor')
    });

    expect(captured).toMatchObject({
      level: 'warning',
      type: ErrorKeys.GENERAL.INVALID_CURSOR,
      stack: null,
      groupBy: ['400', 'GET', '/api/v1/items/:id']
    });
  });

  it('drops a noise refusal', () => {
    expect(
      httpCapturedError(request({ route: { path: '*path' } }), {
        fault: false,
        status: 404,
        message: 'Cannot GET /x',
        error: new Error('Cannot GET /x')
      })
    ).toBeNull();
  });

  it('keeps a fault on an unknown path', () => {
    expect(
      httpCapturedError(request({ route: { path: '*path' } }), {
        fault: true,
        status: 500,
        message: 'Internal server error',
        error: new Error('boom')
      })
    ).not.toBeNull();
  });
});
