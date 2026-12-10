import { retryOnLockTimeout } from './run-boot-steps';

const lockTimeout = () =>
  Object.assign(new Error('lock timeout'), { code: '55P03' });
const RETRY = { attempts: 3, pauseMs: 0 };

describe('retryOnLockTimeout', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('runs the step again after a lock timeout until it ends', async () => {
    const step = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(lockTimeout())
      .mockResolvedValueOnce(undefined);

    await expect(retryOnLockTimeout(step, RETRY)).resolves.toBeUndefined();
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('throws the lock timeout after the last attempt', async () => {
    const error = lockTimeout();
    const step = jest.fn<Promise<void>, []>().mockRejectedValue(error);

    await expect(retryOnLockTimeout(step, RETRY)).rejects.toBe(error);
    expect(step).toHaveBeenCalledTimes(3);
  });

  it('throws any other error at once', async () => {
    const error = Object.assign(new Error('syntax error'), { code: '42601' });
    const step = jest.fn<Promise<void>, []>().mockRejectedValue(error);

    await expect(retryOnLockTimeout(step, RETRY)).rejects.toBe(error);
    expect(step).toHaveBeenCalledTimes(1);
  });
});
