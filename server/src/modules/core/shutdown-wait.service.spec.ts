import { Logger } from '@nestjs/common';
import { SHUTDOWN_WAIT_MS, ShutdownWaitService } from './shutdown-wait.service';

describe('ShutdownWaitService', () => {
  let service: ShutdownWaitService;

  beforeEach(() => {
    service = new ShutdownWaitService();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('waits for a job that runs, and for tracked work that the job starts', async () => {
    const { promise: job, resolve: endJob } = Promise.withResolvers<void>();
    const { promise: write, resolve: endWrite } = Promise.withResolvers<void>();
    let shutdownDone = false;

    const run = service.run(async () => {
      await job;
      service.track(write);
    });
    const shutdown = service.beforeApplicationShutdown().then(() => {
      shutdownDone = true;
    });

    endJob();
    await run;
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(shutdownDone).toBe(false);

    endWrite();
    await shutdown;

    expect(shutdownDone).toBe(true);
  });

  it('does not run a job that fires after the shutdown starts', async () => {
    const job = jest.fn(() => Promise.resolve());

    await service.beforeApplicationShutdown();
    await service.run(job);

    expect(job).not.toHaveBeenCalled();
  });

  it('passes the failure of a job to its caller and still ends the wait', async () => {
    const failure = new Error('job failed');

    await expect(service.run(() => Promise.reject(failure))).rejects.toBe(
      failure
    );
    await service.beforeApplicationShutdown();
  });

  it('ends after the limit when work never settles, and logs the count', async () => {
    jest.useFakeTimers();
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    service.track(new Promise<void>(() => undefined));
    void service.run(() => new Promise<void>(() => undefined));
    const shutdown = service.beforeApplicationShutdown();

    await jest.advanceTimersByTimeAsync(SHUTDOWN_WAIT_MS);
    await shutdown;

    expect(errorSpy).toHaveBeenCalledWith(
      '2 tasks did not end before the shutdown'
    );
  });

  it('emits the stopping signal before the wait starts, also to a late subscriber', async () => {
    const order: string[] = [];
    const { promise: work, resolve: endWork } = Promise.withResolvers<void>();

    service.stopping$.subscribe({
      next: () => order.push('signal'),
      complete: () => order.push('complete')
    });
    service.track(work);
    const shutdown = service.beforeApplicationShutdown().then(() => {
      order.push('wait ended');
    });

    expect(order).toEqual(['signal', 'complete']);

    service.stopping$.subscribe(() => order.push('late signal'));
    endWork();
    await shutdown;

    expect(order).toEqual(['signal', 'complete', 'late signal', 'wait ended']);
  });

  it('ends at once with no open work', async () => {
    jest.useFakeTimers();

    await service.beforeApplicationShutdown();

    expect(jest.getTimerCount()).toBe(0);
  });
});
