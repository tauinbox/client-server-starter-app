import { Logger } from '@nestjs/common';
import {
  FATAL_FLUSH_TIMEOUT_MS,
  fatalErrorHandler
} from './fatal-error-handlers';

describe('fatalErrorHandler', () => {
  let fatal: jest.SpyInstance;
  let exit: jest.SpyInstance;

  beforeEach(() => {
    fatal = jest.spyOn(Logger.prototype, 'fatal').mockImplementation();
    exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('logs the Error at the fatal level, flushes, then exits with code 1', async () => {
    const order: string[] = [];
    const flush = jest.fn(() => {
      order.push('flush');

      return Promise.resolve();
    });

    exit.mockImplementation((() => order.push('exit')) as never);

    const reason = new Error('boom');

    fatalErrorHandler('uncaughtException', { flush })(reason);

    expect(fatal).toHaveBeenCalledWith(
      'uncaughtException, the process exits',
      reason
    );
    await new Promise(setImmediate);

    expect(order).toEqual(['flush', 'exit']);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('wraps a rejection reason that is not an Error', () => {
    fatalErrorHandler('unhandledRejection', {
      flush: () => Promise.resolve()
    })('plain text');

    const [[, error]] = fatal.mock.calls as [[string, Error]];

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('unhandledRejection: plain text');
  });

  it('exits after the timeout when the flush does not end', async () => {
    jest.useFakeTimers();

    fatalErrorHandler('uncaughtException', {
      flush: () => new Promise(() => undefined)
    })(new Error('boom'));

    await jest.advanceTimersByTimeAsync(FATAL_FLUSH_TIMEOUT_MS - 1);
    expect(exit).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
