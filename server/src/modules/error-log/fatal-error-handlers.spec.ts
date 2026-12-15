import { Logger } from '@nestjs/common';
import {
  FATAL_FLUSH_TIMEOUT_MS,
  fatalErrorHandler
} from './fatal-error-handlers';

describe('fatalErrorHandler', () => {
  let fatal: jest.SpyInstance;
  let exit: jest.SpyInstance;
  let order: string[];

  beforeEach(() => {
    order = [];
    fatal = jest
      .spyOn(Logger.prototype, 'fatal')
      .mockImplementation(() => order.push('log'));
    exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => order.push('exit')) as never);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const stopServing = (): void => {
    order.push('stop');
  };

  it('logs the Error, stops serving, drains the buffer, then exits with code 1', async () => {
    const drain = jest.fn(() => {
      order.push('drain');

      return Promise.resolve();
    });
    const reason = new Error('boom');

    fatalErrorHandler('uncaughtException', { capture: { drain }, stopServing })(
      reason
    );
    await new Promise(setImmediate);

    expect(fatal).toHaveBeenCalledWith(
      'uncaughtException, the process exits',
      reason
    );
    expect(order).toEqual(['log', 'stop', 'drain', 'exit']);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('drains and exits when the stop of the server throws', async () => {
    const drain = jest.fn(() => Promise.resolve());

    fatalErrorHandler('uncaughtException', {
      capture: { drain },
      stopServing: () => {
        throw new Error('server not running');
      }
    })(new Error('boom'));
    await new Promise(setImmediate);

    expect(drain).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('wraps a rejection reason that is not an Error', () => {
    fatalErrorHandler('unhandledRejection', {
      capture: { drain: () => Promise.resolve() },
      stopServing
    })('plain text');

    const [[, error]] = fatal.mock.calls as [[string, Error]];

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('unhandledRejection: plain text');
  });

  it('exits after the timeout when the drain does not end', async () => {
    jest.useFakeTimers();

    fatalErrorHandler('uncaughtException', {
      capture: { drain: () => new Promise(() => undefined) },
      stopServing
    })(new Error('boom'));

    await jest.advanceTimersByTimeAsync(FATAL_FLUSH_TIMEOUT_MS - 1);
    expect(exit).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
