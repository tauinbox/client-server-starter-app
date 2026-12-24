import { setImmediate } from 'node:timers/promises';
import type { ShutdownWaitService } from '../shutdown-wait.service';

/**
 * Asserts that a shutdown stays open until the work of an event listener ends.
 * `start` gives the open write to a mock and calls the listener.
 */
export async function expectShutdownWaits(
  shutdownWait: ShutdownWaitService,
  start: (write: Promise<void>) => void
): Promise<void> {
  const { promise: write, resolve: finishWrite } =
    Promise.withResolvers<void>();
  let shutdownDone = false;

  start(write);
  const shutdown = shutdownWait.beforeApplicationShutdown().then(() => {
    shutdownDone = true;
  });

  // Every microtask of a shutdown with no open work ends before this resumes.
  await setImmediate();
  expect(shutdownDone).toBe(false);

  finishWrite();
  await shutdown;
  expect(shutdownDone).toBe(true);
}
